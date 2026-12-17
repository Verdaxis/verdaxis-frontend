import { createPcmPlayer, startMicCapture, type MicCapture, type PcmPlayer } from './pcmAudio';
import { parseServerFrame, type ClientVoiceFrame, type ServerVoiceFrame, type VoiceMode } from './voiceProtocol';

/** How long a finished dictation waits for its last transcript before the client closes the socket. */
export const DICTATION_FLUSH_MS = 4000;

/**
 * The most microphone audio that may wait in the socket's send buffer: about
 * two seconds of 16 kHz PCM. On a slow uplink, newer frames are dropped
 * instead of queued, so the server never hears speech that is seconds old.
 */
export const MAX_BUFFERED_AUDIO_BYTES = 64 * 1024;

/** The WebSocket close code of a normal end. */
const NORMAL_CLOSURE = 1000;

/**
 * Why the socket closed:
 * - `finished`: a dictation ended normally;
 * - `interrupted`: a dictation was stopped, but its last transcript may be lost;
 * - `lost`: the socket closed while the session was still running.
 */
export type VoiceCloseReason = 'finished' | 'interrupted' | 'lost';

export interface VoiceConnectionEvents {
  onFrame: (frame: ServerVoiceFrame) => void;
  onMicActive: (active: boolean) => void;
  onPlaying: (playing: boolean) => void;
  /** The socket closed without a hangup or `dispose`. */
  onClosed: (reason: VoiceCloseReason) => void;
}

/**
 * One voice session: the microphone, the playback queue and the socket. It
 * owns these resources and `dispose` releases all of them. A microphone that
 * is still opening, for example behind a permission prompt or while its
 * capture worklet loads, is released at once.
 */
export class VoiceConnection {
  private socket: WebSocket | null = null;
  private mic: MicCapture | null = null;
  private readonly player: PcmPlayer | null;
  /** Aborts a microphone that is still opening when the session is disposed. */
  private readonly micSetup = new AbortController();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  /** True after the socket opened. The server may then have heard words that a closing socket loses. */
  private socketOpened = false;
  /** True after the user stopped the dictation. Its last audio can still be on its way. */
  private finishing = false;
  /** True after `end_turn` was sent: the server now sends the last transcript and ends the session. */
  private endTurnSent = false;
  /**
   * True when some dictated audio may not have reached the server: the worklet
   * did not hand over its last words, or a full socket dropped a frame. Then no
   * end of the dictation is normal.
   */
  private lastAudioIncomplete = false;
  /**
   * True while a dictation has an interim phrase with words that the server
   * has not made final. An end of the session now loses those words.
   */
  private hasUnfinalizedInterim = false;
  private disposed = false;
  /** The user's mute choice. It can change before the microphone opens. */
  private muted = false;

  constructor(readonly mode: VoiceMode, private readonly events: VoiceConnectionEvents) {
    // Only a call plays speech. The player is made now, inside the user's click.
    this.player = mode === 'call' ? createPcmPlayer(events.onPlaying) : null;
  }

  readPlaybackLevel(): number {
    return this.player?.readLevel() ?? 0;
  }

  /** Opens the microphone, then the socket at the URL that `resolveUrl` gives. */
  async open(resolveUrl: () => Promise<string>): Promise<void> {
    let mic: MicCapture;
    try {
      mic = await startMicCapture((frame) => this.sendAudio(frame), this.micSetup.signal, this.events.onMicActive);
    } catch (error) {
      // `dispose` aborted the setup: the microphone is already released and nothing failed.
      if (this.disposed) return;
      throw error;
    }
    if (this.disposed) {
      mic.stop();
      return;
    }
    // Apply a mute that the user chose while the permission prompt was open.
    mic.setMuted(this.muted);
    this.mic = mic;
    const url = await resolveUrl();
    if (this.disposed) return;
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      this.socketOpened = true;
    };
    socket.onmessage = (event: MessageEvent) => this.receive(event.data);
    socket.onclose = (event: CloseEvent) => this.close(this.socketCloseReason(event));
    this.socket = socket;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.mic?.setMuted(muted);
  }

  /** Tells the server that the user ended the session, then releases everything. */
  hangup(): void {
    this.send({ type: 'hangup' });
    this.dispose();
  }

  /**
   * Ends a dictation. The microphone takes no new sound and sends the sound it
   * already took, then stops; after it, `end_turn` tells the server to send
   * the last transcript and end the session. If the server does not do so
   * within `DICTATION_FLUSH_MS`, the client closes the socket and reports
   * that the last words may be lost.
   */
  finishDictation(): void {
    if (this.finishing || this.disposed) return;
    this.finishing = true;
    if (this.socket?.readyState !== WebSocket.OPEN) {
      // Before the socket opens, nothing was heard: the dictation ends now. A
      // socket that opened and is now closing can no longer send the last transcript.
      this.close(this.socketOpened ? 'interrupted' : 'finished');
      return;
    }
    void this.sendLastAudioAndEndTurn();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.flushTimer);
    this.micSetup.abort();
    this.mic?.stop();
    this.player?.close();
    const socket = this.socket;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
      socket.close(NORMAL_CLOSURE);
    }
  }

  /**
   * The last words can still be on their way from the worklet, or wait in a
   * part frame. When the worklet does not hand them over in time, `end_turn`
   * still asks for the transcript of the words the server heard, but the end
   * of the dictation is reported as interrupted.
   */
  private async sendLastAudioAndEndTurn(): Promise<void> {
    const allAudioSent = (await this.mic?.drain()) ?? true;
    // A hangup, an unmount or a closed socket ended the session during the drain.
    if (this.disposed) return;
    this.mic?.stop();
    if (this.socket?.readyState !== WebSocket.OPEN) {
      // The socket started to close during the drain: `end_turn` cannot go out.
      this.close('interrupted');
      return;
    }
    // Keep a mark from a frame that a full socket dropped before or during the drain.
    if (!allAudioSent) this.lastAudioIncomplete = true;
    this.endTurnSent = true;
    this.send({ type: 'end_turn' });
    this.flushTimer = setTimeout(() => this.close('interrupted'), DICTATION_FLUSH_MS);
  }

  /**
   * Only a clean, normal close after `end_turn` ends a dictation normally. A
   * close with code 1000 is not clean when the connection broke during the
   * closing handshake; the last transcript may then be lost.
   */
  private socketCloseReason(event: CloseEvent): VoiceCloseReason {
    if (!this.finishing) return 'lost';
    const normalClose = event.wasClean !== false && event.code === NORMAL_CLOSURE;
    return normalClose && !this.dictationEndsIncomplete() ? 'finished' : 'interrupted';
  }

  /**
   * True when the server ends a dictation without all of its words: the user
   * pressed Stop but `end_turn` has not gone out yet, some audio was lost, or
   * an interim phrase did not become final.
   */
  private dictationEndsIncomplete(): boolean {
    return this.lastAudioIncomplete || this.hasUnfinalizedInterim || (this.finishing && !this.endTurnSent);
  }

  private close(reason: VoiceCloseReason): void {
    if (this.disposed) return;
    this.dispose();
    this.events.onClosed(reason);
  }

  private sendAudio(frame: ArrayBuffer): void {
    // After Stop, audio still goes out until `end_turn`: it is the end of what the user said.
    if (this.muted || this.endTurnSent) return;
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_AUDIO_BYTES) {
      // A dropped frame is speech that the dictation transcript will not have.
      if (this.mode === 'dictate') this.lastAudioIncomplete = true;
      return;
    }
    socket.send(frame);
  }

  private send(frame: ClientVoiceFrame): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(frame));
  }

  private receive(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      this.player?.play(data);
      return;
    }
    if (typeof data !== 'string') return;
    const frame = parseServerFrame(data);
    if (!frame) return;
    // The user talked over the model: drop its queued speech at once.
    if (frame.type === 'barge_in') this.player?.flush();
    if (frame.type === 'transcript_in' && this.mode === 'dictate') {
      // A final frame replaces the interim phrase. An empty interim phrase has no words to lose.
      this.hasUnfinalizedInterim = !frame.final && frame.text.trim().length > 0;
    }
    if (frame.type === 'state' && frame.state === 'ended' && this.dictationEndsIncomplete()) {
      this.close('interrupted');
      return;
    }
    this.events.onFrame(frame);
  }
}

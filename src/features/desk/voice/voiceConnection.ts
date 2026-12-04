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
  private finishing = false;
  private disposed = false;
  /** The user's mute choice. It can change before the microphone opens. */
  private muted = false;

  constructor(readonly mode: VoiceMode, private readonly events: VoiceConnectionEvents) {
    // Only a call plays speech. The player is made now, inside the user's click.
    this.player = mode === 'call' ? createPcmPlayer() : null;
  }

  /** Opens the microphone, then the socket at the URL that `resolveUrl` gives. */
  async open(resolveUrl: () => Promise<string>): Promise<void> {
    let mic: MicCapture;
    try {
      mic = await startMicCapture((frame) => this.sendAudio(frame), this.micSetup.signal);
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
    socket.onclose = (event: CloseEvent) => this.close(this.socketCloseReason(event.code));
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
   * Ends a dictation. The microphone stops now; the server sends the last
   * transcript and ends the session. If it does not do so within
   * `DICTATION_FLUSH_MS`, the client closes the socket and reports that the
   * last words may be lost.
   */
  finishDictation(): void {
    if (this.finishing || this.disposed) return;
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.finishing = true;
      // Before the socket opens, nothing was heard: the dictation ends now. A
      // socket that opened and is now closing can no longer send the last transcript.
      this.close(this.socketOpened ? 'interrupted' : 'finished');
      return;
    }
    // The last words can wait in a part frame: send them before the turn ends.
    this.mic?.flush();
    this.mic?.stop();
    this.finishing = true;
    this.send({ type: 'end_turn' });
    this.flushTimer = setTimeout(() => this.close('interrupted'), DICTATION_FLUSH_MS);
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

  /** Only a clean close after Stop ends a dictation normally. */
  private socketCloseReason(code: number): VoiceCloseReason {
    if (!this.finishing) return 'lost';
    return code === NORMAL_CLOSURE ? 'finished' : 'interrupted';
  }

  private close(reason: VoiceCloseReason): void {
    if (this.disposed) return;
    this.dispose();
    this.events.onClosed(reason);
  }

  private sendAudio(frame: ArrayBuffer): void {
    if (this.muted || this.finishing) return;
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_AUDIO_BYTES) return;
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
    this.events.onFrame(frame);
  }
}

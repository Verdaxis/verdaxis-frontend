import { followScreen } from './screenContext';
import { OUTPUT_SAMPLE_RATE, createPcmPlayer, startMicCapture, type MicCapture, type PcmPlayer } from './pcmAudio';
import { createLocalSpeech } from './localSpeech';
import { interruptsAnswer, parseServerFrame, type ClientVoiceFrame, type ServerVoiceFrame, type VoiceMode } from './voiceProtocol';

/** How long a finished dictation waits for its last transcript before the client closes the socket. */
export const DICTATION_FLUSH_MS = 4000;

/** A single budget for acquiring a voice ticket and opening its socket, after mic setup. */
export const VOICE_CONNECT_TIMEOUT_MS = 15_000;

/**
 * The most microphone audio that may wait in the socket's send buffer: about
 * two seconds of 16 kHz PCM. On a slow uplink, newer frames are dropped
 * instead of queued, so the server never hears speech that is seconds old.
 */
export const MAX_BUFFERED_AUDIO_BYTES = 64 * 1024;

/** The WebSocket close code of a normal end. */
const NORMAL_CLOSURE = 1000;

/** A dictation finished or was interrupted, the socket broke, or the microphone disconnected. */
export type VoiceCloseReason = 'finished' | 'interrupted' | 'failed' | 'lost' | 'mic_lost';

export interface VoiceConnectionEvents {
  /** Disposes this session when its account or workspace no longer matches. */
  stillAllowed: () => boolean;
  onFrame: (frame: ServerVoiceFrame) => void;
  onMicActive: (active: boolean) => void;
  onPlayback: (playing: boolean) => void;
  onUnspoken: (text: string) => void;
  onDictationFinishing: () => void;
  /** The session ended without a hangup or `dispose`. */
  onClosed: (reason: VoiceCloseReason) => void;
}

/**
 * One voice session: the microphone, the playback queue and the socket. It
 * owns these resources and `dispose` releases all of them. A microphone that
 * is still opening, for example behind a permission prompt or while its
 * capture worklet loads, is released at once.
 */
export class VoiceConnection {
  private screenRequested = false;
  private stopScreen?: () => void;
  private socket: WebSocket | null = null;
  private mic: MicCapture | null = null;
  private readonly player: PcmPlayer | null;
  private readonly localSpeech: ReturnType<typeof createLocalSpeech> | null;
  private serverSpeech = false;
  private reply = 0;
  private silenceReply = false;
  private openingAudio?: { chunks: ArrayBuffer[]; bytes: number; timer?: ReturnType<typeof setTimeout> };
  /** Aborts a microphone that is still opening when the session is disposed. */
  private readonly micSetup = new AbortController();
  private connectTimer: ReturnType<typeof setTimeout> | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  /** True after the socket opened. The server may then have heard words that a closing socket loses. */
  private socketOpened = false;
  /** Dictation stopped. Its last audio can still be on its way. */
  private finishing = false;
  /** True after `end_turn` was sent: the server now sends the last transcript and ends the session. */
  private endTurnSent = false;
  /** The microphone cut out, the worklet missed its deadline, or the socket dropped a frame. */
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
    this.player = mode === 'call' ? createPcmPlayer(events.onPlayback) : null;
    this.localSpeech = mode === 'call' ? createLocalSpeech(events) : null;
  }

  readPlaybackLevel(): number {
    return this.player?.readLevel() ?? 0;
  }

  /**
   * Capture this answer, including the audio that can outlast 'listening'.
   * Stopping playback leaves the transcript, microphone and socket intact.
   * The gateway has no cancel frame, so keep reading its text and discard
   * only this answer's sound until a new turn starts.
   */
  playbackStopper(): () => boolean {
    const reply = this.reply;
    return () => {
      if (this.disposed || this.mode !== 'call' || reply !== this.reply || this.silenceReply) return false;
      this.silenceReply = true;
      this.clearPlayback();
      return true;
    };
  }

  private clearPlayback(): void {
    this.localSpeech?.stop();
    this.finishOpeningAudio(false);
    this.player?.flush();
  }

  /** Opens the microphone, then the socket at the URL that `resolveUrl` gives. */
  async open(resolveUrl: () => Promise<string>): Promise<void> {
    let mic: MicCapture;
    try {
      mic = await startMicCapture(
        (frame) => this.sendAudio(frame),
        this.micSetup.signal,
        () => this.microphoneEnded(),
        // Keep the track disabled through setup, ticket and socket negotiation.
        true,
        this.events.onMicActive,
      );
    } catch (error) {
      // `dispose` aborted the setup: the microphone is already released and nothing failed.
      if (this.disposed) return;
      throw error;
    }
    if (this.disposed || !this.events.stillAllowed()) {
      mic.stop();
      return;
    }
    this.mic = mic;
    this.connectTimer = setTimeout(() => this.close('failed'), VOICE_CONNECT_TIMEOUT_MS);
    // Thread creation may still be needed by the composer. Stop waiting for
    // the ticket without cancelling that shared request or opening a late socket.
    const stopped = new Promise<undefined>(resolve => {
      this.micSetup.signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    const url = await Promise.race([resolveUrl(), stopped]);
    if (this.disposed || url === undefined || !this.events.stillAllowed()) return;
    this.screenRequested = this.mode === 'call' && new URL(url, window.location.href).searchParams.get('screen') === '1';
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      if (this.disposed || !this.events.stillAllowed()) return;
      clearTimeout(this.connectTimer);
      this.socketOpened = true;
      mic.setMuted(this.muted);
    };
    socket.onmessage = (event: MessageEvent) => this.receive(event.data);
    socket.onclose = (event: CloseEvent) => this.close(this.socketCloseReason(event));
    this.socket = socket;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.socketOpened && this.events.stillAllowed()) {
      if (!muted && !this.mic?.cancelsEcho()) this.localSpeech?.stop(true);
      this.mic?.setMuted(muted);
    }
  }

  /** Called on the listening boundary, after all of the checked text and PCM.
   * Leave the caller free to interrupt. Don't feed an unprotected microphone
   * our own readback or switch capture off to hide it. */
  readTextReply(text: string): void {
    if (!this.localSpeech || this.disposed || this.silenceReply || this.serverSpeech || !this.events.stillAllowed()) return;
    if (!this.muted && !this.mic?.cancelsEcho()) this.events.onUnspoken(text);
    else this.localSpeech.read(text);
  }

  /** Tells the server that the user ended the session, then releases everything. */
  hangup(): VoiceCloseReason {
    this.send({ type: 'hangup' });
    this.dispose();
    // A forced stop (hidden page, time limit or access change) skips the
    // last transcript, even if the user already asked to finish dictation.
    return this.mode === 'dictate' && this.socketOpened ? 'interrupted' : 'finished';
  }

  /**
   * Ends a dictation. The microphone takes no new sound and sends the sound it
   * already took, then stops; after it, `end_turn` tells the server to send
   * the last transcript and end the session. If the server does not do so
   * within `DICTATION_FLUSH_MS`, the client closes the socket and reports
   * that the last words may be lost.
   */
  finishDictation(): void {
    if (this.finishing || this.disposed || !this.events.stillAllowed()) return;
    this.finishing = true;
    if (this.socket?.readyState !== WebSocket.OPEN) {
      // Before the socket opens, nothing was heard: the dictation ends now. A
      // socket that opened and is now closing can no longer send the last transcript.
      this.close(this.socketOpened ? 'interrupted' : 'finished');
      return;
    }
    this.events.onDictationFinishing();
    void this.sendLastAudioAndEndTurn();
  }

  private microphoneEnded(): void {
    if (this.finishing || this.disposed) return;
    if (this.mode === 'dictate' && this.socket?.readyState === WebSocket.OPEN) {
      // Recover the last available words, even though the device cut off mid-phrase.
      this.lastAudioIncomplete = true;
      this.finishDictation();
      return;
    }
    this.close('mic_lost');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopScreen?.();
    this.localSpeech?.stop();
    clearTimeout(this.connectTimer);
    clearTimeout(this.flushTimer);
    this.micSetup.abort();
    this.mic?.stop();
    this.finishOpeningAudio(false);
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
    if (this.disposed || !this.events.stillAllowed()) return;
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
    if (!this.finishing) return this.mode === 'dictate' && this.socketOpened ? 'interrupted' : 'lost';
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
    if (this.disposed || this.muted || this.endTurnSent || !this.events.stillAllowed()) return;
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

  // Checked audio arrives in bursts. A tiny opening packet can run out
  // before the next one arrives, cutting the first word in two.
  private finishOpeningAudio(play: boolean): void {
    const opening = this.openingAudio;
    if (!opening) return;
    this.openingAudio = undefined;
    clearTimeout(opening.timer);
    if (play && !this.disposed && this.events.stillAllowed()) {
      for (const chunk of opening.chunks) this.player?.play(chunk);
    }
  }

  private receive(data: unknown): void {
    if (this.disposed || !this.events.stillAllowed()) return;
    if (data instanceof ArrayBuffer) {
      if (this.silenceReply) return;
      this.serverSpeech = true;
      this.localSpeech?.stop();
      const opening = this.openingAudio;
      if (!opening) {
        this.player?.play(data);
      } else if (data.byteLength) {
        opening.chunks.push(data);
        opening.bytes += data.byteLength;
        // Start with 300 ms of 16-bit mono audio or after 180 ms, whichever comes first.
        if (opening.bytes >= OUTPUT_SAMPLE_RATE * 2 * 0.3) this.finishOpeningAudio(true);
        else opening.timer ??= setTimeout(() => this.finishOpeningAudio(true), 180);
      }
      return;
    }
    if (typeof data !== 'string') return;
    const frame = parseServerFrame(data);
    if (!frame) return;
    // Older gateways reject unknown client messages. Wait for explicit support.
    if (frame.type === 'screen_ready') {
      if (this.screenRequested && !this.stopScreen) {
        this.stopScreen = followScreen(selection => {
          if (!this.disposed && this.events.stillAllowed()) this.send({ type: 'screen_context', selection });
        });
      }
      return;
    }
    // The gateway returns to listening as soon as it sends a checked answer.
    // Playback can outlast that turn, so a follow-up may arrive without barge_in.
    if (interruptsAnswer(frame)) {
      this.reply++;
      this.silenceReply = false;
      this.serverSpeech = false;
      this.clearPlayback();
    } else if (frame.type === 'state' && frame.state === 'listening') {
      // All packets have arrived. Even a one-word answer can play immediately.
      this.finishOpeningAudio(true);
    } else if (frame.type === 'state' && frame.state === 'speaking') {
      this.openingAudio ??= { chunks: [], bytes: 0 };
      this.serverSpeech = true;
      this.localSpeech?.stop();
    } else if (frame.type === 'transcript_out') {
      this.localSpeech?.stop();
    }
    if (frame.type === 'transcript_in' && this.mode === 'dictate') {
      // A final frame replaces the interim phrase. An empty interim phrase has no words to lose.
      this.hasUnfinalizedInterim = !frame.final && frame.text.trim().length > 0;
    }
    // The gateway sends its terminal error before closing. After Stop,
    // the last phrase can be lost even if it never had a preview.
    const failed = frame.type === 'error';
    const ended = frame.type === 'state' && frame.state === 'ended';
    if (this.mode === 'dictate' && (failed || ended)
      && (this.dictationEndsIncomplete() || (failed && this.finishing))) {
      this.close('interrupted');
      return;
    }
    this.events.onFrame(frame);
    if (frame.type === 'state' && frame.state === 'listening') this.serverSpeech = false;
  }
}

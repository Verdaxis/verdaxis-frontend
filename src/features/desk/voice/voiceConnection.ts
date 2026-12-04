import { createPcmPlayer, startMicCapture, type MicCapture, type PcmPlayer } from './pcmAudio';
import { parseServerFrame, type ClientVoiceFrame, type ServerVoiceFrame, type VoiceMode } from './voiceProtocol';

/** How long a finished dictation waits for its last transcript before the client closes the socket. */
export const DICTATION_FLUSH_MS = 4000;

/** The WebSocket close code of a normal end. */
const NORMAL_CLOSURE = 1000;

/** Why the socket closed: a finished dictation, or a loss that nobody asked for. */
export type VoiceCloseReason = 'finished' | 'lost';

export interface VoiceConnectionEvents {
  onFrame: (frame: ServerVoiceFrame) => void;
  /** The socket closed without a hangup or `dispose`. */
  onClosed: (reason: VoiceCloseReason) => void;
}

/**
 * One voice session: the microphone, the playback queue and the socket. It
 * owns these resources and `dispose` releases all of them. A resource that is
 * acquired after `dispose`, for example a microphone whose permission prompt
 * was still open, is released at once.
 */
export class VoiceConnection {
  private socket: WebSocket | null = null;
  private mic: MicCapture | null = null;
  private readonly player: PcmPlayer | null;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private finishing = false;
  private disposed = false;

  constructor(readonly mode: VoiceMode, private readonly events: VoiceConnectionEvents) {
    // Only a call plays speech. The player is made now, inside the user's click.
    this.player = mode === 'call' ? createPcmPlayer() : null;
  }

  /** Opens the microphone, then the socket at the URL that `resolveUrl` gives. */
  async open(resolveUrl: () => Promise<string>): Promise<void> {
    const mic = await startMicCapture((frame) => this.sendAudio(frame));
    if (this.disposed) {
      mic.stop();
      return;
    }
    this.mic = mic;
    const url = await resolveUrl();
    if (this.disposed) return;
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    socket.onmessage = (event: MessageEvent) => this.receive(event.data);
    socket.onclose = () => this.handleClose();
    this.socket = socket;
  }

  setMuted(muted: boolean): void {
    this.mic?.setMuted(muted);
  }

  /** Tells the server that the user ended the session, then releases everything. */
  hangup(): void {
    this.send({ type: 'hangup' });
    this.dispose();
  }

  /**
   * Ends a dictation. The microphone stops now; the server sends the last
   * transcript and ends the session, or the client closes it after `DICTATION_FLUSH_MS`.
   */
  finishDictation(): void {
    if (this.finishing || this.disposed) return;
    this.finishing = true;
    // Before the socket opens, nothing was heard: the dictation ends now.
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.handleClose();
      return;
    }
    this.mic?.stop();
    this.send({ type: 'end_turn' });
    this.flushTimer = setTimeout(() => this.handleClose(), DICTATION_FLUSH_MS);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.flushTimer);
    this.mic?.stop();
    this.player?.close();
    const socket = this.socket;
    if (!socket) return;
    socket.onmessage = null;
    socket.onclose = null;
    if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
      socket.close(NORMAL_CLOSURE);
    }
  }

  private handleClose(): void {
    if (this.disposed) return;
    const reason: VoiceCloseReason = this.finishing ? 'finished' : 'lost';
    this.dispose();
    this.events.onClosed(reason);
  }

  private sendAudio(frame: ArrayBuffer): void {
    if (this.finishing || this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(frame);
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

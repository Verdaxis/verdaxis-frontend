import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { VOICE_ERROR, type DeskVoice } from '../../voice/useDeskVoice';
import { VoiceCallBar, formatElapsed, voiceErrorKey } from '../VoiceCallBar';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const voice = (overrides: Partial<DeskVoice> = {}): DeskVoice => ({
  state: 'listening',
  mode: 'call',
  heard: '',
  said: '',
  dictationShown: () => true,
  unspoken: null,
  muted: false,
  micActive: true,
  playing: false,
  interrupt: null,
  readPlaybackLevel: vi.fn(() => 0),
  error: null,
  elapsedSeconds: 0,
  liveArtifacts: [],
  priorOrders: new Map(),
  active: true,
  start: vi.fn(async () => undefined),
  hangup: vi.fn(),
  finishDictation: vi.fn(),
  toggleMute: vi.fn(),
  dismissError: vi.fn(),
  ...overrides,
});

describe('VoiceCallBar', () => {
  it('drives the logo from call playback and keeps it mounted through pauses', () => {
    const { rerender } = render(<VoiceCallBar voice={voice({ heard: 'Hello' })} />);
    const bar = screen.getByTestId('voice-call-bar');
    const mark = bar.querySelector('.vela-voice__mark');
    expect(mark).toBeTruthy();
    expect(bar.dataset.playing).toBeUndefined();
    rerender(<VoiceCallBar voice={voice({ playing: true })} />);
    expect(bar.dataset.playing).toBe('true');
    rerender(<VoiceCallBar voice={voice()} />);
    expect(bar.dataset.playing).toBeUndefined();
    expect(bar.querySelector('.vela-voice__mark')).toBe(mark);
  });

  it('interrupts the audio without muting or ending the call', () => {
    const current = voice({ playing: true, interrupt: vi.fn() });
    const { rerender } = render(<VoiceCallBar voice={current} />);
    const button = screen.getByRole('button', { name: 'Interrupt' });
    button.focus();
    fireEvent.click(button);
    expect(current.interrupt).toHaveBeenCalledOnce();
    expect(current.hangup).not.toHaveBeenCalled();
    expect(current.toggleMute).not.toHaveBeenCalled();
    rerender(<VoiceCallBar voice={voice()} />);
    expect(screen.queryByRole('button', { name: 'Interrupt' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('takes no room before a session opens, and still tells a screen reader that voice is off', () => {
    render(<VoiceCallBar voice={voice({ state: 'idle', active: false, micActive: false })} />);
    expect(screen.getByRole('status').textContent).toBe('Voice offMic off');
    expect(screen.getByTestId('voice-call-bar').dataset.presence).toBe('idle');
    expect(screen.getByTestId('voice-call-bar').dataset.rest).toBe('empty');
    expect(screen.queryByRole('button', { name: 'End call' })).toBeNull();
  });

  it('says why voice is unavailable instead of hiding', () => {
    render(<VoiceCallBar blocked voice={voice({ state: 'idle', active: false, micActive: false })} />);
    expect(screen.getByTestId('voice-call-bar').dataset.rest).toBeUndefined();
    expect(screen.getByText('Voice is unavailable in this workspace right now.')).toBeTruthy();
  });

  it('shows the order notice while connecting and clears it for conversation', () => {
    const { rerender } = render(<VoiceCallBar voice={voice({ state: 'connecting' })} />);
    expect(screen.getByText('Voice cannot place orders.').className).not.toContain('sr-only');
    rerender(<VoiceCallBar voice={voice()} />);
    expect(screen.queryByText('Voice cannot place orders.')).toBeNull();
  });

  it('shows the call state, time and controls, and leaves the words to the conversation', () => {
    const current = voice({ elapsedSeconds: 125, heard: 'Spread SG RTM', said: 'The spread is 12 dollars' });
    render(<VoiceCallBar voice={current} />);

    expect(screen.getByRole('status').textContent).toBe('ListeningMic on');
    expect(screen.getByText('2:05')).toBeTruthy();
    expect(screen.queryByText('Spread SG RTM')).toBeNull();
    expect(screen.queryByText('The spread is 12 dollars')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Mute the microphone' }));
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    expect(current.toggleMute).toHaveBeenCalled();
    expect(current.hangup).toHaveBeenCalled();
  });

  it('swaps the mute icon in one place and keeps the name of the button', () => {
    const { rerender } = render(<VoiceCallBar voice={voice()} />);
    const shown = () => screen.getByRole('button', { name: 'Mute the microphone' })
      .querySelector('[data-shown="true"] svg')?.classList.toString();
    expect(shown()).toContain('lucide-mic ');
    rerender(<VoiceCallBar voice={voice({ muted: true, micActive: false })} />);
    expect(shown()).toContain('lucide-mic-off');
  });

  it('announces only a reply without speech, again when the same reply repeats', () => {
    const live = () => document.querySelector('[aria-live="polite"]');
    const { rerender } = render(<VoiceCallBar voice={voice()} />);
    const region = live();
    rerender(<VoiceCallBar voice={voice({ said: 'B30 is 761 dollars', unspoken: null })} />);
    expect(region?.textContent).toBe('');
    rerender(<VoiceCallBar voice={voice({ said: 'Not played.', unspoken: { id: 1, text: 'Not played.' } })} />);
    const first = region?.firstElementChild;
    expect(first?.textContent).toBe('Vela: Not played.');
    rerender(<VoiceCallBar voice={voice({ said: 'Not played.', unspoken: { id: 2, text: 'Not played.' } })} />);
    expect(live()).toBe(region);
    expect(region?.firstElementChild).not.toBe(first);
  });

  it('offers to stop a dictation and has no mute', () => {
    const current = voice({ mode: 'dictate' });
    render(<VoiceCallBar voice={current} />);

    expect(screen.queryByRole('button', { name: 'Mute the microphone' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop dictation' }));
    expect(current.finishDictation).toHaveBeenCalled();
  });

  it('explains a refused microphone', () => {
    render(<VoiceCallBar voice={voice({ state: 'error', active: false, error: VOICE_ERROR.micDenied })} />);
    expect(screen.getByRole('alert').textContent).toContain('Allow microphone access');
  });

  it('explains a dictation that stopped before its last words arrived', () => {
    render(<VoiceCallBar voice={voice({ state: 'error', active: false, error: VOICE_ERROR.dictationInterrupted })} />);
    expect(screen.getByRole('alert').textContent).toContain('Dictation cut off. Check the last few words before sending.');
  });
});

describe('voice helpers', () => {
  it('formats the elapsed time', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(900)).toBe('15:00');
  });

  it('gives an unknown server error the general message', () => {
    expect(voiceErrorKey('SOMETHING_NEW')).toBe('voice.errors.generic');
    expect(voiceErrorKey('DESK_PAUSED')).toBe('errors.paused');
  });

  it('explains the voice ticket refusals', () => {
    expect(voiceErrorKey('VOICE_TICKET_INVALID')).toBe('voice.errors.connectionFailed');
    expect(voiceErrorKey('VOICE_TICKET_USED')).toBe('voice.errors.connectionFailed');
    expect(voiceErrorKey('VOICE_UNAVAILABLE')).toBe('voice.errors.unavailable');
    expect(voiceErrorKey('VOICE_BUSY')).toBe('voice.errors.unavailable');
  });
});

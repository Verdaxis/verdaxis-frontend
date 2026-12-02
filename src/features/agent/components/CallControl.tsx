// Start and end a voice call. The call itself is in useVoiceCall; this bar shows its state, the time
// left, and why a call ended or did not start. Nothing here confirms a draft: Confirm is a click on
// the draft card.
import { Phone, PhoneOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { VoiceCallControls } from '../hooks/useVoiceCall';
import type { CallProblem } from '../voice/voiceCall';

const SECONDS_PER_MINUTE = 60;

/** 900 → "15:00". */
export function formatCallTime(seconds: number) {
    const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
    const rest = String(seconds % SECONDS_PER_MINUTE).padStart(2, '0');
    return `${minutes}:${rest}`;
}

function problemText(problem: CallProblem, t: TFunction<'agent'>) {
    if (problem.kind === 'rate_limited' && problem.retryAfterSeconds !== undefined) {
        return t('call.problem.wait', { seconds: problem.retryAfterSeconds });
    }
    return t(`call.problem.${problem.kind}`);
}

function statusText(call: VoiceCallControls, t: TFunction<'agent'>) {
    if (call.state === 'connecting') return t('call.connecting');
    if (call.state === 'live') return t('call.live');
    if (call.state === 'ended' && call.endReason) return t(`call.ended.${call.endReason}`);
    return '';
}

const barStyle = [
    'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-200 px-4 py-2',
    'dark:border-slate-700',
].join(' ');
const buttonStyle = [
    'flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium',
    'transition-colors focus-visible:ring-2 focus-visible:ring-verdaxis disabled:opacity-50',
].join(' ');
const startButtonStyle = 'border-slate-300 hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800';
const endButtonStyle = 'border-red-600 bg-red-600 text-white hover:bg-red-700';

interface CallControlProps {
    call: VoiceCallControls;
    disabled: boolean;
}

export function CallControl({ call, disabled }: CallControlProps) {
    const { t } = useTranslation('agent');
    const inCall = call.state === 'connecting' || call.state === 'live';
    const status = statusText(call, t);
    return (
        <div className={barStyle}>
            {inCall ? (
                <button type="button" onClick={call.end} className={`${buttonStyle} ${endButtonStyle}`}>
                    <PhoneOff size={16} aria-hidden="true" />
                    {t('call.end')}
                </button>
            ) : (
                <button
                    type="button"
                    onClick={call.start}
                    disabled={disabled}
                    className={`${buttonStyle} ${startButtonStyle}`}
                >
                    <Phone size={16} aria-hidden="true" />
                    {t('call.start')}
                </button>
            )}
            {call.state === 'live' && (
                <span className="text-xs tabular-nums text-slate-600 dark:text-slate-300">
                    {t('call.timeLeft', { time: formatCallTime(call.secondsLeft) })}
                </span>
            )}
            <p role="status" className="min-w-0 text-xs text-slate-600 dark:text-slate-300">{status}</p>
            {call.problem && (
                <p role="alert" className="min-w-0 text-xs text-amber-800 dark:text-amber-200">
                    {problemText(call.problem, t)}
                </p>
            )}
        </div>
    );
}

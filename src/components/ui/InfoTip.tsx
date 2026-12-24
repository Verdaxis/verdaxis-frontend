import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface InfoTipProps {
    /** What the text explains, such as the label or heading beside it. It names the button. */
    about: string;
    /** The explanation. Plain text: a tip holds no links or controls. */
    children: string;
    /** Set it when a field points at this text with `aria-describedby`. */
    id?: string;
    className?: string;
}

const GAP = 6;
const EDGE = 12;
const LEAVE_DELAY_MS = 120;

/**
 * An explanation behind a small "i" button. It opens on hover, keyboard focus
 * and tap, and closes on Escape or a tap elsewhere. Put it beside a label or
 * heading, never inside a `<label>`. Errors, risks and what a form still needs
 * stay in plain sight: see "Fewer words" in docs/design-system.md.
 */
export const InfoTip: React.FC<InfoTipProps> = ({ about, children, id, className = '' }) => {
    const { t } = useTranslation('common');
    const ownId = useId();
    const textId = id ?? ownId;
    const [open, setOpen] = useState(false);
    const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
    const pinned = useRef(false);
    const leaveTimer = useRef<number | undefined>(undefined);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const bubbleRef = useRef<HTMLDivElement>(null);

    const show = () => {
        window.clearTimeout(leaveTimer.current);
        setOpen(true);
    };
    const close = () => {
        window.clearTimeout(leaveTimer.current);
        pinned.current = false;
        setOpen(false);
    };
    // The short wait lets the pointer travel from the button to the text.
    const leave = () => {
        if (pinned.current) return;
        window.clearTimeout(leaveTimer.current);
        leaveTimer.current = window.setTimeout(close, LEAVE_DELAY_MS);
    };

    useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

    useLayoutEffect(() => {
        if (!open) {
            setPlace(null);
            return undefined;
        }
        const position = () => {
            if (!buttonRef.current || !bubbleRef.current) return;
            const button = buttonRef.current.getBoundingClientRect();
            const { offsetWidth: width, offsetHeight: height } = bubbleRef.current;
            const below = button.bottom + GAP;
            const above = button.top - GAP - height;
            setPlace({
                left: Math.max(EDGE, Math.min(button.left + button.width / 2 - width / 2, window.innerWidth - width - EDGE)),
                top: below + height > window.innerHeight - EDGE && above >= EDGE ? above : below,
            });
        };
        position();
        window.addEventListener('scroll', position, true);
        window.addEventListener('resize', position);
        return () => {
            window.removeEventListener('scroll', position, true);
            window.removeEventListener('resize', position);
        };
    }, [open, children]);

    useEffect(() => {
        if (!open) return undefined;
        // First in line, so that Escape closes the tip and not the dialog around it.
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            close();
        };
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target as Node;
            if (!buttonRef.current?.contains(target) && !bubbleRef.current?.contains(target)) close();
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [open]);

    return (
        <span className={`inline-flex shrink-0 align-middle ${className}`}>
            <button
                ref={buttonRef}
                type="button"
                aria-label={t('infoTip.label', { topic: about })}
                aria-describedby={textId}
                data-info-tip
                onPointerEnter={(event) => { if (event.pointerType !== 'touch') show(); }}
                onPointerLeave={(event) => { if (event.pointerType !== 'touch') leave(); }}
                // A press also moves the focus here; only the keyboard opens the tip that way.
                onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) show(); }}
                onBlur={close}
                onClick={(event) => {
                    event.stopPropagation();
                    if (pinned.current) {
                        close();
                    } else {
                        pinned.current = true;
                        show();
                    }
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-slate-500 transition-colors hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
            >
                <Info size={14} aria-hidden="true" />
            </button>
            {/* Always here for screen readers; the bubble only shows it. */}
            <span id={textId} hidden>{children}</span>
            {open && createPortal(
                <div
                    ref={bubbleRef}
                    aria-hidden="true"
                    data-info-tip-text
                    onPointerEnter={show}
                    onPointerLeave={leave}
                    className="fixed z-[13100] w-max max-w-[min(300px,calc(100vw-24px))] rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-slate-700 shadow-xl dark:border-slate-700 dark:bg-verdaxis-float dark:text-slate-200"
                    style={place ?? { left: 0, top: 0, visibility: 'hidden' }}
                >
                    {children}
                </div>,
                document.body,
            )}
        </span>
    );
};

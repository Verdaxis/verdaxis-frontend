import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, createContext, useContext } from 'react';
import { CheckCircle2, AlertTriangle, Info, X, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { positionsOf, prefersReducedMotion, rubberBand, slideFrom } from './motion/effects';

export type ToastType = 'success' | 'warning' | 'info' | 'trade';

interface Toast {
    id: number;
    type: ToastType;
    title: string;
    message?: string;
    duration?: number;
    /** Measured once the toast is on the page. */
    height?: number;
}

interface ToastContextType {
    addToast: (toast: Omit<Toast, 'id' | 'height'>) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

let toastId = 0;

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { t } = useTranslation('common');
    const [toasts, setToasts] = useState<Toast[]>([]);

    const addToast = useCallback((toast: Omit<Toast, 'id' | 'height'>) => {
        const id = ++toastId;
        setToasts(prev => [...prev, { ...toast, id }].slice(-5)); // Max 5 toasts
    }, []);

    const removeToast = useCallback((id: number) => {
        setToasts(prev => prev.filter(t => t.id !== id));
    }, []);

    const measureToast = useCallback((id: number, height: number) => {
        setToasts(prev => prev.map(t => (t.id === id ? { ...t, height } : t)));
    }, []);

    // Global 429 signal from the API layer (Sprint 3 item 15). Debounced so a
    // burst of throttled polls produces one toast, not five.
    const lastRateLimitToastRef = React.useRef(0);
    useEffect(() => {
        const onRateLimited = () => {
            const now = Date.now();
            if (now - lastRateLimitToastRef.current < 15000) return;
            lastRateLimitToastRef.current = now;
            addToast({
                type: 'warning',
                title: t('toast.rateLimit.title'),
                message: t('toast.rateLimit.message'),
                duration: 6000,
            });
        };
        window.addEventListener('verdaxis:rate-limited', onRateLimited);
        return () => window.removeEventListener('verdaxis:rate-limited', onRateLimited);
    }, [addToast, t]);

    const context = useMemo(() => ({ addToast }), [addToast]);

    return (
        <ToastContext.Provider value={context}>
            {children}
            {/* Announce additions without rereading earlier toasts or announcing removals. */}
            <div className="sr-only" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions">
                {toasts.map(({ id, title, message }) => (
                    <div key={id}>{message ? `${title}. ${message}` : title}</div>
                ))}
            </div>
            <ToastStack toasts={toasts} onRemove={removeToast} onMeasure={measureToast} />
        </ToastContext.Provider>
    );
};

export const useToast = () => {
    const ctx = useContext(ToastContext);
    if (!ctx) throw new Error('useToast must be used within ToastProvider');
    return ctx;
};

const GAP = 8;
const PEEK = 10;
const MAX_EDGES = 3;

interface ToastStackProps {
    toasts: Toast[];
    onRemove: (id: number) => void;
    onMeasure: (id: number, height: number) => void;
}

const ToastStack: React.FC<ToastStackProps> = ({ toasts, onRemove, onMeasure }) => {
    const { t } = useTranslation('common');
    const stackRef = useRef<HTMLDivElement>(null);
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const open = hovered || focused;

    useLayoutEffect(() => {
        if (toasts.length === 0) {
            setHovered(false);
            setFocused(false);
        } else if (focused && !stackRef.current?.contains(document.activeElement)) {
            // The toast that held keyboard focus is gone: go on with the newest one.
            stackRef.current?.querySelector('button')?.focus();
        }
    }, [toasts, focused]);

    // A finger has no hover: a touch opens the stack, and a touch elsewhere closes it.
    useEffect(() => {
        if (!hovered) return;
        const onPointerDown = (event: PointerEvent) => {
            if (!stackRef.current?.contains(event.target as Node)) setHovered(false);
        };
        // React sends no pointerleave when the toast under the pointer is removed.
        const onPointerMove = (event: PointerEvent) => {
            if (event.pointerType !== 'touch') onPointerDown(event);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('pointermove', onPointerMove, true);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('pointermove', onPointerMove, true);
        };
    }, [hovered]);

    // Newest first, so Tab enters at the front toast, which opens the stack, and goes on to the older ones.
    const ordered = [...toasts].reverse();
    const front = ordered[0]?.height ?? 0;
    let listHeight = 0;
    const items = ordered.map((toast, index) => {
        const height = toast.height ?? 0;
        const depth = Math.min(index, MAX_EDGES);
        const shift = open ? -listHeight : height - front - depth * PEEK;
        // Behind the front toast, a taller one is cut off at the front toast's lower edge.
        const cut = open || height <= front ? -24 : height - front;
        listHeight += height + GAP;
        return (
            <ToastItem
                key={toast.id}
                toast={toast}
                dismissLabel={t('toast.dismiss')}
                paused={open}
                inert={!open && index > 0}
                style={{
                    zIndex: ordered.length - index,
                    transform: `translateY(${shift}px) scale(${open ? 1 : 1 - depth * 0.05})`,
                    clipPath: `inset(-100px -100px ${cut}px)`,
                    opacity: open || index <= MAX_EDGES ? 1 : 0,
                }}
                onRemove={onRemove}
                onMeasure={onMeasure}
            />
        );
    });
    const height = open ? listHeight - GAP : front + Math.min(ordered.length - 1, MAX_EDGES) * PEEK;

    return (
        <div
            ref={stackRef}
            className="fixed bottom-4 right-4 z-[100] w-[min(24rem,calc(100vw-2rem))]"
            style={{ height: ordered.length ? height : 0 }}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={(event) => { if (event.pointerType !== 'touch') setHovered(false); }}
            onFocus={(event) => { if (event.target.matches(':focus-visible')) setFocused(true); }}
            onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
        >
            {items}
        </div>
    );
};

const TOAST_ICONS = {
    success: <CheckCircle2 size={18} className="shrink-0 text-emerald-500" />,
    warning: <AlertTriangle size={18} className="shrink-0 text-amber-500" />,
    info: <Info size={18} className="shrink-0 text-blue-500" />,
    trade: <Zap size={18} className="shrink-0 text-violet-500" />,
};

const TOAST_BORDERS = {
    success: 'border-l-emerald-500',
    warning: 'border-l-amber-500',
    info: 'border-l-blue-500',
    trade: 'border-l-violet-500',
};

const OFF_SCREEN = 'translateX(calc(100% + 2rem))';
const EXIT_MS = 180;
const SWIPE_DISTANCE = 100;
const FLICK_DISTANCE = 24;
const FLICK_SPEED = 0.4; // px per ms

interface ToastItemProps {
    toast: Toast;
    dismissLabel: string;
    paused: boolean;
    inert: boolean;
    style: React.CSSProperties;
    onRemove: (id: number) => void;
    onMeasure: (id: number, height: number) => void;
}

const ToastItem: React.FC<ToastItemProps> = ({ toast, dismissLabel, paused, inert, style, onRemove, onMeasure }) => {
    const { id } = toast;
    const cardRef = useRef<HTMLDivElement>(null);
    const remaining = useRef(toast.duration || 5000);
    const exitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const drag = useRef<{ pointerId: number; x: number; time: number } | null>(null);

    useLayoutEffect(() => {
        const card = cardRef.current!;
        let height = -1;
        const measure = () => {
            if (card.offsetHeight === height) return;
            height = card.offsetHeight;
            onMeasure(id, height);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(card);
        if (!prefersReducedMotion()) {
            card.animate?.(
                [{ transform: OFF_SCREEN, opacity: 0 }, { transform: 'none', opacity: 1 }],
                { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
            );
        }
        return () => {
            observer.disconnect();
            clearTimeout(exitTimer.current);
            exitTimer.current = undefined;
        };
    }, [id, onMeasure]);

    const leave = () => {
        if (exitTimer.current !== undefined) return;
        const card = cardRef.current;
        if (!card?.animate || prefersReducedMotion()) {
            onRemove(id);
            return;
        }
        card.animate({ transform: OFF_SCREEN, opacity: 0 }, { duration: EXIT_MS, easing: 'ease-out', fill: 'forwards' });
        // A timer, because animations do not finish in a hidden browser tab.
        exitTimer.current = setTimeout(() => onRemove(id), EXIT_MS);
    };

    useEffect(() => {
        if (paused) return;
        const started = Date.now();
        const timer = setTimeout(leave, remaining.current);
        return () => {
            clearTimeout(timer);
            remaining.current -= Date.now() - started;
        };
    }, [paused]);

    const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || drag.current || exitTimer.current !== undefined) return;
        // A captured pointer would take the click away from the button.
        if ((event.target as Element).closest('button')) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, time: Date.now() };
    };

    const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!drag.current || drag.current.pointerId !== event.pointerId) return;
        const distance = event.clientX - drag.current.x;
        event.currentTarget.style.transform = `translateX(${distance > 0 ? distance : rubberBand(distance, 40)}px)`;
    };

    const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!drag.current || drag.current.pointerId !== event.pointerId) return;
        const { x, time } = drag.current;
        drag.current = null;
        const distance = event.clientX - x;
        const flicked = distance > FLICK_DISTANCE && distance / (Date.now() - time) > FLICK_SPEED;
        if (event.type === 'pointerup' && (distance > SWIPE_DISTANCE || flicked)) {
            leave();
            return;
        }
        const card = event.currentTarget;
        const before = positionsOf([card]);
        card.style.transform = '';
        slideFrom(before);
    };

    return (
        <div
            inert={inert}
            style={style}
            className="absolute inset-x-0 bottom-0 origin-top transition-[transform,opacity,clip-path] duration-200 ease-out motion-reduce:transition-none"
        >
            <div
                ref={cardRef}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                className={`relative touch-pan-y select-none bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 border-l-4 ${TOAST_BORDERS[toast.type]} rounded-lg shadow-lg p-3 pr-10`}
            >
                <button
                    type="button"
                    aria-label={dismissLabel}
                    onClick={leave}
                    className="absolute top-[3px] right-[3px] grid h-8 w-8 place-items-center text-slate-400 hover:text-slate-600"
                >
                    <X size={14} aria-hidden="true" />
                </button>
                <div className="flex items-start gap-2.5">
                    {TOAST_ICONS[toast.type]}
                    <div className="min-w-0 break-words">
                        <div className="text-sm font-bold text-slate-800 dark:text-slate-200">{toast.title}</div>
                        {toast.message && <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{toast.message}</div>}
                    </div>
                </div>
            </div>
        </div>
    );
};

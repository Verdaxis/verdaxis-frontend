import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from '../components/Toast';
import i18n from '../i18n';

function ToastActions() {
    const { addToast } = useToast();
    return (
        <>
            <button onClick={() => addToast({ type: 'success', title: 'Alert saved', message: 'Your price alert is active.' })}>Save</button>
            <button onClick={() => addToast({ type: 'info', title: 'Alert removed' })}>Remove</button>
        </>
    );
}

it('adds each new toast once to a persistent polite status without moving focus', () => {
    render(<ToastProvider><ToastActions /></ToastProvider>);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.getAttribute('aria-atomic')).toBe('false');
    expect(status.getAttribute('aria-relevant')).toBe('additions');

    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);
    const saved = within(status).getByText('Alert saved. Your price alert is active.');
    expect(document.activeElement).toBe(save);

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByRole('status')).toBe(status);
    expect(within(status).getByText('Alert saved. Your price alert is active.')).toBe(saved);
    expect(within(status).getByText('Alert removed')).toBeTruthy();
});

it('names the dismiss button in Simplified Chinese and lets the user close the toast', async () => {
    const previousLanguage = i18n.language;
    try {
        await i18n.changeLanguage('zh');
        const { unmount } = render(<ToastProvider><ToastActions /></ToastProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
        expect(screen.queryByText('Alert saved')).toBeNull();
        expect(screen.getByRole('status').textContent).toBe('');
        unmount();
    } finally {
        await i18n.changeLanguage(previousLanguage);
    }
});

// jsdom has no PointerEvent, so an event would have no button, position or pointer.
class FakePointerEvent extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.pointerType = init.pointerType ?? 'mouse';
    }
}

describe('toast stack', () => {
    const HEIGHTS: Record<string, number> = { short: 50, tall: 120 };
    let add: ReturnType<typeof useToast>['addToast'];
    const Capture = () => {
        add = useToast().addToast;
        return null;
    };
    const addToasts = (...titles: string[]) => act(() => {
        titles.forEach(title => add({ type: 'info', title }));
    });
    const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
    const buttons = () => screen.queryAllByRole('button', { name: 'Dismiss notification' });
    const card = (index: number) => buttons()[index].parentElement!;
    const slot = (index: number) => card(index).parentElement!;
    const isInert = (index: number) => slot(index).hasAttribute('inert');
    const stack = () => slot(0).parentElement!;
    const drag = (element: Element, distance: number, ms: number) => {
        fireEvent.pointerDown(element, { pointerId: 1, button: 0, clientX: 100 });
        fireEvent.pointerMove(element, { pointerId: 1, clientX: 100 + distance });
        advance(ms);
    };
    const release = (element: Element, distance: number) => (
        fireEvent.pointerUp(element, { pointerId: 1, clientX: 100 + distance })
    );

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('PointerEvent', FakePointerEvent);
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height(this: HTMLElement) {
            return HEIGHTS[this.textContent ?? ''] ?? 50;
        });
        render(<ToastProvider><Capture /></ToastProvider>);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        Reflect.deleteProperty(Element.prototype, 'animate');
    });

    it('keeps older toasts behind the newest one and lists all of them while hovered', () => {
        addToasts('tall', 'short');
        expect(card(0).textContent).toBe('short');
        expect(isInert(0)).toBe(false);
        expect(isInert(1)).toBe(true);
        // The top of the tall toast shows 10px above the short one, and its lower part is cut off.
        expect(slot(1).style.transform).toBe('translateY(60px) scale(0.95)');
        expect(slot(1).style.clipPath).toContain('70px');
        expect(stack().style.height).toBe('60px');

        fireEvent.pointerEnter(stack());
        expect(isInert(1)).toBe(false);
        expect(slot(0).style.transform).toBe('translateY(0px) scale(1)');
        expect(slot(1).style.transform).toBe('translateY(-58px) scale(1)');
        expect(stack().style.height).toBe('178px');
        fireEvent.pointerLeave(stack(), { pointerType: 'mouse' });
        expect(isInert(1)).toBe(true);
    });

    it('shows at most three edges behind the front toast and keeps five toasts', () => {
        addToasts('a', 'b', 'c', 'd', 'e', 'f');
        expect(buttons().map((_, index) => card(index).textContent)).toEqual(['f', 'e', 'd', 'c', 'b']);
        expect(buttons().map((_, index) => slot(index).style.opacity)).toEqual(['1', '1', '1', '1', '0']);
    });

    it('opens for keyboard focus and moves the focus on when a toast is dismissed', () => {
        addToasts('a', 'b');
        act(() => buttons()[0].focus());
        expect(isInert(1)).toBe(false);
        advance(20000);
        expect(buttons()).toHaveLength(2);

        fireEvent.click(buttons()[0]);
        expect(buttons()).toHaveLength(1);
        expect(document.activeElement).toBe(buttons()[0]);
        act(() => buttons()[0].blur());
        advance(5000);
        expect(buttons()).toHaveLength(0);
    });

    it('stops the time of every toast while hovered and goes on with the rest of it', () => {
        addToasts('a');
        advance(4000);
        fireEvent.pointerEnter(stack());
        advance(20000);
        fireEvent.pointerLeave(stack(), { pointerType: 'mouse' });
        advance(999);
        expect(buttons()).toHaveLength(1);
        advance(1);
        expect(buttons()).toHaveLength(0);
    });

    it('closes when the pointer moves elsewhere after its toast was removed, which sends no leave event', () => {
        addToasts('a', 'b');
        fireEvent.pointerEnter(stack());
        fireEvent.pointerMove(card(1), { pointerType: 'mouse' });
        expect(isInert(1)).toBe(false);
        fireEvent.pointerMove(document.body, { pointerType: 'mouse' });
        expect(isInert(1)).toBe(true);
    });

    it('stays open after a touch until the user touches something else', () => {
        addToasts('a', 'b');
        fireEvent.pointerEnter(stack(), { pointerType: 'touch' });
        fireEvent.pointerLeave(stack(), { pointerType: 'touch' });
        expect(isInert(1)).toBe(false);
        fireEvent.pointerDown(document.body);
        expect(isInert(1)).toBe(true);
    });

    it.each([
        ['a long drag to the right', 120, 2000, 0],
        ['a short flick to the right', 40, 50, 0],
        ['a short slow drag to the right', 40, 1000, 1],
        ['a drag to the left', -300, 50, 1],
    ])('%s dismisses or springs back', (_name, distance, ms, left) => {
        addToasts('a');
        const element = card(0);
        drag(element, distance, ms);
        release(element, distance);
        expect(buttons()).toHaveLength(left);
        if (left) expect(element.style.transform).toBe('');
    });

    it('resists a drag to the left, and springs back when the browser takes the pointer to scroll', () => {
        addToasts('a');
        drag(card(0), -300, 0);
        const shift = Number(card(0).style.transform.match(/-?[\d.]+/)?.[0]);
        expect(shift).toBeLessThan(-20);
        expect(shift).toBeGreaterThan(-40);
        fireEvent.pointerCancel(card(0), { pointerId: 1 });
        expect(card(0).style.transform).toBe('');
        expect(buttons()).toHaveLength(1);
    });

    it('does not start a swipe on the dismiss button', () => {
        addToasts('a');
        drag(buttons()[0], 200, 0);
        expect(card(0).style.transform).toBe('');
    });

    it('slides a toast out before it removes it, once', () => {
        const animate = vi.fn();
        Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
        addToasts('a');
        animate.mockClear();
        fireEvent.click(buttons()[0]);
        fireEvent.click(buttons()[0]);
        expect(animate).toHaveBeenCalledTimes(1);
        expect(buttons()).toHaveLength(1);
        advance(180);
        expect(buttons()).toHaveLength(0);
    });
});

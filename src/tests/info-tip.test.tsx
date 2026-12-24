import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InfoTip } from '../components/ui/InfoTip';
import i18n from '../i18n';

const bubble = () => document.querySelector('[data-info-tip-text]');
const tip = () => screen.getByRole('button', { name: 'More about Port' });

describe('InfoTip', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.useFakeTimers();
    render(<><InfoTip about="Port" id="port-help">Where the fuel is delivered.</InfoTip><input aria-describedby="port-help" /><p>elsewhere</p></>);
  });
  afterEach(() => vi.useRealTimers());

  it('gives the text to a screen reader before it opens', () => {
    expect(bubble()).toBeNull();
    expect(tip().getAttribute('aria-describedby')).toBe('port-help');
    expect(document.getElementById('port-help')?.textContent).toBe('Where the fuel is delivered.');
  });

  it('opens on hover and stays while the pointer is on the text', () => {
    fireEvent.pointerEnter(tip(), { pointerType: 'mouse' });
    expect(bubble()?.textContent).toBe('Where the fuel is delivered.');
    fireEvent.pointerLeave(tip(), { pointerType: 'mouse' });
    fireEvent.pointerEnter(bubble()!);
    act(() => { vi.advanceTimersByTime(500); });
    expect(bubble()).toBeTruthy();
    fireEvent.pointerLeave(bubble()!);
    act(() => { vi.advanceTimersByTime(500); });
    expect(bubble()).toBeNull();
  });

  it('opens on a tap, and closes on a second tap or one elsewhere', () => {
    fireEvent.click(tip());
    expect(bubble()).toBeTruthy();
    fireEvent.click(tip());
    expect(bubble()).toBeNull();
    fireEvent.click(tip());
    fireEvent.pointerDown(screen.getByText('elsewhere'));
    expect(bubble()).toBeNull();
  });

  it('closes on Escape without closing the dialog around it', () => {
    const dialogEscape = vi.fn();
    document.addEventListener('keydown', dialogEscape);
    fireEvent.click(tip());
    fireEvent.keyDown(tip(), { key: 'Escape' });
    expect(bubble()).toBeNull();
    expect(dialogEscape).not.toHaveBeenCalled();
    fireEvent.keyDown(tip(), { key: 'Escape' });
    expect(dialogEscape).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', dialogEscape);
  });
});

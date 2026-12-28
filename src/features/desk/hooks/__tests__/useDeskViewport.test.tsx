import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDeskViewport } from '../useDeskViewport';

function Desk({ loading, reading }: { loading?: boolean; reading?: boolean }) {
  const ref = useDeskViewport();
  if (loading) return null;
  return (
    <>
      <div ref={ref} data-testid="shell">
        {!reading && <textarea aria-label="Quote" />}
        <input aria-label="Instruction" readOnly={reading} />
        <button type="button">Send</button>
      </div>
      <input aria-label="Outside" />
    </>
  );
}

function mockViewport(height = 800) {
  const viewport = Object.assign(new EventTarget(), { height, offsetTop: 0, scale: 1 });
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('visualViewport', viewport);
  return (changes: Partial<Pick<VisualViewport, 'height' | 'offsetTop' | 'scale'>>, event = 'resize') => {
    Object.assign(viewport, changes);
    viewport.dispatchEvent(new Event(event));
  };
}

function expectNormal(shell: HTMLElement) {
  expect(shell.hasAttribute('data-keyboard')).toBe(false);
  expect(shell.style.getPropertyValue('--desk-visible-height')).toBe('');
  expect(shell.style.getPropertyValue('--desk-visible-top')).toBe('');
}

afterEach(() => { vi.unstubAllGlobals(); });

it('tracks keyboard height and panning after a delayed mount, without moving Send on blur', () => {
  const change = mockViewport();
  const { rerender } = render(<Desk loading />);
  rerender(<Desk />);
  const shell = screen.getByTestId('shell');
  const quote = screen.getByLabelText('Quote');
  quote.focus();
  expectNormal(shell);
  change({ height: 410 });
  expect(shell.dataset.keyboard).toBe('true');
  expect(shell.style.getPropertyValue('--desk-visible-height')).toBe('410px');
  change({ offsetTop: 127 }, 'scroll');
  expect(shell.style.getPropertyValue('--desk-visible-top')).toBe('127px');
  quote.blur();
  change({ offsetTop: 80 }, 'scroll');
  expect(shell.dataset.keyboard).toBe('true');
  screen.getByLabelText('Instruction').focus();
  screen.getByRole('button').focus();
  expect(shell.dataset.keyboard).toBe('true');
  change({ height: 800, offsetTop: 0 });
  expectNormal(shell);
});

it('does not override pinch zoom, browser chrome, or a layout that already resized', () => {
  const change = mockViewport(750);
  render(<Desk />);
  const shell = screen.getByTestId('shell');
  screen.getByLabelText('Instruction').focus();
  expectNormal(shell);
  change({ height: 390, scale: 2 });
  expectNormal(shell);
  change({ scale: 1, offsetTop: -5 });
  expect(shell.style.getPropertyValue('--desk-visible-top')).toBe('0px');
  vi.stubGlobal('innerHeight', 390);
  window.dispatchEvent(new Event('resize'));
  expectNormal(shell);
});

it('only follows its own editable fields, and clears the keyboard layout when the editor leaves', () => {
  const change = mockViewport(390);
  const { rerender, unmount } = render(<Desk />);
  const shell = screen.getByTestId('shell');
  screen.getByRole('button').focus();
  expectNormal(shell);
  screen.getByLabelText('Quote').focus();
  expect(shell.dataset.keyboard).toBe('true');
  screen.getByLabelText('Outside').focus();
  expectNormal(shell);
  screen.getByLabelText('Quote').focus();
  rerender(<Desk reading />);
  change({ height: 405 });
  screen.getByLabelText('Instruction').focus();
  expectNormal(shell);
  rerender(<Desk />);
  screen.getByLabelText('Quote').focus();
  expect(shell.dataset.keyboard).toBe('true');
  unmount();
  change({ height: 380 });
  expectNormal(shell);
});

it('keeps the CSS layout without VisualViewport support', () => {
  vi.stubGlobal('visualViewport', undefined);
  render(<Desk />);
  screen.getByLabelText('Quote').focus();
  expectNormal(screen.getByTestId('shell'));
});

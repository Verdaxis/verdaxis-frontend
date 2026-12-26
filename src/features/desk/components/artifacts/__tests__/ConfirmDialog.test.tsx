import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { ConfirmDialog } from '../ConfirmDialog';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

/** A page with an opener button and a dialog that holds a field before its buttons. */
const DialogHarness: React.FC<{ busy?: boolean; onConfirm?: () => void }> = ({ busy = false, onConfirm = vi.fn() }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open dialog</button>
      <button type="button">Outside</button>
      {open && (
        <ConfirmDialog
          title="Place the order?"
          description="This places a live order."
          confirmLabel="Place order"
          busy={busy}
          onConfirm={onConfirm}
          onCancel={() => setOpen(false)}
        >
          <input aria-label="Note" />
        </ConfirmDialog>
      )}
    </>
  );
};

function openDialog(busy = false) {
  render(<DialogHarness busy={busy} />);
  const opener = screen.getByRole('button', { name: 'Open dialog' });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey });

describe('ConfirmDialog', () => {
  it('starts on Cancel without scrolling past the warning', () => {
    const focus = vi.spyOn(HTMLButtonElement.prototype, 'focus');
    try {
      openDialog();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    } finally {
      focus.mockRestore();
    }
  });

  it('reveals a failed confirmation below a long list of terms', () => {
    const reveal = vi.fn();
    const props = {
      title: 'Place the order?',
      description: 'This places a live order.',
      confirmLabel: 'Place order',
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    };
    const { rerender } = render(<ConfirmDialog {...props} busy />);
    rerender(
      <ConfirmDialog {...props} busy={false}>
        <p role="alert" ref={(element) => { if (element) element.scrollIntoView = reveal; }}>Order expired</p>
      </ConfirmDialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('keeps focus on an enabled field when a busy dialog becomes available again', () => {
    const view = render(<DialogHarness busy />);
    fireEvent.click(screen.getByRole('button', { name: 'Open dialog' }));
    const note = screen.getByRole('textbox', { name: 'Note' });
    note.focus();
    view.rerender(<DialogHarness busy={false} />);
    expect(document.activeElement).toBe(note);
  });

  it('wraps Tab from the last control to the first', () => {
    openDialog();
    screen.getByRole('button', { name: 'Place order' }).focus();

    tab();

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Note' }));
  });

  it('keeps the current terms in view when tabbing between actions', () => {
    openDialog();
    const confirm = screen.getByRole('button', { name: 'Place order' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const focusConfirm = vi.spyOn(confirm, 'focus');
    const focusCancel = vi.spyOn(cancel, 'focus');
    tab();
    expect(document.activeElement).toBe(confirm);
    expect(focusConfirm).toHaveBeenCalledWith({ preventScroll: true });
    tab(true);
    expect(document.activeElement).toBe(cancel);
    expect(focusCancel).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('wraps Shift+Tab from the first control to the last', () => {
    openDialog();
    screen.getByRole('textbox', { name: 'Note' }).focus();

    tab(true);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Place order' }));
  });

  it('brings focus that left the dialog back inside it', () => {
    openDialog();
    screen.getByRole('button', { name: 'Outside', hidden: true }).focus();

    tab();

    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });

  it('keeps focus in the dialog while every button is disabled', () => {
    openDialog(true);

    screen.getByRole('textbox', { name: 'Note' }).focus();
    tab();

    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });

  it('closes on Escape and returns focus to the control that opened it', () => {
    const opener = openDialog();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('moves the focus to the surrounding section when the opener went away with its card', () => {
    const Page: React.FC = () => {
      const [state, setState] = useState<'card' | 'dialog' | 'gone'>('card');
      return (
        <section aria-labelledby="page-heading">
          <h2 id="page-heading">Cards</h2>
          {state !== 'gone' && <button type="button" onClick={() => setState('dialog')}>Remove card</button>}
          {state === 'dialog' && (
            <ConfirmDialog
              title="Remove it?"
              description="You cannot undo this."
              confirmLabel="Remove"
              tone="danger"
              busy={false}
              onConfirm={() => setState('gone')}
              onCancel={vi.fn()}
            />
          )}
        </section>
      );
    };
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Remove card' });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));

    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Cards' }));
  });

  it('leaves focus on another control if the user moved on before close', () => {
    openDialog();
    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it('does not close on Escape while the order is being placed', () => {
    openDialog(true);

    fireEvent.keyDown(document.body, { key: 'Escape' });

    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('fits a short screen and scrolls, so the terms and both buttons stay reachable', () => {
    openDialog();

    const panel = screen.getByRole('dialog');
    expect(panel.className).toContain('max-h-[calc(100dvh-2rem)]');
    expect(panel.className).toContain('overflow-y-auto');
  });
});

it('updates Escape with the visible actions when a review starts and finishes waiting', () => {
  const cancel = vi.fn();
  const confirm = vi.fn();
  function Review({ step }: { step: 'open' | 'waiting' | 'failed' }) {
    // Press Escape at the first opportunity after the action bar changes.
    React.useLayoutEffect(() => {
      if (step !== 'open') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }, [step]);
    return <ConfirmDialog title="Review" description="Terms" confirmLabel="Activate"
      busy={step === 'waiting'} onCancel={cancel} onConfirm={confirm} />;
  }
  const { rerender } = render(<Review step="open" />);
  rerender(<Review step="waiting" />);
  expect(cancel).not.toHaveBeenCalled();
  rerender(<Review step="failed" />);
  expect(cancel).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
});

import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { publishCurveSelection } from '../../../../utils/curveSelection';
import { OfferTableCard } from '../artifacts/OfferTableCard';
import { PortMapLink, PortMapScope } from '../PortMapLink';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const thread = (id: string, ports: string[] = []) => <aside className="desk-drawer">
  <PortMapScope scopeKey={id} comparisonPort="Singapore">
    <PortMapLink port="Shanghai" ports={ports} />
    <PortMapLink port="Unknown" />
    <textarea defaultValue="How much is left?" />
  </PortMapScope>
</aside>;

describe('Vela port comparison', () => {
  it('keeps an empty market in one line and compares it with the quoted port', () => {
    render(<PortMapScope comparisonPort="Singapore">
      <OfferTableCard artifact={{
        artifact_type: 'offer_table', artifact_id: 'offers', market_product: 'BIO_METHANOL',
        availability_window: 'SPOT', certified_only: false, searched_points: ['Shanghai'], rows: [],
      }} />
    </PortMapScope>);
    const line = screen.getByTestId('artifact-offer-table');
    expect(line.textContent).toContain('Bio Methanol · SPOT · No offers');
    fireEvent.click(within(line).getByRole('button', { name: 'Show Shanghai on the map' }));
    expect(within(screen.getByRole('region')).getByText('Singapore')).toBeTruthy();
  });

  it('only opens on request, preserves a new selection, and consumes Escape before the drawer', () => {
    render(thread('a'));
    expect(screen.queryByRole('region')).toBeNull();
    const editor = screen.getByRole<HTMLTextAreaElement>('textbox');
    editor.focus();
    editor.setSelectionRange(1, 3, 'backward');
    const link = screen.getByRole('button', { name: /Show Shanghai/ });
    expect(fireEvent.mouseDown(link)).toBe(false);
    fireEvent.click(link);
    const map = screen.getByRole('region', { name: 'Port map' });
    expect(map.querySelectorAll('.vela-port-pin')).toHaveLength(2);
    expect(within(map).getByText('Singapore')).toBeTruthy();
    expect(within(map).getByText('Shanghai')).toBeTruthy();
    expect(document.activeElement).toBe(editor);
    editor.setSelectionRange(5, 7, 'forward');
    expect(fireEvent.keyDown(editor, { key: 'Escape' })).toBe(false);
    expect(screen.queryByRole('region')).toBeNull();
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([5, 7, 'forward']);
    expect(editor.value).toBe('How much is left?');
  });

  it('uses the explicit pair, does not invent a coordinate, and clears on a thread change', () => {
    const { rerender } = render(thread('a', ['Shanghai', 'Santos']));
    expect(screen.queryByRole('button', { name: /Unknown/ })).toBeNull();
    const link = screen.getByRole('button', { name: /Show Shanghai/ });
    link.focus();
    fireEvent.click(link);
    expect(screen.getByText('Santos')).toBeTruthy();
    expect(screen.queryByText('Singapore')).toBeNull();
    const close = screen.getByRole('button', { name: 'Close map' });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(document.activeElement).toBe(link);
    fireEvent.click(link);
    rerender(thread('b'));
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('compares the port on the curve at tap time without following subsequent market changes', () => {
    render(<PortMapScope><PortMapLink port="Shanghai" /></PortMapScope>);
    const clear = publishCurveSelection({ port: 'Singapore', product: 'BIO_METHANOL', window: 'SPOT' });
    fireEvent.click(screen.getByRole('button', { name: /Shanghai/ }));
    clear();
    const reset = publishCurveSelection({ port: 'Busan', product: 'BIO_METHANOL', window: 'SPOT' });
    try {
      expect(screen.getByText('Singapore')).toBeTruthy();
      expect(screen.queryByText('Busan')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Close map' }));
      fireEvent.click(screen.getByRole('button', { name: /Shanghai/ }));
      expect(screen.getByText('Busan')).toBeTruthy();
    } finally {
      reset();
    }
  });

  it('uses the workspace beside a dock and returns inline without replacing the editor', () => {
    const { container } = render(thread('a'));
    const drawer = container.querySelector('aside')!;
    const measure = vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue({ left: 880 } as DOMRect);
    const editor = screen.getByRole('textbox');
    fireEvent.click(screen.getByRole('button', { name: /Shanghai/ }));
    expect(container.contains(screen.getByRole('region'))).toBe(false);
    measure.mockReturnValue({ left: 0 } as DOMRect);
    fireEvent(window, new Event('resize'));
    expect(container.contains(screen.getByRole('region'))).toBe(true);
    expect(screen.getByRole('textbox')).toBe(editor);
  });
});

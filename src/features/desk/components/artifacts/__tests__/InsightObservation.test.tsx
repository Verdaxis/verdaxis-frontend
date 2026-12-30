import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { InsightObservation } from '../InsightObservation';
import type { ProcurementInsightArtifact } from '../../../api/deskTypes';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => { vi.useRealTimers(); });

const level = {
  market_product: 'BIO_METHANOL', delivery_point: 'Singapore', availability_window: 'SPOT',
  price_usd_per_mt: '905.25', offered_mt: '250.5', needed_mt: '500',
};
const card: ProcurementInsightArtifact = {
  artifact_id: 'a1', artifact_type: 'procurement_insight', topic: 'voyage',
  observation: 'Singapore Bio Methanol SPOT has 250.5 MT at the lowest ask of $905.25/MT.',
  question: 'Want me to check the rest of the book?', offer: level,
};
const when = '2026-01-02T03:04:05Z';

describe('Insight price evidence', () => {
  it('discloses the original price level and exact uncovered tonnes, then returns focus', () => {
    render(<InsightObservation card={card} createdAt={when} />);
    const price = screen.getByRole('button', { name: '$905.25/MT' });
    expect(price.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(price);
    expect(screen.getByText('250.5 MT')).toBeTruthy();
    expect(screen.getByText('249.5 MT short at this price')).toBeTruthy();
    expect(screen.getByText(/Order book/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close price details' }));
    expect(document.activeElement).toBe(price);
    expect(screen.queryByText(/Order book/)).toBeNull();
  });

  it('attaches the saved deadline only to the heading for that booking', () => {
    const booking = { watch_id: 'w1', revision: 3, cutoff_at: '2026-01-02T05:04:05Z', vessel: 'Aurora' };
    render(<InsightObservation card={{ ...card, booking }} createdAt={when} />);
    expect(screen.getByRole('heading', { name: 'Booking for Aurora' }).getAttribute('data-vela-cutoff')).toBe(booking.cutoff_at);
  });

  it('only marks the first minute of an update as recent', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(when));
    render(<InsightObservation card={card} createdAt={when} />);
    expect(screen.getByText('Just now')).toBeTruthy();
    act(() => vi.advanceTimersByTime(60000));
    expect(screen.queryByText('Just now')).toBeNull();
  });

  it('preserves the saved Chinese quote even in another display language', () => {
    const observation = 'Singapore 甲醇 SPOT 最低卖价为每吨 905.25 美元，该价位有 250.5 吨。';
    render(<InsightObservation card={{ ...card, observation }} createdAt={when} />);
    fireEvent.click(screen.getByRole('button', { name: '每吨 905.25 美元' }));
    expect(screen.getByText('249.5 MT short at this price')).toBeTruthy();
  });

  it('does not invent a requirement for a strategy or imply a successful purchase', () => {
    const { rerender } = render(<InsightObservation card={{ ...card, offer: { ...level, needed_mt: undefined } }} createdAt={when} />);
    fireEvent.click(screen.getByRole('button', { name: '$905.25/MT' }));
    expect(screen.queryByText(/needed|at this price/)).toBeNull();
    rerender(<InsightObservation card={{ ...card, offer: { ...level, needed_mt: '250.50000000000001' } }} createdAt={when} />);
    expect(screen.getByText('0.00000000000001 MT short at this price')).toBeTruthy();
    rerender(<InsightObservation card={{ ...card, offer: { ...level, needed_mt: '200' } }} createdAt={when} />);
    expect(screen.getByText('Enough offered at this price')).toBeTruthy();
  });

  it('keeps the original observation when optional evidence is missing, invalid or ambiguous', () => {
    for (const offer of [null, {}, { ...level, delivery_point: 'Shanghai' }, { ...level, price_usd_per_mt: '905' }, { ...level, offered_mt: '0' },
      { ...level, needed_mt: '1e6' }, { ...level, needed_mt: '9'.repeat(1000) }]) {
      const { unmount } = render(<InsightObservation card={{ ...card, offer }} createdAt={when} />);
      expect(screen.getByText(card.observation)).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
    }
    render(<InsightObservation card={{ ...card, observation: card.observation.repeat(2) }} createdAt={when} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

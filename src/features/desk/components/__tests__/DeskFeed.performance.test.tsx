import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent, offerTable } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import { ArtifactRenderer } from '../artifacts/ArtifactRenderer';
import { DeskFeed } from '../DeskFeed';
import { DeskSession } from '../DeskSession';

// Count renders of real cards instead of imposing a machine-dependent time limit.
vi.mock('../artifacts/ArtifactRenderer', { spy: true });

beforeAll(() => loadNamespace('desk'));

it('does not render historical cards again on every keystroke', async () => {
  const thread = { id: 'thread-1', status: 'open' };
  const events = [deskEvent({ artifacts: [offerTable()] })];
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce({ thread, events });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const input = await screen.findByRole('textbox');
  expect(ArtifactRenderer).toHaveBeenCalled();
  vi.mocked(ArtifactRenderer).mockClear();

  fireEvent.change(input, { target: { value: 'B30' } });
  expect(input).toHaveProperty('value', 'B30');
  expect(ArtifactRenderer).not.toHaveBeenCalled();
});

it('updates a revised card under its original ID without rebuilding unrelated cards', () => {
  const original = deskEvent({ artifacts: [offerTable()] });
  const other = deskEvent({ id: 'other', seq: 2, artifacts: [{ ...offerTable(), artifact_id: 'other-table' }] });
  const { rerender } = render(<DeskFeed events={[original, other]} sending={false} />);
  vi.mocked(ArtifactRenderer).mockClear();

  const revised = offerTable();
  revised.rows[0].price_usd_per_mt = '725.15';
  rerender(<DeskFeed events={[{ ...original, artifacts: [revised] }, other]} sending={false} />);
  expect(screen.getByText('$725.15')).toBeTruthy();
  expect(ArtifactRenderer).toHaveBeenCalledTimes(1);
});

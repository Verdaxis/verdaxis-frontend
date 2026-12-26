import { describe, expect, it } from 'vitest';
import { AUTH_IDENTITY_CHANGED_EVENT } from '../../../services/authToken';
import type { LadderProposalRow } from '../api/deskTypes';
import { createLadderStatusStore, deskLadderStatus, type LadderStatusStore } from '../ladderStatus';
import { setDeskLiveOwner } from '../liveOwner';
import { ladderProposal, proposalRow } from './fixtures';

const ladderRows = () => ladderProposal().rows;
const confirmedRows = () => ladderRows().map((row) => ({ ...row, status: 'confirmed' as const }));
const storedRow = (id: string, status: 'pending' | 'confirmed' = 'pending') => ({
  ...proposalRow(id),
  ladder_group_id: 'ladder-1',
  status,
});
const allPendingRows = () => [storedRow('ladder-row-1'), storedRow('ladder-row-2'), storedRow('ladder-row-3')];

/** Records a finished confirm-all, as a card does. */
function recordConfirm(
  store: LadderStatusStore,
  status: { rows: LadderProposalRow[]; statusUnknown: boolean },
) {
  const claim = store.beginConfirm('ladder-1', ladderRows());
  if (!claim) throw new Error('The ladder is already being confirmed.');
  claim.finish(status);
}

describe('ladder status store', () => {
  it('resolves an unknown status from fetched proposals that include every row', () => {
    const store = createLadderStatusStore();
    recordConfirm(store, { rows: ladderRows(), statusUnknown: true });

    store.applyProposals([
      storedRow('ladder-row-1', 'confirmed'),
      storedRow('ladder-row-2'),
      storedRow('ladder-row-3', 'confirmed'),
    ], store.beginRead());

    const status = store.get('ladder-1');
    expect(status?.statusUnknown).toBe(false);
    expect(status?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'confirmed']);
  });

  it('keeps the status unknown when fetched proposals miss a row, but shows the rows they include', () => {
    const store = createLadderStatusStore();
    recordConfirm(store, { rows: ladderRows(), statusUnknown: true });

    store.applyProposals([storedRow('ladder-row-1', 'confirmed'), storedRow('ladder-row-2')], store.beginRead());

    expect(store.get('ladder-1')?.statusUnknown).toBe(true);
    expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
  });

  it('leaves a ladder as it is when fetched proposals include none of its rows', () => {
    const store = createLadderStatusStore();
    recordConfirm(store, { rows: ladderRows(), statusUnknown: true });
    const unknown = store.get('ladder-1');

    store.applyProposals([storedRow('other-row')], store.beginRead());

    expect(store.get('ladder-1')).toBe(unknown);
  });

  it('does not add a ladder that no card has recorded', () => {
    const store = createLadderStatusStore();

    store.applyProposals([storedRow('ladder-row-1')], store.beginRead());

    expect(store.get('ladder-1')).toBeUndefined();
  });

  it('lets only one confirm-all of a ladder run at a time', () => {
    const store = createLadderStatusStore();

    const claim = store.beginConfirm('ladder-1', ladderRows());
    expect(claim).not.toBeNull();
    expect(store.get('ladder-1')?.inFlight).toBe(true);
    expect(store.beginConfirm('ladder-1', ladderRows())).toBeNull();

    claim?.finish({ rows: confirmedRows(), statusUnknown: false });
    expect(store.get('ladder-1')?.inFlight).toBe(false);
    expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect(store.beginConfirm('ladder-1', confirmedRows())).not.toBeNull();
  });

  it('releases a claim without a change when the confirmation was not sent', () => {
    const store = createLadderStatusStore();
    const claim = store.beginConfirm('ladder-1', ladderRows());

    claim?.release();

    expect(store.get('ladder-1')).toMatchObject({ inFlight: false, statusUnknown: false });
    expect(store.get('ladder-1')?.rows).toEqual(ladderRows());
    expect(store.beginConfirm('ladder-1', ladderRows())).not.toBeNull();
  });

  it('keeps a withdrawal received during confirmation even if the request times out', () => {
    const store = createLadderStatusStore();
    const claim = store.beginConfirm('ladder-1', ladderRows());
    const withdrawn = ladderRows().map((row) => ({ ...row, status: 'rejected' as const }));
    store.track('ladder-1', withdrawn);
    claim?.finish({ rows: ladderRows(), statusUnknown: true });
    store.applyProposals(allPendingRows(), store.beginRead());
    expect(store.get('ladder-1')).toEqual({ rows: withdrawn, inFlight: false, statusUnknown: false });
  });

  it('keeps a settlement streamed after a partial confirmation snapshot but before its response', () => {
    const store = createLadderStatusStore();
    const rows = ladderRows();
    const claim = store.beginConfirm('ladder-1', rows);
    store.applyProposals([{ ...storedRow('ladder-row-2', 'confirmed'), order_id: 'other-device' }], store.beginRead());
    expect(store.get('ladder-1')?.rows[1].status).toBe('pending');

    claim?.finish({ rows: [confirmedRows()[0], { ...rows[1], error_message: 'Failed' }, rows[2]], statusUnknown: false });
    store.track('ladder-1', rows);
    expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'confirmed', 'pending']);
    expect(store.get('ladder-1')?.rows[1]).toMatchObject({ order_id: 'other-device', error_message: null });
  });

  it.each(['before', 'after'])('keeps settled rows read %s a timeout without unlocking the other rows', (when) => {
    const store = createLadderStatusStore();
    const claim = store.beginConfirm('ladder-1', ladderRows());
    const read = store.beginRead();
    const settle = () => store.applyProposals([storedRow('ladder-row-1', 'confirmed'), ...allPendingRows().slice(1)], read);
    if (when === 'before') settle();
    claim?.finish({ rows: ladderRows(), statusUnknown: true });
    if (when === 'after') settle();
    expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
    expect(store.get('ladder-1')?.statusUnknown).toBe(true);
  });

  it('ignores the result of a read that was in flight when the account changed', () => {
    const store = createLadderStatusStore();
    const read = store.beginRead();
    store.clear();
    store.applyProposals([storedRow('ladder-row-1', 'confirmed')], read);
    store.track('ladder-1', ladderRows());
    expect(store.get('ladder-1')?.rows).toEqual(ladderRows());
  });

  describe('a confirm-all that was not sent', () => {
    it('keeps a row update that arrived while the passkey prompt was open', () => {
      const store = createLadderStatusStore();
      store.track('ladder-1', ladderRows());
      const claim = store.beginConfirm('ladder-1', ladderRows());

      // The stream reports row 2 confirmed on another device during the prompt.
      store.applyProposals([storedRow('ladder-row-2', 'confirmed')], store.beginRead());
      expect(store.get('ladder-1')?.rows[1].status).toBe('pending');
      claim?.release();

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'confirmed', 'pending']);
      expect(store.get('ladder-1')?.inFlight).toBe(false);
    });

    it('applies a read that started during the prompt and arrives after it closed', () => {
      const store = createLadderStatusStore();
      store.track('ladder-1', ladderRows());
      const claim = store.beginConfirm('ladder-1', ladderRows());
      const read = store.beginRead();
      claim?.release();

      store.applyProposals([storedRow('ladder-row-3', 'confirmed')], read);

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'pending', 'confirmed']);
    });

    it('does not bring back a read that started before an earlier confirm-all ended', () => {
      const store = createLadderStatusStore();
      const staleRead = store.beginRead();
      const rows = ladderRows();
      recordConfirm(store, { rows: [{ ...rows[0], status: 'confirmed' }, rows[1], rows[2]], statusUnknown: false });
      const claim = store.beginConfirm('ladder-1', ladderRows());

      store.applyProposals(allPendingRows(), staleRead);
      claim?.release();

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
    });
  });

  it('ignores a claim that ends after the store was cleared', () => {
    const store = createLadderStatusStore();
    const claim = store.beginConfirm('ladder-1', ladderRows());

    store.clear();
    claim?.finish({ rows: confirmedRows(), statusUnknown: false });

    expect(store.get('ladder-1')).toBeUndefined();
  });

  it('does not let fetched proposals change a ladder while its confirm-all runs', () => {
    const store = createLadderStatusStore();
    store.beginConfirm('ladder-1', ladderRows());

    store.applyProposals(
      [storedRow('ladder-row-1', 'confirmed'), storedRow('ladder-row-2'), storedRow('ladder-row-3')],
      store.beginRead(),
    );

    expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'pending', 'pending']);
    expect(store.get('ladder-1')?.inFlight).toBe(true);
  });

  it('does not put confirmed rows back to pending from a list that started before the confirm-all', () => {
    const store = createLadderStatusStore();
    // The list request starts; then a confirm-all places every row.
    const read = store.beginRead();
    recordConfirm(store, { rows: confirmedRows(), statusUnknown: false });

    // The older list arrives last, with the rows still pending.
    store.applyProposals(allPendingRows(), read);

    expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
  });

  it('does not clear a needed refresh from a list that started before the status became unknown', () => {
    const store = createLadderStatusStore();
    recordConfirm(store, { rows: ladderRows(), statusUnknown: false });
    const read = store.beginRead();
    // A second confirm-all fails after it was sent, and its status cannot be read.
    recordConfirm(store, { rows: ladderRows(), statusUnknown: true });

    store.applyProposals(allPendingRows(), read);
    expect(store.get('ladder-1')?.statusUnknown).toBe(true);

    // A list that starts after the failure settles the status.
    store.applyProposals(allPendingRows(), store.beginRead());
    expect(store.get('ladder-1')?.statusUnknown).toBe(false);
  });

  it('does not let an older list overwrite a newer one', () => {
    const store = createLadderStatusStore();
    recordConfirm(store, { rows: ladderRows(), statusUnknown: true });
    const olderRead = store.beginRead();
    const newerRead = store.beginRead();

    store.applyProposals(
      [storedRow('ladder-row-1', 'confirmed'), storedRow('ladder-row-2'), storedRow('ladder-row-3')],
      newerRead,
    );
    store.applyProposals(allPendingRows(), olderRead);

    expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
  });

  describe('two lists that start without a local change between them', () => {
    const partlyConfirmedRows = () => [
      storedRow('ladder-row-1', 'confirmed'),
      storedRow('ladder-row-2'),
      storedRow('ladder-row-3'),
    ];

    it('applies the newer list when it arrives after the older one', () => {
      const store = createLadderStatusStore();
      recordConfirm(store, { rows: ladderRows(), statusUnknown: true });
      const olderRead = store.beginRead();
      const newerRead = store.beginRead();

      store.applyProposals(allPendingRows(), olderRead);
      store.applyProposals(partlyConfirmedRows(), newerRead);

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
      expect(store.get('ladder-1')?.statusUnknown).toBe(false);
    });

    it('ignores the older list when it arrives after the newer one', () => {
      const store = createLadderStatusStore();
      recordConfirm(store, { rows: ladderRows(), statusUnknown: true });
      const olderRead = store.beginRead();
      const newerRead = store.beginRead();

      store.applyProposals(partlyConfirmedRows(), newerRead);
      store.applyProposals(allPendingRows(), olderRead);

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
      expect(store.get('ladder-1')?.statusUnknown).toBe(false);
    });

    it('takes from an older complete list only the rows that a newer partial list missed', () => {
      const store = createLadderStatusStore();
      recordConfirm(store, { rows: ladderRows(), statusUnknown: true });
      const olderRead = store.beginRead();
      const newerRead = store.beginRead();

      // The newer list arrives first. It shows row 1 confirmed but misses row 3.
      store.applyProposals([storedRow('ladder-row-1', 'confirmed'), storedRow('ladder-row-2')], newerRead);
      expect(store.get('ladder-1')?.statusUnknown).toBe(true);
      // The older list arrives last. Both lists started after the failure, so
      // the older one still tells the status of row 3; its row 1 is older.
      store.applyProposals(allPendingRows(), olderRead);

      expect(store.get('ladder-1')?.statusUnknown).toBe(false);
      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
    });

    it('does not let a newer update of one row hide an older read of another row', () => {
      const store = createLadderStatusStore();
      store.track('ladder-1', ladderRows());
      // A gap recovery starts; while it is on its way, the stream reports row 2.
      const recovery = store.beginRead();
      store.applyProposals([storedRow('ladder-row-2', 'confirmed')], store.beginRead());

      store.applyProposals([
        storedRow('ladder-row-1', 'confirmed'),
        storedRow('ladder-row-2'),
        storedRow('ladder-row-3'),
      ], recovery);

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'confirmed', 'pending']);
    });
  });

  describe('a ladder that no confirm-all touched', () => {
    it('keeps withdrawals across a stale read and a remount without undoing earlier confirmations', () => {
      const store = createLadderStatusStore();
      store.track('ladder-1', ladderRows());
      store.applyProposals([storedRow('ladder-row-1', 'confirmed')], store.beginRead());
      const stale = store.beginRead();
      store.track('ladder-1', ladderRows().map((row) => ({ ...row, status: 'rejected' })));
      store.applyProposals(allPendingRows().slice(1), stale);
      store.track('ladder-1', ladderRows());
      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'rejected', 'rejected']);
    });

    it('records a status change of a shown ladder that was never confirmed here', () => {
      const store = createLadderStatusStore();
      store.track('ladder-1', ladderRows());
      expect(store.get('ladder-1')).toEqual({ rows: ladderRows(), statusUnknown: false, inFlight: false });

      store.applyProposals([storedRow('ladder-row-2', 'confirmed')], store.beginRead());

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'confirmed', 'pending']);
      expect(store.get('ladder-1')?.statusUnknown).toBe(false);
      expect(store.get('ladder-1')?.inFlight).toBe(false);
    });

    it('applies a status change that arrived before the ladder was shown', () => {
      const store = createLadderStatusStore();
      store.applyProposals([storedRow('ladder-row-3', 'confirmed')], store.beginRead());
      expect(store.get('ladder-1')).toBeUndefined();

      store.track('ladder-1', ladderRows());

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'pending', 'confirmed']);
    });

    it('does not let an older read undo a newer status of a ladder tracked later', () => {
      const store = createLadderStatusStore();
      const olderRead = store.beginRead();
      store.applyProposals([storedRow('ladder-row-1', 'confirmed')], store.beginRead());
      store.applyProposals([storedRow('ladder-row-1')], olderRead);

      store.track('ladder-1', ladderRows());
      expect(store.get('ladder-1')?.rows[0].status).toBe('confirmed');

      store.applyProposals(allPendingRows(), olderRead);
      expect(store.get('ladder-1')?.rows[0].status).toBe('confirmed');
    });

    it('keeps a final row of the artifact when an earlier read saw it pending', () => {
      const store = createLadderStatusStore();
      store.applyProposals(allPendingRows(), store.beginRead());

      store.track('ladder-1', confirmedRows());

      expect(store.get('ladder-1')?.rows).toEqual(confirmedRows());
    });

    it('keeps a final row of the artifact when a read that started before the card arrives after it', () => {
      const store = createLadderStatusStore();
      const earlierRead = store.beginRead();
      const rows = ladderRows().map((row, index) => (index === 0 ? { ...row, status: 'confirmed' as const } : row));

      store.track('ladder-1', rows);
      store.applyProposals(allPendingRows(), earlierRead);

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
    });

    it('still applies a read that started after the card showed the ladder', () => {
      const store = createLadderStatusStore();
      const rows = ladderRows().map((row, index) => (index === 0 ? { ...row, status: 'confirmed' as const } : row));
      store.track('ladder-1', rows);

      store.applyProposals(
        [storedRow('ladder-row-1', 'confirmed'), storedRow('ladder-row-2', 'confirmed'), storedRow('ladder-row-3')],
        store.beginRead(),
      );

      expect(store.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'confirmed', 'pending']);
    });

    it('keeps what it knows when a card shows the ladder again', () => {
      const store = createLadderStatusStore();
      recordConfirm(store, { rows: confirmedRows(), statusUnknown: false });

      store.track('ladder-1', ladderRows());

      expect(store.get('ladder-1')?.rows).toEqual(confirmedRows());
    });

    it('notifies the cards that show a tracked ladder', () => {
      const store = createLadderStatusStore();
      store.track('ladder-1', ladderRows());
      let notified = 0;
      store.subscribe(() => {
        notified += 1;
      });

      store.applyProposals([storedRow('ladder-row-1', 'confirmed')], store.beginRead());

      expect(notified).toBe(1);
    });
  });

  it('forgets ladders across organizations and ignores late reads and confirmations', () => {
    setDeskLiveOwner('user-first');
    recordConfirm(deskLadderStatus, { rows: ladderRows(), statusUnknown: true });
    const claim = deskLadderStatus.beginConfirm('ladder-2', ladderRows());
    const read = deskLadderStatus.beginRead();
    setDeskLiveOwner('user-first');
    expect(deskLadderStatus.get('ladder-1')?.statusUnknown).toBe(true);
    setDeskLiveOwner('user-second');
    claim?.finish({ rows: confirmedRows(), statusUnknown: false });
    deskLadderStatus.applyProposals([storedRow('ladder-row-1', 'confirmed')], read);
    expect(deskLadderStatus.ladderIds()).toEqual([]);
    deskLadderStatus.track('ladder-1', ladderRows());
    expect(deskLadderStatus.get('ladder-1')?.rows[0].status).toBe('pending');
    deskLadderStatus.clear();
  });

  it.each(['verdaxis:auth-logout', AUTH_IDENTITY_CHANGED_EVENT])('forgets every ladder on %s', (event) => {
    recordConfirm(deskLadderStatus, { rows: ladderRows(), statusUnknown: true });
    const claim = deskLadderStatus.beginConfirm('ladder-2', ladderRows());

    window.dispatchEvent(new CustomEvent(event));

    expect(deskLadderStatus.get('ladder-1')).toBeUndefined();
    expect(deskLadderStatus.get('ladder-2')).toBeUndefined();
    claim?.finish({ rows: ladderRows(), statusUnknown: false });
    expect(deskLadderStatus.get('ladder-2')).toBeUndefined();
  });

  it('forgets the status changes of ladders it has not shown on sign-out', () => {
    deskLadderStatus.applyProposals([storedRow('ladder-row-1', 'confirmed')], deskLadderStatus.beginRead());

    window.dispatchEvent(new CustomEvent('verdaxis:auth-logout'));
    deskLadderStatus.track('ladder-1', ladderRows());

    expect(deskLadderStatus.get('ladder-1')?.rows[0].status).toBe('pending');
    deskLadderStatus.clear();
  });
});

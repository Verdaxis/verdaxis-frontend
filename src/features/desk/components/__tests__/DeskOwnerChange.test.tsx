import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent, mandate, mandateProposal, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import { createPasskey, getPasskeyAssertion } from '../../api/webauthn';
import { rememberLadder } from '../../hooks/pendingTurn';
import { AccountDraftScope } from '../DeskDraftScope';
import { DeskSession } from '../DeskSession';
import { DeskTabContent } from '../DeskTabContent';
import { PasskeySection } from '../PasskeySection';

// A profile refresh can change the workspace without starting a new sign-in.
const original = { id: 'same-user', organization_id: 'first', role: 'BUYER' as 'BUYER' | 'SUPPLIER' };
let user = original;
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user }) }));
vi.mock('../../../../context/MarketSupportContext', () => ({ useMarketSupport: () => ({ context: null }) }));
vi.mock('../../../../services/api', () => ({
  api: { catalog: { products: async () => { throw new Error('Offline'); }, deliveryPoints: async () => [] } },
}));
vi.mock('../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/webauthn')>()),
  getPasskeyAssertion: vi.fn(),
  createPasskey: vi.fn(),
  isPasskeySupported: () => true,
}));

const first = { id: '11111111-1111-4111-8111-111111111111', status: 'open' };
const second = { id: '22222222-2222-4222-8222-222222222222', status: 'open' };
const entry = history.state;
const signed = { challenge_id: 'fake', credential_id: '', client_data_json: '', authenticator_data: '', signature: '', user_handle: null };

function holdPrompt() {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  return { gate, finish };
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  user = original;
  vi.mocked(getPasskeyAssertion).mockReset();
  vi.mocked(createPasskey).mockReset();
  history.replaceState(entry, '');
});

it.each(['workspace', 'sign-out', 'identity'])('clears pending ladder references on %s change', reason => {
  user = { ...original, id: first.id, organization_id: second.id };
  const owner = JSON.stringify([first.id, second.id, user.role, null]);
  const { rerender } = render(<AccountDraftScope />);
  rememberLadder(owner, first.id, second.id, first.id);
  expect(JSON.parse(sessionStorage.getItem('verdaxisPendingApprovals')!)).toEqual({
    owner, followThread: first.id, refs: [{ threadId: first.id, eventId: second.id, groupId: first.id, created: expect.any(Number) }],
  });
  if (reason === 'workspace') {
    user = { ...user, organization_id: first.id };
    rerender(<AccountDraftScope />);
  } else {
    const event = reason === 'sign-out' ? 'verdaxis:auth-logout' : 'verdaxis:auth-identity-changed';
    act(() => { window.dispatchEvent(new Event(event)); });
  }
  expect(sessionStorage.getItem('verdaxisPendingApprovals')).toBeNull();
  expect(history.state?.verdaxisPendingLadder).toBeUndefined();
});

it.each(['turn', 'creation'])('isolates a pending %s when the profile changes within one sign-in', async stage => {
  let finish!: (response: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  const transport = vi.fn().mockResolvedValueOnce({ threads: stage === 'turn' ? [first] : [] });
  if (stage === 'turn') transport.mockResolvedValueOnce({ thread: first, events: [] });
  transport.mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ threads: [second] })
    .mockResolvedValueOnce({ thread: second, events: [
      deskEvent({ id: 'new', thread_id: second.id, content: { text: 'Current conversation' } }),
    ] });
  const api = createDeskApi(transport);
  const session = () => (
    <AccountDraftScope>
      <DeskSession api={api} capabilities={capabilities({ role: user.role })} />
    </AccountDraftScope>
  );
  const { rerender } = render(session());
  const text = 'Private question from the previous workspace';
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  const writes = () => transport.mock.calls.filter(([, init]) => init?.method === 'POST');
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0][0]).toBe(stage === 'turn' ? `/desk/threads/${first.id}/turns` : '/desk/threads');

  user = stage === 'turn' ? { ...original, organization_id: 'second' } : { ...original, role: 'SUPPLIER' };
  rerender(session());
  await screen.findByText('Current conversation');
  const pendingVisible = Boolean(screen.queryByText(text));
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'New draft' } });
  await act(async () => {
    finish(stage === 'creation' ? first : {
      user_event: deskEvent({ id: 'q', kind: 'user_text', thread_id: first.id, content: { text },
        client_turn_id: JSON.parse(writes()[0][1].body).client_turn_id }),
      assistant_event: deskEvent({ id: 'a', thread_id: first.id, seq: 2,
        content: { reply_to: 'q', reply: 'Private answer' } }),
      artifacts: [], proposals: [],
    });
  });

  expect(writes()).toHaveLength(1);
  expect(screen.queryByText('Private answer')).toBeNull();
  expect(screen.queryByText(text)).toBeNull();
  expect(pendingVisible).toBe(false);
  expect(screen.getByText('Current conversation')).toBeTruthy();
  expect(screen.getByLabelText('Message')).toHaveProperty('value', 'New draft');
});

const reviewedAt = '2026-12-11T12:00:00.000123Z';
it.each([
  { stage: 'assertion', artifact: orderProposal(), review: 'Review and confirm', confirm: 'Place live order' },
  { stage: 'challenge', artifact: mandateProposal({ mandate_id: 'stored', updated_at: reviewedAt }),
    review: 'Activate mandate', confirm: 'Activate mandate' },
])('stops approval if the organization changes while waiting for the $stage', async ({ stage, artifact, review, confirm }) => {
  const { gate, finish } = holdPrompt();
  const assertion = vi.mocked(getPasskeyAssertion).mockImplementationOnce(async () => {
    if (stage === 'assertion') await gate;
    return signed;
  });
  const event = deskEvent({ thread_id: first.id, artifacts: [artifact] });
  const transport = vi.fn()
    .mockResolvedValueOnce({ threads: [first] })
    .mockResolvedValueOnce({ thread: first, events: [event] });
  if (artifact.artifact_type === 'order_proposal') {
    transport.mockResolvedValueOnce({ proposal: {
      ...proposalRow(artifact.proposal_id), event_id: event.id, thread_id: first.id, executable_market: true,
      total_value_usd: artifact.total_value_usd,
    } });
  }
  transport
    .mockImplementationOnce(async () => {
      if (stage === 'challenge') await gate;
      return { challenge_id: 'fake', options: {} };
    })
    .mockResolvedValueOnce({ threads: [second] })
    .mockResolvedValueOnce({ thread: second, events: [deskEvent({ thread_id: second.id, content: { text: 'Current conversation' } })] });
  const api = createDeskApi(transport);
  const session = () => (
    <AccountDraftScope>
      <DeskSession api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />
    </AccountDraftScope>
  );
  const { rerender } = render(session());
  fireEvent.click(await screen.findByRole('button', { name: review }));
  if (stage === 'assertion') {
    expect(transport.mock.calls[2]).toEqual(['/desk/proposals/proposal-1', { cache: 'no-store', signal: expect.any(AbortSignal) }]);
  }
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: confirm }));
  const start = stage === 'assertion' ? 3 : 2;
  await waitFor(() => expect(transport.mock.calls[start]?.[0]).toBe('/desk/webauthn/step-up/start'));
  if (stage === 'challenge') {
    expect(JSON.parse(transport.mock.calls[start][1].body).target_id).toBe(`resume-mandate:stored:${reviewedAt}`);
  }
  if (stage === 'assertion') await waitFor(() => expect(assertion).toHaveBeenCalledOnce());
  user = { ...original, organization_id: 'second' };
  rerender(session());
  await screen.findByText('Current conversation');
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => { finish(); });
  expect(transport.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET').map(([path]) => path))
    .toEqual(['/desk/webauthn/step-up/start']);
  if (stage === 'challenge') expect(assertion).not.toHaveBeenCalled();
});

function mandateTabs() {
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/desk/mandates' && init?.method === 'POST') throw new TypeError('Lost response');
    if (path === '/desk/proposals') return { proposals: [] };
    if (path === '/desk/mandates') return { mandates: [] };
    if (path === '/desk/threads') return { threads: [] };
    if (path === '/desk/webauthn/step-up/start') return { challenge_id: 'fake', options: {} };
    throw new Error('Unexpected request');
  });
  const api = createDeskApi(transport);
  const panel = (tab: 'orders' | 'desk') => (
    <AccountDraftScope>
      <DeskTabContent tab={tab} api={api} onCapabilitiesChanged={vi.fn()}
        capabilities={capabilities({ role: user.role, proactive_enabled: true, has_passkey: true })} />
    </AccountDraftScope>
  );
  const { rerender } = render(panel('orders'));
  return {
    visit: (tab: 'orders' | 'desk') => act(async () => rerender(panel(tab))),
    posts: () => transport.mock.calls.filter(([, init]) => init?.method === 'POST').map(([path]) => path),
  };
}

it.each([
  ['BUYER', 'buyer mandate', 'Highest price (USD/MT)', '743.'],
  ['SUPPLIER', 'supplier quote rule', 'Spread over index (USD/MT)', '-'],
] as const)('continues incomplete %s mandate fields across Desk tabs until Cancel', async (role, kind, label, price) => {
  user = { ...original, role };
  const { visit, posts } = mandateTabs();
  const start = () => screen.getByRole('button', { name: 'New ' + kind });
  fireEvent.click(start());
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Top-up' } });
  fireEvent.change(screen.getByLabelText(label), { target: { value: price } });
  await visit('desk');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Unsent question' } });
  await visit('orders');
  expect(screen.queryByRole('form')).toBeNull();
  const resume = screen.getByRole('button', { name: /^(Continue|New) (buyer mandate|supplier quote rule)$/ });
  fireEvent.click(resume);
  expect(screen.getByLabelText('Name')).toHaveProperty('value', '  Top-up');
  expect(document.activeElement).toBe(screen.getByLabelText('Name'));
  expect(screen.getByLabelText(label)).toHaveProperty('value', price);
  expect(resume.textContent).toBe('Continue ' + kind);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await visit('desk');
  expect(screen.getByLabelText('Message')).toHaveProperty('value', 'Unsent question');
  await visit('orders');
  fireEvent.click(start());
  expect(screen.getByLabelText('Name')).toHaveProperty('value', '');
  expect(posts()).toEqual([]);
});

it.each(['workspace', 'sign-out'])('forgets the mandate form after %s even on returning to the same user', async reason => {
  const { visit, posts } = mandateTabs();
  const start = () => screen.getByRole('button', { name: 'New buyer mandate' });
  fireEvent.click(start());
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Private draft' } });
  if (reason === 'workspace') {
    user = { ...original, organization_id: 'second' };
    await visit('orders');
    expect(start()).toBeTruthy();
    user = original;
  } else {
    act(() => { window.dispatchEvent(new Event('verdaxis:auth-logout')); });
  }
  await visit('orders');
  fireEvent.click(start());
  expect(screen.getByLabelText('Name')).toHaveProperty('value', '');
  expect(posts()).toEqual([]);
});

it.each(['held passkey', 'lost response'])('restores only unsent fields and prevents replay after a %s', async scenario => {
  const { gate, finish } = holdPrompt();
  const assertion = vi.mocked(getPasskeyAssertion).mockReturnValueOnce(gate.then(() => signed));
  const { visit, posts } = mandateTabs();
  fireEvent.click(screen.getByRole('button', { name: 'New buyer mandate' }));
  for (const [label, value] of [
    ['Name', 'Top-up'], ['Product', 'B30'], ['Delivery point', 'Singapore'],
    ['Largest order (MT)', '300'], ['Daily limit (MT)', '900'], ['Highest price (USD/MT)', '760.005'],
  ]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const review = () => fireEvent.click(screen.getByRole('button', { name: 'Review and activate' }));
  review();
  expect(screen.getByRole('dialog')).toBeTruthy();
  await visit('desk');
  await visit('orders');
  fireEvent.click(screen.getByRole('button', { name: 'Continue buyer mandate' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(posts()).toEqual([]);
  review();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Activate mandate' }));
  await waitFor(() => expect(assertion).toHaveBeenCalledOnce());
  const expected = ['/desk/webauthn/step-up/start'];
  if (scenario === 'lost response') {
    await act(async () => { finish(); });
    const dialog = within(screen.getByRole('dialog'));
    await dialog.findByRole('alert');
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    // Even a later edit may normalize to exactly the same terms.
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Top-up ' } });
    expected.push('/desk/mandates');
  }
  await visit('desk');
  await visit('orders');
  fireEvent.click(screen.getByRole('button', { name: 'New buyer mandate' }));
  await act(async () => { finish(); });
  expect(screen.getByLabelText('Name')).toHaveProperty('value', '');
  expect(posts()).toEqual(expected);
});

it.each(['order', 'mandate'])('isolates a signed %s in the Orders tab after an organization change', async item => {
  const { gate, finish } = holdPrompt();
  const assertion = vi.mocked(getPasskeyAssertion).mockReturnValueOnce(gate.then(() => signed));
  const proposal = { ...proposalRow('pending'), accepts_orders: true, executable_market: true };
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/proposals') return { proposals: user === original ? [proposal] : [] };
    if (path === '/desk/mandates') return { mandates: user === original ? [mandate()] : [] };
    if (path === '/desk/webauthn/step-up/start') return { challenge_id: 'fake', options: {} };
    throw new Error('Unexpected write');
  });
  const api = createDeskApi(transport);
  const panel = () => (
    <AccountDraftScope>
      <DeskTabContent tab="orders" api={api} onCapabilitiesChanged={vi.fn()}
        capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />
    </AccountDraftScope>
  );
  const { rerender } = render(panel());
  const review = item === 'order' ? 'Review and confirm' : 'Revoke';
  const confirm = item === 'order' ? 'Place live order' : 'Revoke';
  fireEvent.click(await screen.findByRole('button', { name: review }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: confirm }));
  await waitFor(() => expect(assertion).toHaveBeenCalledOnce());
  user = { ...original, organization_id: 'second' };
  rerender(panel());
  await act(async () => { finish(); });
  expect(transport.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET').map(([path]) => path))
    .toEqual(['/desk/webauthn/step-up/start']);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByTestId('artifact-order-proposal')).toBeNull();
  expect(screen.queryByTestId('desk-mandate')).toBeNull();
});

it('drops a passkey created by the browser after the role changed', async () => {
  const { gate, finish } = holdPrompt();
  const creation = vi.mocked(createPasskey).mockReturnValueOnce(gate.then(() => ({
    credential_id: 'fake', client_data_json: '', attestation_object: '', transports: [],
  })));
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/webauthn/credentials') return { credentials: [] };
    if (path === '/desk/webauthn/register/start') return { challenge_id: 'fake', options: {} };
    throw new Error('Unexpected registration');
  });
  const api = createDeskApi(transport);
  const changed = vi.fn();
  const panel = () => (
    <AccountDraftScope>
      <PasskeySection api={api} capabilities={capabilities({ role: user.role })} onCapabilitiesChanged={changed} />
    </AccountDraftScope>
  );
  const { rerender } = render(panel());
  fireEvent.click(await screen.findByRole('button', { name: 'Add a passkey' }));
  await waitFor(() => expect(creation).toHaveBeenCalledOnce());
  user = { ...original, role: 'SUPPLIER' };
  rerender(panel());
  await act(async () => { finish(); });
  expect(transport.mock.calls.map(([path]) => path)).not.toContain('/desk/webauthn/register/finish');
  expect(changed).not.toHaveBeenCalled();
});

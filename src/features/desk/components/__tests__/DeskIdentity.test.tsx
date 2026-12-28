import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent, orderProposal } from '../../__tests__/fixtures';
import { deskApi } from '../../api/deskApi';
import { DesktopSideDesk } from '../DesktopSideDesk';
import { MobileDeskShell } from '../MobileDeskShell';

vi.mock('../ProfileSettingsPanel', () => ({ ProfileSettingsPanel: () => null }));

afterEach(() => { vi.restoreAllMocks(); });

it.each(['en', 'zh'].flatMap(language => [true, false].map(mobile => ({ language, mobile }))))(
  'names the assistant once and labels speakers in $language (mobile=$mobile)', async ({ language, mobile }) => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
    const actor = i18n.t('desk:shell.agent');
    const product = i18n.t('desk:shell.title');
    const name = `${actor} ${i18n.t('desk:shell.kind')}`;
    const question = deskEvent({ kind: 'user_text', content: { text: 'Compare offers' } });
    vi.spyOn(deskApi, 'capabilities').mockResolvedValue(capabilities());
    vi.spyOn(deskApi.threads, 'list').mockResolvedValue([{
      id: question.thread_id, status: 'open', title: '', created_at: question.created_at, updated_at: question.created_at,
    }]);
    vi.spyOn(deskApi.threads, 'events').mockResolvedValue([
      question,
      deskEvent({ id: 'reply', seq: 2, content: { text: 'One offer', reply_to: question.id } }),
      deskEvent({ id: 'card', seq: 3, content: {}, artifacts: [orderProposal()] }),
      deskEvent({ id: 'alert', seq: 4, kind: 'proactive_card', mode: 'proactive', content: { text: 'Market alert' } }),
    ]);
    vi.spyOn(deskApi.proposals, 'list').mockResolvedValue([]);
    render(mobile ? (
      <MemoryRouter initialEntries={['/m/desk']}>
        <Routes><Route path="/m/*" element={<MobileDeskShell />} /></Routes>
      </MemoryRouter>
    ) : <DesktopSideDesk onNavigate={vi.fn()} onOpenMarket={vi.fn()} capabilities={capabilities()} onClose={vi.fn()} onCapabilitiesChanged={vi.fn()} />);

    const log = within(await screen.findByRole('log'));
    const heading = { name, level: mobile ? 1 : 2 };
    expect(screen.getByRole('heading', heading).textContent).toBe(name);
    if (!mobile) expect(screen.getByRole('complementary', { name })).toBeTruthy();
    const you = log.getByRole('group', { name: i18n.t('desk:feed.you') });
    expect(you.contains(log.getByText('Compare offers'))).toBe(true);
    const replies = log.getAllByRole('group', { name: actor });
    expect(replies).toHaveLength(2);
    expect(replies[0].contains(log.getByText('One offer'))).toBe(true);
    expect(within(replies[1]).getByRole('button', { name: i18n.t('desk:actions.discard') })).toBeTruthy();
    const alert = log.getByText('Market alert');
    expect([...replies, you].some(group => group.contains(alert))).toBe(false);
    for (const label of [actor, product, name, i18n.t('desk:feed.you')]) expect(log.queryByText(label)).toBeNull();

    for (const tab of ['orders', 'profile', 'desk'] as const) {
      if (mobile) fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:shell.tabsLabel') }));
      fireEvent.click(screen.getByRole(mobile ? 'link' : 'tab', { name: i18n.t(`desk:tabs.${tab}`) }));
      expect(screen.getByRole('heading', { ...heading, name: tab === 'desk' ? name : i18n.t(`desk:tabs.${tab}`) })).toBeTruthy();
      expect(screen.queryByRole('heading', { ...heading, name: tab === 'desk' ? product : name })).toBeNull();
      if (tab === 'desk') await screen.findByRole('log');
    }
  },
);

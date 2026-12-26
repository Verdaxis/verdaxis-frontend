import React, { useContext, useEffect, useState } from 'react';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { ReceiptRule } from './artifacts/ExecutionReceiptCard';
import { MandatesPanel } from './MandatesPanel';
import { DeskReloadOwner, type LadderReturn } from '../hooks/pendingTurn';
import type { DeskVisit } from '../hooks/useDeskNotification';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import type { VelaScreen } from '../hooks/useVelaScreen';
import { DeskSession } from './DeskSession';
import { OrdersMandatesPanel } from './OrdersMandatesPanel';
import { ProfileSettingsPanel } from './ProfileSettingsPanel';
import { SupplyProfilesPanel } from './SupplyProfilesPanel';
import { SettingsScope } from './SettingsScope';
import { StartInChatContext } from './StartInChat';

export type DeskTab = 'desk' | 'orders' | 'profile';

export const DESK_TABS: DeskTab[] = ['desk', 'orders', 'profile'];

// Each handoff lives through one navigation. The chat snapshots it on mount.
// Clear on arrival, since React Router can defer navigation after a click.
export function useOrderLinks(tab: DeskTab, show: (to: 'desk' | 'orders') => void) {
  const account = useContext(DeskReloadOwner);
  const generation = getAuthGeneration();
  const [selection, select] = useState<{
    prompt?: string; rule?: ReceiptRule; ladder?: LadderReturn; account: typeof account; generation: number;
  }>();
  const current = () => generation === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();
  useEffect(() => { if (tab !== 'orders') select(undefined); }, [tab]);
  const active = selection && selection.account === account && selection.generation === generation && current()
    ? selection : undefined;
  return {
    prompt: active?.prompt,
    startInChat: current() ? (prompt: string) => {
      if (!current()) return;
      select({ prompt, account, generation });
      show('desk');
    } : undefined,
    rule: active?.rule,
    ladder: active?.ladder,
    openRule: current() ? (rule: ReceiptRule) => {
      if (!current()) return;
      select({ rule, account, generation });
      show('orders');
    } : undefined,
    openLadder: account && current() ? (ladder: LadderReturn) => {
      if (!current()) return;
      select({ ladder, account, generation });
      show('desk');
    } : undefined,
    clear: () => select(undefined),
  };
}

interface DeskTabContentProps {
  tab: DeskTab;
  links?: ReturnType<typeof useOrderLinks>;
  visit?: DeskVisit;
  api: DeskApi;
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
  screen?: VelaScreen;
}

/** The content of one Desk tab; the mobile shell and the desktop drawer share it. */
export const DeskTabContent: React.FC<DeskTabContentProps> = ({ tab, api, capabilities, onCapabilitiesChanged, visit, links, screen }) => {
  const account = useContext(DeskReloadOwner);
  const canManage = capabilities.enabled && !capabilities.paused;
  const start = canManage ? links?.startInChat : undefined;
  if (tab === 'desk') {
    return <DeskSession api={api} capabilities={capabilities} visit={visit} screen={screen}
      prompt={canManage ? links?.prompt : undefined}
      openRule={canManage ? links?.openRule : undefined} returnReceipt={links?.rule?.eventId} returnLadder={links?.ladder} />;
  }
  if (tab === 'orders') {
    return (
      <div key={account?.id} className="min-h-0 flex-1 overflow-y-auto p-3">
        <StartInChatContext.Provider value={start}>
          {canManage && links?.rule
            ? <MandatesPanel api={api} capabilities={capabilities} receipt={links.rule} showAll={links.clear} />
            : <OrdersMandatesPanel api={api} capabilities={capabilities} openLadder={links?.openLadder} />}
        </StartInChatContext.Provider>
      </div>
    );
  }
  return (
    <div key={account?.id} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
      <StartInChatContext.Provider value={start}>
        <SettingsScope>
          <ProfileSettingsPanel api={api} capabilities={capabilities} onCapabilitiesChanged={onCapabilitiesChanged} />
          {capabilities.role === 'SUPPLIER' && <SupplyProfilesPanel api={api} />}
        </SettingsScope>
      </StartInChatContext.Provider>
    </div>
  );
};

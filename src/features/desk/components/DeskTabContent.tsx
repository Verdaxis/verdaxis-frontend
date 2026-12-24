import React from 'react';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import type { DeskDraft } from '../hooks/useDeskDraft';
import type { VelaScreen } from '../hooks/useVelaScreen';
import { DeskSession } from './DeskSession';
import { OrdersMandatesPanel } from './OrdersMandatesPanel';
import { ProfileSettingsPanel } from './ProfileSettingsPanel';
import { SupplyProfilesPanel } from './SupplyProfilesPanel';

export type DeskTab = 'desk' | 'orders' | 'profile';

export const DESK_TABS: DeskTab[] = ['desk', 'orders', 'profile'];

interface DeskTabContentProps {
  tab: DeskTab;
  api: DeskApi;
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
  screen?: VelaScreen;
  /** Held above the tabs, so a tab change keeps the unsent message. */
  draft: DeskDraft;
}

/** The content of one Desk tab; the mobile shell and the desktop drawer share it. */
export const DeskTabContent: React.FC<DeskTabContentProps> = ({
  tab,
  api,
  capabilities,
  onCapabilitiesChanged,
  screen,
  draft,
}) => {
  if (tab === 'desk') {
    return <DeskSession api={api} capabilities={capabilities} screen={screen} heldDraft={draft} />;
  }
  if (tab === 'orders') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <OrdersMandatesPanel api={api} capabilities={capabilities} />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
      <ProfileSettingsPanel api={api} capabilities={capabilities} onCapabilitiesChanged={onCapabilitiesChanged} />
      {capabilities.role === 'SUPPLIER' && <SupplyProfilesPanel api={api} />}
    </div>
  );
};

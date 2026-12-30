// The capability check of the desktop launcher.
//
// The launcher is on every workspace page, so it imports only the transport,
// not the whole Desk client.

import type { DeskCapabilities } from './deskTypes';
import { DESK_BASE_PATH, deskFetch } from './deskTransport';

export const fetchDeskCapabilities = () => deskFetch<DeskCapabilities>(`${DESK_BASE_PATH}/capabilities`);

/** True when the live proactive feed may run: the Desk is on, not paused, and offers proactive features. */
export const feedStreamAllowed = (capabilities: DeskCapabilities | null | undefined): boolean => (
  Boolean(capabilities?.enabled && !capabilities.paused
    && (capabilities.proactive_enabled || (capabilities.role === 'BUYER' && capabilities.watch_mode === 'manual')))
);

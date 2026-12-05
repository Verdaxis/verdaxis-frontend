// The capability check of the desktop launcher.
//
// The launcher is on every workspace page, so it imports only the transport,
// not the whole Desk client.

import type { DeskCapabilities } from './deskTypes';
import { DESK_BASE_PATH, deskFetch } from './deskTransport';

export const fetchDeskCapabilities = () => deskFetch<DeskCapabilities>(`${DESK_BASE_PATH}/capabilities`);

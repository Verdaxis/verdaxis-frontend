import type { User } from '../context/AuthContext';

function alertId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

/** Keep only the mobile tab and optional alert for this member. Never carry a return URL. */
export function onboardingState(user: User, { pathname, search }: Pick<Location, 'pathname' | 'search'>) {
  const tab = /^\/m\/(desk|orders|profile)\/?$/.exec(pathname)?.[1];
  if (!tab || !user.organization_id) return null;
  return {
    userId: user.id,
    organizationId: user.organization_id,
    deskTab: tab,
    eventId: tab === 'desk' ? alertId(new URLSearchParams(search).get('event')) : null,
  };
}

export function onboardingDestination(user: User | null, state: unknown): string {
  if (!user?.organization_id || !state || typeof state !== 'object') return '/app';
  const { userId, organizationId, deskTab, eventId } = state as Record<string, unknown>;
  if (user.id !== userId || user.organization_id !== organizationId) return '/app';

  if (deskTab === 'orders') return '/m/orders';
  if (deskTab === 'profile') return '/m/profile';
  if (deskTab !== 'desk') return '/app';
  const event = alertId(eventId);
  return event ? `/m/desk?event=${event}` : '/m/desk';
}

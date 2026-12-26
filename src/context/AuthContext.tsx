import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { API_URL } from '../services/config';
import type { WireUser } from '../api/contract';
import {
    AUTH_IDENTITY_CHANGED_EVENT,
    applyPeerIdentityChange,
    clearAccessToken,
    getAccessToken,
    getAuthGeneration,
    getAuthIdentity,
    refreshSession,
    setAccessToken,
} from '../services/authToken';
import { BACKEND_UNAVAILABLE_EVENT, isBackendUnavailableStatus } from '../services/backendAvailability';
import { openAuthTabSync, type AuthTabSync, type AuthTabSyncEvent } from '../services/authTabSync';
import { analytics, reliability } from '../services/analytics';
import { setReadCachePrincipal } from '../services/readCache';
import { submitSavedOnboardingSurvey } from '../services/onboardingSurvey';
import {
    checkDeskPushOwner, deleteServerDeskPushSubscription, dropBrowserDeskPushSubscription, profilePushRevision,
} from '../services/deskPushSignOut';

/** The auth profile is the backend response, with no client-only fields. */
export type User = WireUser;

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (accessToken: string, profile?: unknown) => Promise<void>;
  logout: () => void;
  isAuthenticated: boolean;
  checkAuth: () => Promise<void>;
  isBackendUnavailable: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/** Decode JWT payload without verifying (client-side only). */
function parseJwtExp(token: string): number | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return payload.exp ?? null;
  } catch {
    return null;
  }
}

function parseUserProfile(value: unknown): User | null {
  if (!value || typeof value !== 'object') return null;
  const profile = value as Record<string, unknown>;
  const role = profile.role;
  const status = profile.status;
  if (
    typeof profile.id !== 'string'
    || typeof profile.email !== 'string'
    || (profile.first_name !== null && typeof profile.first_name !== 'string')
    || (profile.last_name !== null && typeof profile.last_name !== 'string')
    || (role !== null && role !== 'BUYER' && role !== 'SUPPLIER' && role !== 'ADMIN')
    || (status !== 'PENDING' && status !== 'APPROVED' && status !== 'REJECTED')
    || (profile.organization_id !== null && typeof profile.organization_id !== 'string')
    || (profile.must_change_password !== undefined && typeof profile.must_change_password !== 'boolean')
  ) {
    return null;
  }
  return profile as unknown as User;
}

const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
// A tab that was asleep wakes with an expired deadline while other tabs' activity
// messages may still be queued. Waiting this long before signing out lets them arrive.
const IDLE_CONFIRM_DELAY_MS = 2000;
const REFRESH_BUFFER_MS = 5 * 60 * 1000; // Refresh 5 min before expiry
const AUTH_REQUEST_TIMEOUT_MS = 15000;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [account, setAccount] = useState<{ user: User; enrollment: Promise<string | null> } | null>(null);
    const user = account?.user ?? null;
    const [token, setToken] = useState<string | null>(getAccessToken());
    const [isLoading, setIsLoading] = useState(true);
    const [isBackendUnavailable, setIsBackendUnavailable] = useState(false);
    // Redirect credentials are read while rendering, before any child route
    // effect can rewrite the URL and drop them.
    const [initialUrlAuth] = useState(() => {
        if (typeof window === 'undefined') return { token: null, refresh: null };
        const params = new URLSearchParams(window.location.search);
        return {
            token: params.get('token'),
            refresh: params.get('refresh'),
        };
    });
    // Auth checks flip maintenance state through this helper so every
    // backend-unavailable observation also emits the deduplicated
    // reliability event (Product Analytics plan §2.5).
    const markBackendUnavailable = useCallback(() => {
        reliability.reportBackendUnavailable();
        setIsBackendUnavailable(true);
    }, []);
    const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const tabSyncRef = useRef<AuthTabSync | null>(null);
    // Epoch ms of the latest user activity in any open tab. Wall-clock time is
    // used because it is the only clock tabs share, and because a timer in a
    // sleeping tab can fire late or not at all: the deadline is re-checked
    // against this value instead of trusting the timer.
    const lastActivityAtRef = useRef(Date.now());

    const clearTokens = useCallback((origin?: 'peer' | Promise<string | null>) => {
        clearAccessToken();
        setReadCachePrincipal(null, null);
        sessionStorage.removeItem('verdaxis_currentPage');
        sessionStorage.removeItem('verdaxis_viewMode');
        // A peer already cleaned up the shared browser. A denied restore may
        // only remove the enrollment that existed when it started.
        if (origin && origin !== 'peer') void dropBrowserDeskPushSubscription(origin);
        window.dispatchEvent(new CustomEvent('verdaxis:auth-logout', { detail: { pushHandled: !!origin } }));
        setToken(null);
        setAccount(null);
        setIsLoading(false);
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
        if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    }, []);

    const applyAccessToken = useCallback((nextToken: string) => {
        setAccessToken(nextToken);
        setToken(nextToken);
    }, []);

    const applyUserProfile = useCallback((nextUser: User, enrollment: Promise<string | null>) => {
        setReadCachePrincipal(nextUser.id, nextUser.organization_id ?? null);
        setAccount({ user: nextUser, enrollment });
    }, []);

    // A fresh /auth/me can restore a different organization or role
    // without a sign-out. Use the same account scope as AccountDraftScope.
    useEffect(() => {
        if (!account || !user?.id || !('serviceWorker' in navigator)) return;
        const generation = getAuthGeneration();
        const owner = user.organization_id
            ? JSON.stringify([user.id, user.organization_id, user.role, null])
            : getAuthIdentity();
        if (!owner) return;
        let active = true;
        void checkDeskPushOwner(owner, () => active && generation === getAuthGeneration(), account.enrollment);
        return () => { active = false; };
    }, [account, user]);

    const logout = useCallback(() => {
        // The session is still valid here; `clearTokens` then removes the
        // browser subscription through the logout event.
        deleteServerDeskPushSubscription();
        void fetch(`${API_URL}/auth/logout`, {
            method: 'POST',
            credentials: 'include',
        }).catch(() => undefined);
        clearTokens();
        tabSyncRef.current?.broadcast('logout');
    }, [clearTokens]);

    // --- Token refresh ---
    const scheduleRefresh = useCallback((accessToken: string) => {
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);

        const exp = parseJwtExp(accessToken);
        if (!exp) return;

        const msUntilExpiry = exp * 1000 - Date.now();
        const refreshIn = Math.max(msUntilExpiry - REFRESH_BUFFER_MS, 1000);

        refreshTimerRef.current = setTimeout(async () => {
            try {
                const outcome = await refreshSession();
                if (outcome.status === 'unavailable') {
                    markBackendUnavailable();
                    return;
                }
                if (outcome.status === 'superseded') return;
                if (outcome.status === 'identity_changed') return;
                if (outcome.status === 'denied') {
                    logout();
                    return;
                }

                setIsBackendUnavailable(false);
                applyAccessToken(outcome.token);
                scheduleRefresh(outcome.token);
            } catch {
                markBackendUnavailable();
            }
        }, refreshIn);
    }, [applyAccessToken, logout]);

    // --- Idle timeout ---
    // The user is idle only when no open tab has seen activity for the whole
    // timeout. This tab reports its own activity to the others (throttled by
    // the sync service) and records theirs in `lastActivityAtRef`. The timer is
    // keyed on being signed in, not on the token: a token refresh is not
    // activity and must not move the deadline.
    const isSignedIn = token !== null;
    useEffect(() => {
        if (!isSignedIn) return;

        lastActivityAtRef.current = Date.now();
        let isConfirmingIdle = false;

        const checkIdle = () => {
            const msUntilDeadline = lastActivityAtRef.current + IDLE_TIMEOUT_MS - Date.now();
            if (msUntilDeadline > 0) {
                isConfirmingIdle = false;
                idleTimerRef.current = setTimeout(checkIdle, msUntilDeadline);
            } else if (!isConfirmingIdle) {
                isConfirmingIdle = true;
                idleTimerRef.current = setTimeout(checkIdle, IDLE_CONFIRM_DELAY_MS);
            } else {
                logout();
            }
        };

        const handleLocalActivity = () => {
            lastActivityAtRef.current = Date.now();
            tabSyncRef.current?.reportActivity();
        };

        const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
        events.forEach(e => window.addEventListener(e, handleLocalActivity, { passive: true }));
        idleTimerRef.current = setTimeout(checkIdle, IDLE_TIMEOUT_MS);
        return () => {
            events.forEach(e => window.removeEventListener(e, handleLocalActivity));
            if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
        };
    }, [isSignedIn, logout]);

    // --- Login ---
    const login = useCallback(async (accessToken: string, initialProfile?: unknown) => {
        const enrollment = profilePushRevision();
        applyAccessToken(accessToken);
        setReadCachePrincipal(null, null);
        setAccount(null);
        const requestGeneration = getAuthGeneration();
        scheduleRefresh(accessToken);
        const profile = parseUserProfile(initialProfile);
        if (profile) {
            if (requestGeneration !== getAuthGeneration()) return;
            setIsBackendUnavailable(false);
            applyUserProfile(profile, enrollment);
            void submitSavedOnboardingSurvey(profile.email);
            if (profile.role) analytics.track('login_succeeded', { role: profile.role });
            setIsLoading(false);
            return;
        }
        // Fetch user profile so isAuthenticated becomes true immediately
        try {
            const res = await fetch(`${API_URL}/auth/me`, {
                headers: { 'Authorization': `Bearer ${accessToken}` },
                signal: AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS),
            });
            if (requestGeneration !== getAuthGeneration()) return;
            if (res.ok) {
                setIsBackendUnavailable(false);
                const userData: User = await res.json();
                if (requestGeneration !== getAuthGeneration()) return;
                applyUserProfile(userData, enrollment);
                void submitSavedOnboardingSurvey(userData.email);
                if (userData.role) analytics.track('login_succeeded', { role: userData.role });
            } else if (isBackendUnavailableStatus(res.status)) {
                markBackendUnavailable();
            }
        } catch {
            if (requestGeneration === getAuthGeneration()) markBackendUnavailable();
        }
        finally {
            if (requestGeneration === getAuthGeneration()) setIsLoading(false);
        }
    }, [applyAccessToken, applyUserProfile, scheduleRefresh]);

    // --- Check auth on mount / token change ---
    const checkAuth = useCallback(async () => {
        const enrollment = profilePushRevision();
        setIsLoading(true);
        let requestGeneration = getAuthGeneration();
        const currentToken = getAccessToken();
        if (!currentToken) {
            try {
                const outcome = await refreshSession({ allowIdentityRestore: true });
                if (outcome.status === 'unavailable') {
                    markBackendUnavailable();
                    return;
                }
                if (outcome.status === 'superseded') return;
                if (outcome.status === 'identity_changed') return;
                if (outcome.status === 'denied') {
                    setIsBackendUnavailable(false);
                    clearTokens(enrollment);
                    return;
                }

                setIsBackendUnavailable(false);
                applyAccessToken(outcome.token);
                requestGeneration = getAuthGeneration();
                scheduleRefresh(outcome.token);

                const userRes = await fetch(`${API_URL}/auth/me`, {
                    headers: { 'Authorization': `Bearer ${outcome.token}` },
                    signal: AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS),
                });
                if (requestGeneration !== getAuthGeneration()) return;
                if (userRes.ok) {
                    setIsBackendUnavailable(false);
                    const userData = await userRes.json();
                    if (requestGeneration !== getAuthGeneration()) return;
                    applyUserProfile(userData, enrollment);
                } else if (isBackendUnavailableStatus(userRes.status)) {
                    markBackendUnavailable();
                } else {
                    setIsBackendUnavailable(false);
                    clearTokens(enrollment);
                }
            } catch (err) {
                console.error('Error refreshing auth session:', err);
                if (requestGeneration === getAuthGeneration()) markBackendUnavailable();
            } finally {
                if (requestGeneration === getAuthGeneration()) setIsLoading(false);
            }
            return;
        }

        try {
            const res = await fetch(`${API_URL}/auth/me`, {
                headers: { 'Authorization': `Bearer ${currentToken}` },
                signal: AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS),
            });
            if (requestGeneration !== getAuthGeneration()) return;

            if (res.ok) {
                setIsBackendUnavailable(false);
                const userData = await res.json();
                if (requestGeneration !== getAuthGeneration()) return;
                applyUserProfile(userData, enrollment);
                scheduleRefresh(currentToken);
            } else if (isBackendUnavailableStatus(res.status)) {
                markBackendUnavailable();
            } else if (res.status === 401) {
                // Try refresh before giving up
                const outcome = await refreshSession();
                if (outcome.status === 'unavailable') {
                    markBackendUnavailable();
                } else if (outcome.status === 'superseded') {
                    return;
                } else if (outcome.status === 'identity_changed') {
                    return;
                } else if (outcome.status === 'success') {
                    setIsBackendUnavailable(false);
                    applyAccessToken(outcome.token);
                    requestGeneration = getAuthGeneration();
                    const userRes = await fetch(`${API_URL}/auth/me`, {
                        headers: { 'Authorization': `Bearer ${outcome.token}` },
                        signal: AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS),
                    });
                    if (requestGeneration !== getAuthGeneration()) return;
                    if (userRes.ok) {
                        setIsBackendUnavailable(false);
                        const userData = await userRes.json();
                        if (requestGeneration !== getAuthGeneration()) return;
                        applyUserProfile(userData, enrollment);
                        scheduleRefresh(outcome.token);
                    } else if (isBackendUnavailableStatus(userRes.status)) {
                        markBackendUnavailable();
                    } else {
                        setIsBackendUnavailable(false);
                        clearTokens(enrollment);
                    }
                } else {
                    setIsBackendUnavailable(false);
                    clearTokens(enrollment);
                }
            } else {
                setIsBackendUnavailable(false);
            }
        } catch (err) {
            console.error('Error fetching user profile:', err);
            if (requestGeneration === getAuthGeneration()) markBackendUnavailable();
        } finally {
            if (requestGeneration === getAuthGeneration()) setIsLoading(false);
        }
    }, [applyAccessToken, applyUserProfile, scheduleRefresh, clearTokens]);

    // Local identity change: drop this tab's session and tell the other tabs.
    useEffect(() => {
        const handleIdentityChanged = () => {
            clearTokens();
            tabSyncRef.current?.broadcast('identity_changed');
        };
        window.addEventListener(AUTH_IDENTITY_CHANGED_EVENT, handleIdentityChanged);
        return () => window.removeEventListener(AUTH_IDENTITY_CHANGED_EVENT, handleIdentityChanged);
    }, [clearTokens]);

    // Auth events from other tabs. The server session was already ended (or
    // the account changed) by the tab that sent the event, so this tab only
    // drops its own state: no /auth/logout call and no re-broadcast.
    useEffect(() => {
        const handlePeerEvent = (event: AuthTabSyncEvent) => {
            if (event === 'identity_changed') applyPeerIdentityChange();
            clearTokens('peer');
        };
        // Peer activity only moves this tab's idle deadline; it is never
        // re-broadcast. A timestamp from the future is clamped to now so a bad
        // value cannot postpone the logout indefinitely.
        const handlePeerActivity = (activeAt: number) => {
            const seenAt = Math.min(activeAt, Date.now());
            lastActivityAtRef.current = Math.max(lastActivityAtRef.current, seenAt);
        };
        const tabSync = openAuthTabSync(handlePeerEvent, handlePeerActivity);
        tabSyncRef.current = tabSync;
        return () => {
            tabSync.close();
            tabSyncRef.current = null;
        };
    }, [clearTokens]);

    useEffect(() => {
        const handleBackendUnavailable = () => setIsBackendUnavailable(true);
        window.addEventListener(BACKEND_UNAVAILABLE_EVENT, handleBackendUnavailable);
        return () => window.removeEventListener(BACKEND_UNAVAILABLE_EVENT, handleBackendUnavailable);
    }, []);

    // Capture tokens from OAuth redirect URL params
    useEffect(() => {
        if (typeof window === 'undefined') {
            setIsLoading(false);
            return;
        }
        const urlToken = initialUrlAuth.token;
        const urlRefresh = initialUrlAuth.refresh;
        if (urlToken) {
            // Clean URL params
            window.history.replaceState({}, '', window.location.pathname);
            login(urlToken, urlRefresh || undefined);
        } else {
            checkAuth();
        }
    }, []);

    const value = {
        user,
        token,
        isLoading,
        login,
        logout,
        isAuthenticated: !!user,
        checkAuth,
        isBackendUnavailable,
    };

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

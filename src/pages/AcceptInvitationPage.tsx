import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  CloudOff,
  Loader2,
  Lock,
  Mail,
  UserRoundCheck,
  XCircle,
} from 'lucide-react';

import { useAuth } from '../context/AuthContext';
import { useNamespace } from '../hooks/useNamespace';
import i18n from '../i18n';
import { API_URL } from '../services/config';
import { WORDMARK_SRC_SET } from '../utils/brandImages';
import { requestTradeAlertPermissionAtSignIn } from '../services/tradeAlertNotifications';
import { formatLocalizedAuthError, localizedAuthError } from './authApiError';
import type { TFunction } from 'i18next';

interface InvitationDetails {
  email: string;
  first_name: string | null;
  last_name: string | null;
  role: 'BUYER' | 'SUPPLIER';
  organization_name: string;
  invited_by_name: string | null;
  expires_at: string;
}

const INVITATION_HISTORY_KEY = 'verdaxisInvitationToken';
class LocalizedResponseError extends Error {}

const invitationToken = (): string | null => {
  const url = new URL(window.location.href);
  const fragmentToken = new URLSearchParams(window.location.hash.slice(1)).get('token');
  const historyState = window.history.state && typeof window.history.state === 'object'
    ? window.history.state
    : {};
  if (fragmentToken) {
    url.hash = '';
    url.searchParams.delete('token');
    window.history.replaceState(
      { ...historyState, [INVITATION_HISTORY_KEY]: fragmentToken },
      '',
      `${url.pathname}${url.search}`,
    );
    return fragmentToken;
  }
  if (url.searchParams.has('token')) {
    url.searchParams.delete('token');
    const cleanState = { ...historyState };
    delete cleanState[INVITATION_HISTORY_KEY];
    window.history.replaceState(cleanState, '', `${url.pathname}${url.search}`);
    return null;
  }
  const storedToken = historyState[INVITATION_HISTORY_KEY];
  return typeof storedToken === 'string' ? storedToken : null;
};

const clearInvitationToken = () => {
  const historyState = window.history.state && typeof window.history.state === 'object'
    ? { ...window.history.state }
    : {};
  delete historyState[INVITATION_HISTORY_KEY];
  window.history.replaceState(historyState, '', `${window.location.pathname}${window.location.search}`);
};

const errorMessage = async (response: Response, t: TFunction, fallbackKey: string, context: string): Promise<string> => {
  const payload = await response.json().catch(() => null);
  return localizedAuthError(payload, t, fallbackKey, context);
};

const AcceptInvitationPage: React.FC = () => {
  const navigate = useNavigate();
  const { login } = useAuth();
  const { t, ready } = useNamespace('auth');
  const [token] = useState(invitationToken);
  const [details, setDetails] = useState<InvitationDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolveFailure, setResolveFailure] = useState<{ payload: unknown; unchecked?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!ready) return;
    if (!token) {
      setLoading(false);
      return;
    }
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setResolveFailure(null);
    void fetch(`${API_URL}/auth/invitations/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        if (!active) return;
        if (response.status === 400) clearInvitationToken();
        console.error('[auth] invitation resolve failed', payload);
        // A busy or failing server says nothing about the invitation.
        setResolveFailure({ payload, unchecked: response.status === 429 || response.status >= 500 });
        return;
      }
      const payload = await response.json();
      if (active) setDetails(payload);
    }).catch((reason: unknown) => {
      if (reason instanceof DOMException && reason.name === 'AbortError') return;
      console.error('[auth] invitation resolve request failed', reason);
      if (active) setResolveFailure({ payload: null, unchecked: true });
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [ready, token, attempt]);

  const passwordRules = useMemo(() => [
    { label: t('register.passwordRule.minLength'), passes: password.length >= 8 },
    { label: t('register.passwordRule.uppercase'), passes: /[A-Z]/.test(password) },
    { label: t('register.passwordRule.number'), passes: /\d/.test(password) },
  ], [password, t]);
  const rulesMet = passwordRules.every((rule) => rule.passes);
  const passwordReady = rulesMet && password === confirmPassword;
  // The first unmet condition, shown under the disabled button.
  const blockedReason = !rulesMet
    ? t('acceptInvite.blocked.password')
    : password !== confirmPassword
      ? t('acceptInvite.blocked.mismatch')
      : !acceptedTerms
        ? t('acceptInvite.blocked.terms')
        : null;
  const language = i18n.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!token || !passwordReady || !acceptedTerms) return;
    // Accepting signs the user in. Before any await: the prompt must run inside this click.
    requestTradeAlertPermissionAtSignIn();
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`${API_URL}/auth/invitations/accept`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, new_password: password, accept_terms: true }),
      });
      if (!response.ok) throw new LocalizedResponseError(await errorMessage(response, t, 'acceptInvite.error.failed', 'invitation acceptance failed'));
      const payload = await response.json();
      clearInvitationToken();
      await login(payload.access_token);
      navigate('/app', { replace: true });
    } catch (reason) {
      console.error('[auth] invitation acceptance request failed', reason);
      setError(reason instanceof LocalizedResponseError ? reason.message : t('acceptInvite.error.noAnswer'));
    } finally {
      setSubmitting(false);
    }
  };

  if (!ready) return null;

  return (
    <main className="min-h-[100dvh] overflow-y-auto bg-slate-950 px-4 py-8 text-white sm:py-12">
      <div className="mx-auto w-full max-w-lg">
        <header className="mb-7 flex justify-center">
          <img
            src="/verdaxis-logo-words-right-384.png"
            srcSet={WORDMARK_SRC_SET}
            sizes="214px"
            width={384}
            height={86}
            alt="Verdaxis"
            decoding="async"
            className="h-12 w-auto object-contain"
          />
        </header>

        <section className="rounded-lg border border-slate-800 bg-slate-900 p-5 shadow-xl sm:p-8">
          {loading ? (
            <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-slate-400">
              <Loader2 className="animate-spin text-emerald-400" size={32} />
              <p>{t('acceptInvite.loading')}</p>
            </div>
          ) : resolveFailure?.unchecked ? (
            <div role="alert" className="space-y-5 py-5 text-center">
              <CloudOff aria-hidden="true" className="mx-auto text-amber-400" size={42} />
              <div>
                <h1 className="text-2xl font-semibold">{t('linkCheck.title')}</h1>
                <p className="mt-2 text-sm leading-6 text-slate-400">{t('linkCheck.message')}</p>
              </div>
              <button
                type="button"
                onClick={() => setAttempt((count) => count + 1)}
                className="rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
              >
                {t('linkCheck.retry')}
              </button>
            </div>
          ) : !details ? (
            <div className="space-y-5 py-5 text-center">
              <AlertCircle className="mx-auto text-amber-400" size={42} />
              <div>
                <h1 className="text-2xl font-semibold">{t('acceptInvite.invalid.title')}</h1>
                <p className="mt-2 text-sm leading-6 text-slate-400">
                  {error || (resolveFailure
                    ? formatLocalizedAuthError(resolveFailure.payload, t, 'acceptInvite.invalid.message')
                    : t('acceptInvite.invalid.message'))}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-3">
                <Link to="/forgot-password" className="rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:border-slate-500">
                  {t('acceptInvite.invalid.resetPassword')}
                </Link>
                <Link to="/login" className="rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400">
                  {t('acceptInvite.invalid.signIn')}
                </Link>
              </div>
            </div>
          ) : (
            <>
              <div className="mb-6 text-center">
                <UserRoundCheck className="mx-auto mb-3 text-emerald-400" size={38} />
                <h1 className="text-2xl font-semibold">{t('acceptInvite.title')}</h1>
                <p className="mt-2 text-sm leading-6 text-slate-400">
                  {details.invited_by_name
                    ? t('acceptInvite.invitedBy', { name: details.invited_by_name })
                    : t('acceptInvite.description')}
                </p>
              </div>

              <dl className="mb-6 divide-y divide-slate-800 border-y border-slate-800 text-sm">
                <div className="flex items-center gap-3 py-3">
                  <Mail size={16} className="shrink-0 text-slate-500" />
                  <dt className="sr-only">{t('acceptInvite.email')}</dt>
                  <dd className="min-w-0 break-all text-slate-200">{details.email}</dd>
                </div>
                <div className="flex items-center gap-3 py-3">
                  <Building2 size={16} className="shrink-0 text-slate-500" />
                  <dt className="sr-only">{t('acceptInvite.organization')}</dt>
                  <dd className="min-w-0 text-slate-200">{details.organization_name}</dd>
                  <span className="ml-auto shrink-0 rounded bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-300">
                    {details.role === 'BUYER' ? t('register.roleBuyer') : t('register.roleSupplier')}
                  </span>
                </div>
              </dl>

              {error && (
                <p role="alert" className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
                  {error}
                </p>
              )}

              <form onSubmit={submit} className="space-y-4">
                <label className="block text-sm font-medium text-slate-300">
                  {t('acceptInvite.password')}
                  <span className="relative mt-1.5 block">
                    <Lock className="absolute left-3 top-3 text-slate-500" size={17} />
                    <input
                      type="password"
                      required
                      autoComplete="new-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2.5 pl-10 pr-3 text-slate-100 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </span>
                </label>
                {password && (
                  <ul className="grid gap-1 text-xs sm:grid-cols-3">
                    {passwordRules.map((rule) => {
                      const RuleIcon = rule.passes ? CheckCircle2 : XCircle;
                      return (
                        <li
                          key={rule.label}
                          data-state={rule.passes ? 'met' : 'unmet'}
                          className={`flex items-center gap-1.5 ${rule.passes ? 'text-emerald-400' : 'text-red-400'}`}
                        >
                          <RuleIcon size={13} aria-hidden="true" /> {rule.label}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <label className="block text-sm font-medium text-slate-300">
                  {t('acceptInvite.confirmPassword')}
                  <span className="relative mt-1.5 block">
                    <Lock className="absolute left-3 top-3 text-slate-500" size={17} />
                    <input
                      type="password"
                      required
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2.5 pl-10 pr-3 text-slate-100 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
                    />
                  </span>
                </label>
                {confirmPassword && password !== confirmPassword && (
                  <p className="text-xs text-red-400">{t('register.passwordMismatch')}</p>
                )}

                <label className="flex items-start gap-3 text-sm leading-5 text-slate-400">
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(event) => setAcceptedTerms(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-500"
                  />
                  <span>
                    {t('acceptInvite.agreementPrefix')}{' '}
                    <Link to={`/${language}/terms`} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:underline">{t('acceptInvite.terms')}</Link>
                    {' '}{t('acceptInvite.agreementJoin')}{' '}
                    <Link to={`/${language}/privacy`} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:underline">{t('acceptInvite.privacy')}</Link>.
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={submitting || !passwordReady || !acceptedTerms}
                  aria-describedby={blockedReason ? 'accept-invite-blocked' : undefined}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400 disabled:hover:bg-slate-700"
                >
                  {submitting && <Loader2 className="animate-spin" size={18} />}
                  {t('acceptInvite.submit')}
                </button>
                {blockedReason && (
                  <p id="accept-invite-blocked" className="text-center text-xs text-slate-400">{blockedReason}</p>
                )}
              </form>
            </>
          )}
        </section>
      </div>
    </main>
  );
};

export default AcceptInvitationPage;

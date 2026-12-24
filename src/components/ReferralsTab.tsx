import React, { useEffect, useState } from 'react';
import { Copy, Check, Send, Trophy, Users, UserCheck, Zap } from 'lucide-react';
import { API_URL } from '../services/config';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useNamespace } from '../hooks/useNamespace';
import type { TFunction } from 'i18next';
import i18n from '../i18n';
import { IconSwap } from './motion/IconSwap';

interface ReferralItem {
  organization_name: string | null;
  role: string | null;
  status: string;
  signed_up_at: string;
}

interface ReferralStats {
  total: number;
  verified: number;
  active: number;
  referrals: ReferralItem[];
}

interface LeaderboardEntry {
  rank: number;
  user_name: string;
  organization_name: string | null;
  referral_count: number;
}

const statusBadge = (status: string, t: TFunction) => {
  const colors: Record<string, string> = {
    SIGNED_UP: 'bg-yellow-500/20 text-yellow-400',
    VERIFIED: 'bg-blue-500/20 text-blue-400',
    ACTIVE: 'bg-emerald-500/20 text-emerald-400',
  };
  return (
    <span className={`px-2 py-0.5 rounded text-xs font-medium ${colors[status] || 'bg-slate-600 text-slate-300'}`}>
      {t(`referrals.status.${status}`, { defaultValue: t('referrals.status.unknown') })}
    </span>
  );
};

export const ReferralsTab = () => {
  const { token, user } = useAuth();
  const { t, ready } = useNamespace('settings');
  const [referralCode, setReferralCode] = useState('');
  const [referralLink, setReferralLink] = useState('');
  const [stats, setStats] = useState<ReferralStats | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteMsg, setInviteMsg] = useState<{ type: string; text: string } | null>(null);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const [listsFailed, setListsFailed] = useState(false);

  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  const loadLink = () => {
    setLinkFailed(false);
    api.referrals.getCode()
      .then(d => { setReferralCode(d.referral_code); setReferralLink(d.referral_link); })
      .catch((error) => { console.error('Failed to load referral code', error); setLinkFailed(true); });
  };

  const readList = async (request: Promise<Response>) => {
    const response = await request;
    if (!response.ok) throw new Error(`Referral read failed: ${response.status}`);
    return response.json();
  };

  const loadLists = () => {
    setListsFailed(false);
    readList(fetch(`${API_URL}/referrals/my-referrals`, { headers }))
      .then(setStats)
      .catch((error) => { console.error('Failed to load referral stats', error); setListsFailed(true); });

    readList(fetch(`${API_URL}/referrals/leaderboard`, { headers }))
      .then(setLeaderboard)
      .catch((error) => { console.error('Failed to load referral leaderboard', error); setListsFailed(true); });
  };

  useEffect(() => {
    loadLink();
    loadLists();
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(referralLink);
      setCopied(true);
    } catch (error) {
      console.error('Failed to copy referral link', error);
      setCopied(false);
      setCopyFailed(true);
    }
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteMsg(null);
    setInviteLoading(true);
    try {
      const res = await fetch(`${API_URL}/referrals/invite`, {
        method: 'POST', headers, body: JSON.stringify({ email: inviteEmail }),
      });
      if (res.ok) {
        setInviteMsg({ type: 'success', text: t('referrals.invitationSent') });
        setInviteEmail('');
      } else {
        const err = await res.json().catch(() => null);
        console.error('Failed to send referral invitation', err);
        setInviteMsg({ type: 'error', text: t(res.status === 400 || res.status === 422 ? 'referrals.error.email' : 'referrals.error.send') });
      }
    } catch (error) {
      console.error('Referral invitation network error', error);
      setInviteMsg({ type: 'error', text: t('referrals.error.network') });
    } finally {
      setInviteLoading(false);
    }
  };

  if (!ready) return null;

  const retryButton = (onClick: () => void) => (
    <button type="button" onClick={onClick} className="shrink-0 rounded border border-slate-500 px-3 py-1 text-xs font-bold text-slate-200 transition-colors hover:bg-slate-700">
      {t('referrals.retry')}
    </button>
  );

  return (
    <div className="space-y-6">
      {/* Referral Link */}
      <div className="bg-slate-800 rounded-lg p-5">
        <h3 className="text-white font-semibold mb-3">{t('referrals.link')}</h3>
        <div className="flex gap-2 mb-4">
          <input readOnly aria-label={t('referrals.link')} value={referralLink || (linkFailed ? '' : t('referrals.linkLoading'))} className="flex-1 bg-slate-700 text-slate-200 rounded px-3 py-2 text-sm" />
          <button onClick={handleCopy} disabled={!referralLink} aria-describedby={linkFailed ? 'referral-link-error' : undefined} aria-label={copied ? t('referrals.copied') : t('referrals.copy')} className="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-2 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-emerald-600">
            <IconSwap on={copied} whenOn={<Check size={18} />} whenOff={<Copy size={18} />} />
          </button>
        </div>
        {linkFailed && (
          <div role="alert" className="-mt-2 mb-4 flex items-center gap-3 text-sm text-red-400">
            <span id="referral-link-error">{t('referrals.error.link')}</span>
            {retryButton(loadLink)}
          </div>
        )}
        {copyFailed && <p role="alert" className="-mt-2 mb-4 text-sm text-red-400">{t('referrals.error.copy')}</p>}

        <label htmlFor="referral-invite-email" className="mb-1.5 block text-sm font-medium text-slate-200">{t('referrals.inviteLabel')}</label>
        <form onSubmit={handleInvite} className="flex gap-2">
          <input
            id="referral-invite-email" type="email" required placeholder={t('referrals.emailPlaceholder')} value={inviteEmail}
            onChange={e => setInviteEmail(e.target.value)}
            className="flex-1 bg-slate-700 text-slate-200 rounded px-3 py-2 text-sm placeholder-slate-400"
          />
          <button type="submit" disabled={inviteLoading}
            className="bg-slate-600 hover:bg-slate-500 text-white px-4 py-2 rounded transition-colors flex items-center gap-1 text-sm disabled:opacity-50">
            <Send size={14} /> {inviteLoading ? t('referrals.sending') : t('referrals.send')}
          </button>
        </form>
        {inviteMsg && (
          <p role={inviteMsg.type === 'success' ? 'status' : 'alert'} className={`mt-2 text-sm ${inviteMsg.type === 'success' ? 'text-emerald-400' : 'text-red-400'}`}>
            {inviteMsg.text}
          </p>
        )}
      </div>

      {listsFailed && (
        <div role="alert" className="flex items-center gap-3 rounded-lg bg-slate-800 p-4 text-sm text-red-400">
          <span>{t('referrals.error.lists')}</span>
          {retryButton(loadLists)}
        </div>
      )}

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-slate-800 rounded-lg p-4 text-center">
            <Users size={20} className="text-slate-400 mx-auto mb-1" />
            <p className="text-2xl font-bold text-white">{stats.total}</p>
            <p className="text-xs text-slate-400">{t('referrals.total')}</p>
          </div>
          <div className="bg-slate-800 rounded-lg p-4 text-center">
            <UserCheck size={20} className="text-blue-400 mx-auto mb-1" />
            <p className="text-2xl font-bold text-white">{stats.verified}</p>
            <p className="text-xs text-slate-400">{t('referrals.verified')}</p>
          </div>
          <div className="bg-slate-800 rounded-lg p-4 text-center">
            <Zap size={20} className="text-emerald-400 mx-auto mb-1" />
            <p className="text-2xl font-bold text-white">{stats.active}</p>
            <p className="text-xs text-slate-400">{t('referrals.active')}</p>
          </div>
        </div>
      )}

      {stats?.referrals.length === 0 && (
        <p className="max-w-prose text-sm leading-relaxed text-slate-600 dark:text-slate-400">{t('referrals.empty')}</p>
      )}

      {/* Referrals Table */}
      {stats && stats.referrals.length > 0 && (
        <div className="bg-slate-800 rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-700 text-slate-400">
                <th className="text-left px-4 py-3">{t('referrals.organization')}</th>
                <th className="text-left px-4 py-3">{t('referrals.role')}</th>
                <th className="text-left px-4 py-3">{t('referrals.status')}</th>
                <th className="text-left px-4 py-3">{t('referrals.signedUp')}</th>
              </tr>
            </thead>
            <tbody>
              {stats.referrals.map((r, i) => (
                <tr key={i} className="border-b border-slate-700/50 text-slate-300">
                  <td className="px-4 py-3">{r.organization_name || '\u2014'}</td>
                  <td className="px-4 py-3">{r.role ? t(`referrals.role.${r.role}`, { defaultValue: t('referrals.role.unknown') }) : '\u2014'}</td>
                  <td className="px-4 py-3">{statusBadge(r.status, t)}</td>
                  <td className="px-4 py-3 text-slate-400">{new Date(r.signed_up_at).toLocaleDateString(i18n.language)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Leaderboard */}
      {leaderboard.length > 0 && (
        <div className="bg-slate-800 rounded-lg p-5">
          <h3 className="text-white font-semibold mb-3 flex items-center gap-2">
            <Trophy size={18} className="text-amber-400" /> {t('referrals.top')}
          </h3>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-700 text-slate-400">
                <th className="text-left px-4 py-2 w-12">#</th>
                <th className="text-left px-4 py-2">{t('referrals.name')}</th>
                <th className="text-left px-4 py-2">{t('referrals.organization')}</th>
                <th className="text-right px-4 py-2">{t('referrals.referrals')}</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map(entry => {
                const isMe = entry.user_name === `${(user as any)?.first_name || ''} ${(user as any)?.last_name || ''}`.trim();
                return (
                  <tr key={entry.rank} className={`border-b border-slate-700/50 ${isMe ? 'bg-emerald-500/10' : ''}`}>
                    <td className="px-4 py-2 text-slate-400 font-mono">{entry.rank}</td>
                    <td className="px-4 py-2 text-slate-200">{entry.user_name}{isMe && <span className="text-emerald-400 ml-1 text-xs">{t('referrals.you')}</span>}</td>
                    <td className="px-4 py-2 text-slate-400">{entry.organization_name || '\u2014'}</td>
                    <td className="px-4 py-2 text-right text-white font-semibold">{entry.referral_count}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

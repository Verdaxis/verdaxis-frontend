import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Loader2, Lock, AlertCircle, CheckCircle2, ArrowLeft } from 'lucide-react';
import { API_URL } from '../services/config';
import { useNamespace } from '../hooks/useNamespace';
import { localizedAuthError } from './authApiError';

const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const { t, ready } = useNamespace('auth');

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);

  const passwordMismatch = Boolean(confirmPassword && confirmPassword !== password);

  if (!ready) return null;

  const PASSWORD_RULES = [
    { label: t('resetPassword.passwordRule.minLength'), test: (pw: string) => pw.length >= 8 },
    { label: t('resetPassword.passwordRule.uppercase'), test: (pw: string) => /[A-Z]/.test(pw) },
    { label: t('resetPassword.passwordRule.number'), test: (pw: string) => /\d/.test(pw) },
  ];

  const failedRule = PASSWORD_RULES.find(rule => !rule.test(password));
  // The first unmet condition, shown under the disabled button.
  const blockedReason = failedRule
    ? t('resetPassword.error.requirementNotMet', { rule: failedRule.label.toLowerCase() })
    : password !== confirmPassword ? t('resetPassword.blocked.confirm') : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLinkInvalid(false);

    if (!token) {
      setError(t('resetPassword.error.missingToken'));
      return;
    }

    if (failedRule) {
      setError(t('resetPassword.error.requirementNotMet', { rule: failedRule.label.toLowerCase() }));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('resetPassword.error.passwordMismatch'));
      return;
    }

    setIsSubmitting(true);

    try {
      const res = await fetch(`${API_URL}/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, new_password: password }),
      });

      if (res.ok) {
        setSuccess(true);
      } else {
        const errData = await res.json().catch(() => null);
        setLinkInvalid(errData?.detail?.code === 'RESET_TOKEN_INVALID');
        setError(localizedAuthError(errData, t, 'resetPassword.error.failed', 'reset password failed'));
      }
    } catch (caught) {
      console.error('[auth] reset password network error', caught);
      setError(t('resetPassword.error.connectionFailed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-white relative overflow-hidden">
        <div className="absolute inset-0 bg-[#0F172A] z-0"></div>
        <div className="w-full max-w-md p-8 relative z-10">
          <div className="bg-slate-900/50 backdrop-blur-xl border border-slate-800 rounded-2xl p-8 shadow-2xl text-center space-y-4">
            <AlertCircle size={48} className="text-red-400 mx-auto" />
            <h2 className="text-xl font-bold text-white">{t('resetPassword.invalid.title')}</h2>
            <p className="text-slate-400 text-sm">
              {t('resetPassword.invalid.message')}
            </p>
            <Link to="/forgot-password" className="text-emerald-400 text-sm hover:underline inline-block mt-2">
              {t('resetPassword.invalid.requestNew')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-white relative overflow-hidden">
      <div className="absolute inset-0 bg-[#0F172A] z-0"></div>
      <div className="absolute top-[-20%] right-[-10%] w-[600px] h-[600px] bg-emerald-500/10 rounded-full blur-[100px] z-0 pointer-events-none"></div>
      <div className="absolute bottom-[-10%] left-[-10%] w-[500px] h-[500px] bg-blue-500/10 rounded-full blur-[100px] z-0 pointer-events-none"></div>

      <div className="w-full max-w-md p-8 relative z-10">
        <div className="text-center mb-10">
          <h1 className="text-4xl font-light tracking-tight text-white mb-2">Verdaxis</h1>
          <p className="text-slate-400">{t('resetPassword.subtitle')}</p>
        </div>

        <div className="bg-slate-900/50 backdrop-blur-xl border border-slate-800 rounded-2xl p-8 shadow-2xl">
          {success ? (
            <div className="text-center space-y-4 py-4">
              <div className="w-16 h-16 bg-emerald-500/10 rounded-full flex items-center justify-center mx-auto">
                <CheckCircle2 size={32} className="text-emerald-400" />
              </div>
              <h2 className="text-2xl font-bold text-white">{t('resetPassword.success.title')}</h2>
              <p className="text-slate-400">
                {t('resetPassword.success.message')}
              </p>
              <div className="pt-4">
                <Link
                  to="/login"
                  className="inline-block bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-semibold py-2.5 px-6 rounded-lg transition-all"
                >
                  {t('resetPassword.success.signIn')}
                </Link>
              </div>
            </div>
          ) : (
            <>
              {error && (
                <div role="alert" className="mb-6 p-4 bg-red-500/10 border border-red-500/20 rounded-lg flex items-center gap-3 text-red-400">
                  <AlertCircle size={20} className="shrink-0" />
                  <div className="space-y-1 text-sm">
                    <p>{error}</p>
                    {linkInvalid && (
                      <Link to="/forgot-password" className="inline-block text-emerald-400 hover:underline">
                        {t('resetPassword.invalid.requestNew')}
                      </Link>
                    )}
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label htmlFor="reset-password" className="block text-sm font-medium text-slate-400 mb-1.5">{t('resetPassword.newPassword')}</label>
                  <div className="relative">
                    <input
                      id="reset-password"
                      aria-describedby={password ? 'reset-password-rules' : undefined}
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full bg-slate-800/50 border border-slate-700/50 rounded-lg pl-10 pr-4 py-2.5 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500/50 transition-all"
                      placeholder={t('resetPassword.newPasswordPlaceholder')}
                    />
                    <Lock className="absolute left-3 top-3 text-slate-500" size={18} />
                  </div>
                  {password && (
                    <div id="reset-password-rules" aria-live="polite" className="mt-2 space-y-1">
                      {PASSWORD_RULES.map(rule => {
                        const passes = rule.test(password);
                        return (
                          <div key={rule.label} className="flex items-center gap-2 text-xs">
                            <CheckCircle2 size={14} className={passes ? 'text-emerald-400' : 'text-slate-600'} />
                            <span className={passes ? 'text-emerald-400' : 'text-slate-500'}>{rule.label}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="reset-confirm-password" className="block text-sm font-medium text-slate-400 mb-1.5">{t('resetPassword.confirmPassword')}</label>
                  <div className="relative">
                    <input
                      id="reset-confirm-password"
                      aria-invalid={passwordMismatch}
                      aria-describedby={passwordMismatch ? 'reset-password-mismatch' : undefined}
                      type="password"
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full bg-slate-800/50 border border-slate-700/50 rounded-lg pl-10 pr-4 py-2.5 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500/50 transition-all"
                      placeholder={t('resetPassword.confirmPasswordPlaceholder')}
                    />
                    <Lock className="absolute left-3 top-3 text-slate-500" size={18} />
                  </div>
                  {passwordMismatch && (
                    <p id="reset-password-mismatch" className="mt-1.5 text-xs text-red-400">{t('resetPassword.passwordMismatch')}</p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting || Boolean(blockedReason)}
                  aria-busy={isSubmitting}
                  aria-describedby={blockedReason ? 'reset-password-blocked' : undefined}
                  className="w-full bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-semibold py-2.5 rounded-lg transition-all flex items-center justify-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? (
                    <><Loader2 aria-hidden="true" className="animate-spin" size={20} />{t('resetPassword.submitting')}</>
                  ) : t('resetPassword.submit')}
                </button>
                {blockedReason && (
                  <p id="reset-password-blocked" className="text-center text-xs text-slate-400">{blockedReason}</p>
                )}
              </form>

              <div className="mt-6 text-center text-sm text-slate-500">
                <Link to="/login" className="text-emerald-400 hover:text-emerald-300 transition-colors flex items-center justify-center gap-1">
                  <ArrowLeft size={14} />
                  {t('resetPassword.backToSignIn')}
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default ResetPasswordPage;

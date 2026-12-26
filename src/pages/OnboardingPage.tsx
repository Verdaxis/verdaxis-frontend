import React, { useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLocation } from 'react-router-dom';
import { getAuthGeneration } from '../services/authToken';
import { onboardingDestination } from './onboardingReturn';
import { User, Briefcase, LayoutDashboard } from 'lucide-react';
import { API_URL } from '../services/config';
import { scheduleTutorial } from '../context/TutorialContext';
import { useNamespace } from '../hooks/useNamespace';
import { localizedAuthError } from './authApiError';

export const OnboardingPage: React.FC = () => {
    const { user, token } = useAuth();
    const { key, state } = useLocation();
    const visit = useRef(0);
    // A late save must not redirect a different member or a page the user has since opened.
    useLayoutEffect(() => () => { visit.current += 1; }, [key, user?.id, user?.organization_id]);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { t, ready } = useNamespace('auth');

    const [formData, setFormData] = useState({
        first_name: '',
        last_name: '',
        role: '' // 'BUYER' | 'SUPPLIER'
    });

    if (!ready) return null;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setIsLoading(true);

        if (!formData.role) {
            setError(t('onboarding.error.selectRole'));
            setIsLoading(false);
            return;
        }

        try {
            const submittedAt = visit.current;
            const generation = getAuthGeneration();
            const response = await fetch(`${API_URL}/auth/me`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(formData)
            });

            if (submittedAt !== visit.current || generation !== getAuthGeneration()) return;
            if (!response.ok) {
                const errData = await response.json().catch(() => null);
                setError(localizedAuthError(errData, t, 'onboarding.error.failed', 'onboarding failed'));
                return;
            }
            
            // A full reload fetches the new role and runs all route and Desk capability checks.
            const destination = onboardingDestination(user, state);
            if (destination === '/app') scheduleTutorial();
            window.location.replace(destination);
            
        } catch (err: unknown) {
            console.error("Onboarding error:", err);
            setError(t('onboarding.error.generic'));
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="min-h-screen bg-verdaxis-bg dark:bg-slate-900 flex items-center justify-center p-4">
            <div className="max-w-md w-full bg-verdaxis-card dark:bg-slate-800 rounded-xl shadow-2xl p-8 border border-verdaxis-border dark:border-slate-700">
                <div className="text-center mb-8">
                    <h1 className="text-3xl font-bold text-verdaxis-text dark:text-white mb-2">{t('onboarding.title')}</h1>
                    <p className="text-verdaxis-text-muted dark:text-slate-400">{t('onboarding.subtitle')}</p>
                </div>

                {error && (
                    <div role="alert" className="bg-red-500/10 border border-red-500/50 text-red-500 p-3 rounded-lg mb-6 text-sm">
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-6">
                    <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <label htmlFor="onboarding-first-name" className="text-sm font-medium text-verdaxis-text dark:text-slate-300">{t('onboarding.firstName')}</label>
                            <input
                                id="onboarding-first-name"
                                autoComplete="given-name"
                                type="text"
                                required
                                className="v-input py-2.5"
                                placeholder={t('onboarding.firstNamePlaceholder')}
                                value={formData.first_name}
                                onChange={e => setFormData({...formData, first_name: e.target.value})}
                            />
                        </div>
                        <div className="space-y-2">
                            <label htmlFor="onboarding-last-name" className="text-sm font-medium text-verdaxis-text dark:text-slate-300">{t('onboarding.lastName')}</label>
                            <input
                                id="onboarding-last-name"
                                autoComplete="family-name"
                                type="text"
                                required
                                className="v-input py-2.5"
                                placeholder={t('onboarding.lastNamePlaceholder')}
                                value={formData.last_name}
                                onChange={e => setFormData({...formData, last_name: e.target.value})}
                            />
                        </div>
                    </div>

                    <fieldset className="space-y-3">
                        <legend className="text-sm font-medium text-verdaxis-text dark:text-slate-300">{t('onboarding.selectRole')}</legend>
                        <div className="grid grid-cols-2 gap-4">
                            <button
                                type="button"
                                onClick={() => setFormData({...formData, role: 'BUYER'})}
                                aria-pressed={formData.role === 'BUYER'}
                                className={`p-4 rounded-xl border-2 transition-all flex flex-col items-center gap-3 ${
                                    formData.role === 'BUYER'
                                        ? 'border-blue-500 bg-blue-500/10 text-verdaxis-text dark:text-white'
                                        : 'border-verdaxis-border bg-verdaxis-input text-verdaxis-text-muted hover:border-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400'
                                }`}
                            >
                                <LayoutDashboard size={24} />
                                <span className="font-medium">{t('onboarding.roleBuyer')}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setFormData({...formData, role: 'SUPPLIER'})}
                                aria-pressed={formData.role === 'SUPPLIER'}
                                className={`p-4 rounded-xl border-2 transition-all flex flex-col items-center gap-3 ${
                                    formData.role === 'SUPPLIER'
                                        ? 'border-emerald-500 bg-emerald-500/10 text-verdaxis-text dark:text-white'
                                        : 'border-verdaxis-border bg-verdaxis-input text-verdaxis-text-muted hover:border-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400'
                                }`}
                            >
                                <Briefcase size={24} />
                                <span className="font-medium">{t('onboarding.roleSupplier')}</span>
                            </button>
                        </div>
                    </fieldset>

                    <button
                        type="submit"
                        disabled={isLoading}
                        className="v-btn-primary w-full py-3 disabled:opacity-50 disabled:cursor-not-allowed mt-8"
                    >
                        {isLoading ? t('onboarding.submitting') : t('onboarding.submit')}
                    </button>
                </form>
            </div>
        </div>
    );
};

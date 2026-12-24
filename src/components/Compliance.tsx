import React, { useState } from 'react';
import { ComplianceDashboard } from './compliance/ComplianceDashboard';
import { ComplianceTracing } from './compliance/ComplianceTracing';
import { ComplianceDataInput } from './compliance/ComplianceDataInput';
import { ComplianceLedgerModal } from './compliance/ComplianceLedgerModal';
import { InfoTip } from './ui/InfoTip';
import { useNamespace } from '../hooks/useNamespace';

type ComplianceTab = 'DASHBOARD' | 'TRACING' | 'DATA_INPUT';

export const Compliance: React.FC = () => {
    const { t, ready } = useNamespace('compliance');
    const [activeTab, setActiveTab] = useState<ComplianceTab>('DASHBOARD');
    const [isLedgerOpen, setIsLedgerOpen] = useState(false);

    if (!ready) return null;

    return (
        <div className="max-w-7xl mx-auto p-6 lg:p-10">
            <div className="mb-8 flex flex-col md:flex-row md:justify-between md:items-end gap-4">
                <div className="flex items-center gap-1">
                    <h1 className="text-3xl font-['Montserrat'] font-bold text-[#334155] dark:text-white">{t('title')}</h1>
                    <InfoTip about={t('title')}>{t('subtitle')}</InfoTip>
                </div>
                
                {/* Tab Switcher */}
                <div className="bg-white dark:bg-slate-800 p-1 rounded-lg border border-slate-200 dark:border-slate-700 flex">
                    <button 
                        onClick={() => setActiveTab('DASHBOARD')}
                        aria-pressed={activeTab === 'DASHBOARD'}
                        className={`px-4 py-2 rounded text-sm font-bold transition-all ${activeTab === 'DASHBOARD' ? 'bg-[#334155] dark:bg-slate-600 text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                    >
                        {t('tabs.dashboard')}
                    </button>
                    <button 
                        onClick={() => setActiveTab('TRACING')}
                        aria-pressed={activeTab === 'TRACING'}
                        className={`px-4 py-2 rounded text-sm font-bold transition-all ${activeTab === 'TRACING' ? 'bg-[#334155] dark:bg-slate-600 text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                    >
                        {t('tabs.fuelTracing')}
                    </button>
                    <button 
                        onClick={() => setActiveTab('DATA_INPUT')}
                        aria-pressed={activeTab === 'DATA_INPUT'}
                        className={`px-4 py-2 rounded text-sm font-bold transition-all ${activeTab === 'DATA_INPUT' ? 'bg-[#334155] dark:bg-slate-600 text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                    >
                        {t('tabs.dataInput')}
                    </button>
                </div>
            </div>

            {activeTab === 'DASHBOARD' && <ComplianceDashboard onOpenLedger={() => setIsLedgerOpen(true)} />}
            {activeTab === 'TRACING' && <ComplianceTracing />}
            {activeTab === 'DATA_INPUT' && <ComplianceDataInput />}

            {/* Ledger Modal */}
            {isLedgerOpen && <ComplianceLedgerModal onClose={() => setIsLedgerOpen(false)} />}
        </div>
    );
};

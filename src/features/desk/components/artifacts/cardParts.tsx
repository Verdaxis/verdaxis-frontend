import React from 'react';
import { FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import '../../../../components/motion/motion.css';
import type { MandateStatus, Provenance, ProposalStatus } from '../../api/deskTypes';
import './cardParts.css';

interface ArtifactFrameProps {
  title: string;
  titleId?: string;
  subtitle?: string;
  badge?: React.ReactNode;
  testId: string;
  className?: string;
  children: React.ReactNode;
}

/** The common frame of every artifact card in the Desk feed. */
export const ArtifactFrame: React.FC<ArtifactFrameProps> = ({ title, titleId, subtitle, badge, testId, className = '', children }) => (
  <section data-testid={testId} className={`desk-artifact ${className}`}>
    <header>
      {subtitle && <FileText aria-hidden="true" className="desk-artifact-icon" />}
      <div className="min-w-0 flex-1">
        <h3 id={titleId} className="font-semibold">{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {badge}
    </header>
    {children}
  </section>
);

const PROVENANCE_STYLES: Record<Provenance, string> = {
  LIVE: 'border-emerald-300 bg-emerald-50 text-emerald-800 '
    + 'dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-200',
  BENCHMARK: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-200',
  DEMO: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200',
  CALCULATED: 'border-violet-300 bg-violet-50 text-violet-800 '
    + 'dark:border-violet-700 dark:bg-violet-950 dark:text-violet-200',
};

/** Where a number came from: a live order, a benchmark, demo data or a calculation. */
export const ProvenanceBadge: React.FC<{ provenance: Provenance; atAlert?: boolean }> = ({ provenance, atAlert }) => {
  const { t } = useTranslation('desk');
  const historical = atAlert && provenance === 'LIVE';
  return (
    <span
      data-provenance={provenance}
      title={historical ? t('priceCheck.sourceHint') : t(`provenance.${provenance}.hint`)}
      className={`inline-flex shrink-0 items-center rounded border py-0.5 text-[10px] font-semibold
        ${historical ? 'px-1' : 'px-1.5 uppercase tracking-wide'} ${PROVENANCE_STYLES[provenance]}`}
    >
      {historical ? t('priceCheck.source') : t(`provenance.${provenance}.label`)}
    </span>
  );
};

type DeskStatus = ProposalStatus | MandateStatus | 'proposed' | 'unknown';

const STATUS_STYLES: Record<DeskStatus, string> = {
  unknown: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100',
  pending: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100',
  proposed: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100',
  confirmed: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100',
  auto_executed: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100',
  active: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-100',
  paused: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100',
  rejected: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100',
  revoked: 'bg-red-100 text-red-900 dark:bg-red-900/50 dark:text-red-100',
  expired: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100',
};

export const StatusBadge: React.FC<{ status: DeskStatus; label?: string }> = ({ status, label }) => {
  const { t } = useTranslation('desk');
  return (
    <span
      data-status={status}
      className={`desk-status-badge ${STATUS_STYLES[status]}`}
    >
      {label ?? t(`status.${status}`)}
    </span>
  );
};

export const SideBadge: React.FC<{ side: 'BID' | 'ASK' }> = ({ side }) => (
  <span
    className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-bold ${side === 'BID'
      ? 'bg-sky-100 text-sky-900 dark:bg-sky-900/60 dark:text-sky-100'
      : 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-100'}`}
  >
    {side}
  </span>
);

interface TermListProps {
  terms: Array<{ label: string; value: React.ReactNode }>;
}

/** Labels and exact values stay paired as the available width changes. */
export const TermList: React.FC<TermListProps> = ({ terms }) => (
  <dl className="desk-terms">
    {terms.map((term) => (
      <div key={term.label}>
        <dt>{term.label}</dt>
        <dd>{term.value}</dd>
      </div>
    ))}
  </dl>
);

export const tableClass = 'desk-artifact-table w-full border-collapse text-left';

export const headerCellClass = 'border-b border-slate-200 px-1.5 py-1 font-medium text-slate-500 '
  + 'dark:border-slate-700 dark:text-slate-400';

export const cellClass = 'border-b border-slate-100 px-1.5 py-1 align-top dark:border-slate-800';

export const numberCellClass = `${cellClass} text-right font-mono tabular-nums`;

export const primaryButtonClass = 'motion-press desk-action desk-action-primary';
export const secondaryButtonClass = 'motion-press desk-action desk-action-secondary';
export const dangerSecondaryButtonClass = `${secondaryButtonClass} desk-action-remove mr-auto`;
export const dangerButtonClass = 'motion-press desk-action bg-red-700 text-white hover:bg-red-800';

export const ErrorText: React.FC<{ message: string | null; id?: string }> = ({ message, id }) => (
  message ? <p id={id} role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">{message}</p> : null
);

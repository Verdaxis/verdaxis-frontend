import React from 'react';
import { useTranslation } from 'react-i18next';
import '../../../../components/motion/motion.css';
import type { MandateStatus, Provenance, ProposalStatus } from '../../api/deskTypes';

interface ArtifactFrameProps {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  testId: string;
  className?: string;
  children: React.ReactNode;
}

/** The common frame of every artifact card in the Desk feed. */
export const ArtifactFrame: React.FC<ArtifactFrameProps> = ({
  title,
  subtitle,
  badge,
  testId,
  className = '',
  children,
}) => (
  <section
    data-testid={testId}
    className={`w-full rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900 shadow-sm
      dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 ${className}`}
  >
    <header className="mb-2 flex items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="font-semibold leading-tight">{title}</h3>
        {subtitle && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>}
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
export const ProvenanceBadge: React.FC<{ provenance: Provenance }> = ({ provenance }) => {
  const { t } = useTranslation('desk');
  return (
    <span
      data-provenance={provenance}
      title={t(`provenance.${provenance}.hint`)}
      className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase
        tracking-wide ${PROVENANCE_STYLES[provenance]}`}
    >
      {t(`provenance.${provenance}.label`)}
    </span>
  );
};

type DeskStatus = ProposalStatus | MandateStatus | 'proposed';

const STATUS_STYLES: Record<DeskStatus, string> = {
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

export const StatusBadge: React.FC<{ status: DeskStatus }> = ({ status }) => {
  const { t } = useTranslation('desk');
  return (
    <span
      data-status={status}
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold
        ${STATUS_STYLES[status]}`}
    >
      {t(`status.${status}`)}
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

/** Label and value pairs, two columns wide on wider screens. */
export const TermList: React.FC<TermListProps> = ({ terms }) => (
  <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
    {terms.map((term) => (
      <div key={term.label} className="flex items-baseline justify-between gap-2">
        <dt className="text-xs text-slate-500 dark:text-slate-400">{term.label}</dt>
        <dd className="text-right font-mono text-xs tabular-nums">{term.value}</dd>
      </div>
    ))}
  </dl>
);

export const tableClass = 'w-full border-collapse text-left text-xs';

export const headerCellClass = 'border-b border-slate-200 px-1.5 py-1 font-medium text-slate-500 '
  + 'dark:border-slate-700 dark:text-slate-400';

export const cellClass = 'border-b border-slate-100 px-1.5 py-1 align-top dark:border-slate-800';

export const numberCellClass = `${cellClass} text-right font-mono tabular-nums`;

const buttonClass = 'motion-press inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm '
  + 'disabled:cursor-not-allowed disabled:opacity-50';

export const primaryButtonClass = `${buttonClass} bg-verdaxis font-semibold text-slate-950 hover:bg-verdaxis-hover`;

const outlineButtonClass = `${buttonClass} border border-slate-300 font-medium hover:bg-slate-100 dark:border-slate-600 `
  + 'dark:hover:bg-slate-800';

export const secondaryButtonClass = `${outlineButtonClass} text-slate-700 dark:text-slate-200`;

/** Opens the question before a destructive action. It stands at the left end of its row, away from the main button. */
export const dangerSecondaryButtonClass = `${outlineButtonClass} mr-auto text-red-700 dark:text-red-300`;

/** Runs the destructive action, in its dialog. */
export const dangerButtonClass = `${buttonClass} bg-red-600 font-semibold text-white hover:bg-red-700`;

export const ErrorText: React.FC<{ message: string | null; id?: string }> = ({ message, id }) => (
  message ? <p id={id} role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">{message}</p> : null
);

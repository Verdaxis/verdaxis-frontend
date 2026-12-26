import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { APPROVED_TRADING_PORTS } from '../../../../data';
import { positiveAmount } from '../../api/alertPrice';
import type { CompliantCostAssumptions } from '../../api/deskTypes';
import { compareDecimals } from '../../format';
import { useFieldProblem } from '../fieldProblem';
import { primaryButtonClass, secondaryButtonClass } from './cardParts';

export const isCostName = (name: string) => /^[\p{L}\p{M}\p{N} .’'()-]{1,100}$/u.test(name.trim());
export const isCostAmount = (value: string) => positiveAmount(value) && compareDecimals(value, '10000') !== 1;
export const costPort = (value: string) => APPROVED_TRADING_PORTS.find(port => port.toLowerCase() === value.toLowerCase());

const fields = [
  ['vessel_name', 'vessel'],
  ['from_port', 'from'],
  ['to_port', 'to'],
  ['ets_price_eur_per_tonne', 'etsPrice'],
  ['eur_to_usd', 'eurToUsd'],
] as const;

type Field = typeof fields[number][0];

function invalidField(draft: CompliantCostAssumptions): Field | null {
  if (draft.vessel_name && !isCostName(draft.vessel_name)) return 'vessel_name';
  if (!costPort(draft.from_port)) return 'from_port';
  if (!costPort(draft.to_port)) return 'to_port';
  if (!isCostAmount(draft.ets_price_eur_per_tonne)) return 'ets_price_eur_per_tonne';
  if (!isCostAmount(draft.eur_to_usd)) return 'eur_to_usd';
  return null;
}

/** Keep a refused recalculation editable and preserve the exact decimal text. */
export function CostAssumptions({ assumptions, sending, submit, cancel }: {
  assumptions: CompliantCostAssumptions;
  sending: boolean;
  submit: (next: CompliantCostAssumptions) => void;
  cancel: () => void;
}) {
  const { t } = useTranslation('desk');
  const [draft, setDraft] = useState(assumptions);
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<Field>();
  return (
    <form ref={formRef} data-desk-busy className="desk-cost-editor" onSubmit={event => {
      event.preventDefault();
      if (sending) return;
      const next = { ...draft };
      for (const [field] of fields) next[field] = draft[field]?.trim() ?? '';
      const field = invalidField(next);
      if (field) {
        setProblem({ field, key: field === 'eur_to_usd' ? 'compliant.errors.fx'
          : field === 'ets_price_eur_per_tonne' ? 'compliant.errors.ets'
          : field === 'vessel_name' ? 'compliant.errors.name' : 'compliant.errors.port' });
      } else submit(next);
    }}>
      {fields.map(([field, label]) => (
        <div key={field}>
          <label>
            {t(`compliant.assumptions.${label}`)}
            <input
              autoFocus={field === 'vessel_name'}
              inputMode={field === 'ets_price_eur_per_tonne' || field === 'eur_to_usd' ? 'decimal' : undefined}
              className="mt-1 block min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-600 dark:bg-slate-950"
              value={draft[field] ?? ''}
              disabled={sending}
              onChange={event => {
                setProblem(null);
                setDraft({ ...draft, [field]: event.target.value });
              }}
              {...invalidProps(field)}
            />
          </label>
          {problemText(field)}
        </div>
      ))}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButtonClass} disabled={sending} onClick={cancel}>
          {t('actions.cancel')}
        </button>
        <button type="submit" className={primaryButtonClass} disabled={sending}>
          {t('compliant.recalculate')}
        </button>
      </div>
    </form>
  );
}

import React from 'react';
import { FlaskConical } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** Marks invented data. It always stays visible, beside the heading of what it marks. One colour set: the ledger is white in both themes. */
export const DemoBadge: React.FC = () => {
    const { t } = useTranslation('compliance');
    return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900">
            <FlaskConical size={14} aria-hidden="true" /> {t('demo')}
        </span>
    );
};

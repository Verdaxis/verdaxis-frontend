import React from 'react';
import { FlaskConical } from 'lucide-react';

interface DemoBadgeProps {
    /** The translated words, from the namespace of the page that shows the badge. */
    children: React.ReactNode;
    /** For a row or a small tile, where the full badge does not fit. */
    small?: boolean;
}

/** Marks invented data. It always stays visible, beside what it marks. One colour set: the ledger is white in both themes. */
export const DemoBadge: React.FC<DemoBadgeProps> = ({ children, small = false }) => (
    <span className={`inline-flex shrink-0 items-center rounded-full bg-amber-100 font-bold text-amber-900 ${small ? 'px-1.5 py-0.5 text-[10px] leading-none' : 'gap-1 px-2.5 py-1 text-xs'}`}>
        {!small && <FlaskConical size={14} aria-hidden="true" />} {children}
    </span>
);

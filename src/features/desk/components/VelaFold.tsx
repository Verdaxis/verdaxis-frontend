import React from 'react';

/** The folded sail is decorative beside a visible Vela label. */
export const VelaFold: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} aria-hidden="true" focusable="false" viewBox="0 0 30 26" fill="none">
    <path d="M2 23C9.2 16 14.8 9.1 19.4 1.8c-.7 8.3-2.9 15-6 19.1-4.7.3-7.7.7-11.4 2.1Z"
      fill="var(--vela-fold-main, #4248A6)" />
    <path d="M15.3 20.7c3.6-4.8 5-10.1 5.6-16.6.7 6.9 3.2 11.3 7.8 15.1-5-1.2-9.6-.2-13.4 1.5Z"
      fill="var(--vela-fold-secondary, #29786e)" />
    <path d="M3.2 22.5C10.9 18.9 16.1 11.7 19.4 1.8" stroke="currentColor" strokeOpacity=".36" strokeWidth=".55" />
  </svg>
);

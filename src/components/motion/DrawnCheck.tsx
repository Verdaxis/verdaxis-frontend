import React from 'react';
import './motion.css';

/** A checkmark that draws itself once, for a result that succeeded. Same shape as the lucide icon. */
export const DrawnCheck: React.FC<{ size?: number; className?: string }> = ({ size = 32, className = '' }) => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={`motion-check ${className}`}
  >
    <circle cx="12" cy="12" r="10" pathLength={1} transform="rotate(-90 12 12)" />
    <path d="m9 12 2 2 4-4" pathLength={1} />
  </svg>
);

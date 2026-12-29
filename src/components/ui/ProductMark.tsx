import React, { useId } from 'react';

// Each product retains these three Verdaxis ribbons in the same order.
// Matched M + seven cubic segments let the browser interpolate the outlines.
const verdaxis = {
  blue: 'M6 7 C22 7 38 7 54 7 C57 7 58 9 56 12 C52 19 46 28 41 36 C39 39 35 36 37 33 C42 26 46 19 50 12 C35 12 21 12 6 12 C3 12 3 7 6 7Z',
  green: 'M37 17 C41 17 41 22 37 22 C30 22 21 22 13 22 C21 35 30 50 38 63 C40 66 36 69 34 66 C25 51 16 36 7 22 C5 19 7 17 10 17 C19 17 28 17 37 17Z',
  silver: 'M27 26 C31 32 37 42 41 48 C49 35 56 22 64 9 C66 5 71 8 68 12 C61 24 52 39 44 52 C42 55 40 55 38 52 C33 44 28 36 23 28 C21 25 25 23 27 26Z',
};

export type ProductLines = Record<keyof typeof verdaxis, string>;
const colors = ['blue', 'green', 'silver'] as const;
const tones = {
  blue: ['#498ecc', '#204b7d'],
  green: ['#719336', '#a7c95a'],
  silver: ['#e2edf6', '#94a9bd'],
};

export function ProductMark({ lines = verdaxis, className, children }: {
  lines?: ProductLines;
  className?: string;
  children?: React.ReactNode;
}) {
  const id = useId();
  return (
    <svg className={className} aria-hidden="true" focusable="false" width="34" height="34" viewBox="0 0 72 72">
      <defs>
        {colors.map(color => (
          <linearGradient key={color} id={id + color} x2="0" y2="1">
            <stop stopColor={tones[color][0]} />
            <stop offset="1" stopColor={tones[color][1]} />
          </linearGradient>
        ))}
      </defs>
      {colors.map(color => (
        <path key={color} fill={`url(#${id + color})`} d={lines[color]}
          style={{ '--brand-line': `path("${verdaxis[color]}")` } as React.CSSProperties} />
      ))}
      {children}
    </svg>
  );
}

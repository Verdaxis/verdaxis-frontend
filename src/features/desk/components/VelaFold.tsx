import React, { useId } from 'react';
import './VelaFold.css';

/**
 * The three Verdaxis ribbons, each with the sail that it becomes. Both outlines
 * of a line have the same commands (M and seven cubics), so CSS can morph them.
 */
const LINES = [
  {
    from: '#498ecc', to: '#204b7d',
    ribbon: 'M6 7 C22 7 38 7 54 7 C57 7 58 9 56 12 C52 19 46 28 41 36 C39 39 35 36 37 33 C42 26 46 19 50 12 C35 12 21 12 6 12 C3 12 3 7 6 7Z',
    sail: 'M29 3 C48 14 63 37 67 56 C68 60 66 62 62 62 C54 62 47 62 39 62 C39 62 39 62 39 62 C51 61 63 59 62 56 C57 36 45 16 29 3 C29 3 29 3 29 3Z',
  },
  {
    from: '#719336', to: '#a7c95a',
    ribbon: 'M37 17 C41 17 41 22 37 22 C30 22 21 22 13 22 C21 35 30 50 38 63 C40 66 36 69 34 66 C25 51 16 36 7 22 C5 19 7 17 10 17 C19 17 28 17 37 17Z',
    sail: 'M33 10 C36 14 38 19 38 25 C39 32 36 39 32 45 C26 54 16 60 10 66 C10 66 10 66 10 66 C18 55 24 48 30 35 C32 30 33 26 33.5 21 C34 17 34 13 33 10Z',
  },
  {
    from: '#e2edf6', to: '#94a9bd',
    ribbon: 'M27 26 C31 32 37 42 41 48 C49 35 56 22 64 9 C66 5 71 8 68 12 C61 24 52 39 44 52 C42 55 40 55 38 52 C33 44 28 36 23 28 C21 25 25 23 27 26Z',
    sail: 'M14 63 C28 54 39 55 43 47 C47 40 45 31 43 24 C43 24 43 24 43 24 C48 29 52 42 49 50 C48 53 46 54 42 55 C31 57 24 58 14 63 C14 63 14 63 14 63Z',
  },
];

/**
 * The Verdaxis mark, which becomes the Vela sails on a hovered launcher and
 * while Vela's voice plays. VelaFold.css decides when. The mark is decorative
 * beside a visible Vela label.
 */
export const VelaFold: React.FC<{ className?: string }> = ({ className = '' }) => {
  const id = useId();
  const fill = (index: number) => `url(#${id}${index})`;
  return (
    <svg className={`vela-mark ${className}`} aria-hidden="true" focusable="false" width="34" height="34" viewBox="0 0 72 72">
      <defs>
        {LINES.map(({ from, to }, index) => (
          <linearGradient key={from} id={id + index} x2="0" y2="1">
            <stop stopColor={from} />
            <stop offset="1" stopColor={to} />
          </linearGradient>
        ))}
      </defs>
      <g className="vela-mark__ribbons">
        {LINES.map(({ from, ribbon }, index) => <path key={from} fill={fill(index)} d={ribbon} />)}
      </g>
      <g className="vela-mark__sails">
        {LINES.map(({ from, ribbon, sail }, index) => (
          <path key={from} fill={fill(index)} d={sail}
            style={{ '--ribbon': `path("${ribbon}")`, '--sail': `path("${sail}")` } as React.CSSProperties} />
        ))}
      </g>
      <g className="vela-mark__wake">
        <path fill="#99b853" d="M5 69 Q20 62 39 67 Q53 71 63 69 Q55 73 39 70 Q19 65 5 69Z" />
        <path fill="#afc3d6" d="M4 70 Q18 61 38 65 Q56 69 67 65 Q58 72 38 67 Q20 64 4 70Z" />
      </g>
    </svg>
  );
};

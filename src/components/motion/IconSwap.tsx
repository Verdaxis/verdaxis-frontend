import React from 'react';
import './motion.css';

/** Two icons in one place. A change of `on` crossfades them with a blur. */
export const IconSwap: React.FC<{ on: boolean; whenOn: React.ReactNode; whenOff: React.ReactNode }> = ({
  on,
  whenOn,
  whenOff,
}) => (
  <span className="motion-swap" aria-hidden="true">
    <span data-shown={on}>{whenOn}</span>
    <span data-shown={!on}>{whenOff}</span>
  </span>
);

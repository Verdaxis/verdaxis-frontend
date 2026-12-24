import React from 'react';
import './motion.css';

/**
 * A formatted number whose digits roll to a new value. For counts and past
 * totals only: a live price or the terms of an order must never show a passing figure.
 */
export const Odometer: React.FC<{ value: string | number; className?: string }> = ({ value, className = '' }) => {
  const text = String(value);
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="motion-odometer">
        {[...text].map((character, index) => {
          // Counted from the end, so a digit keeps its reel when the number gets longer.
          const place = text.length - index;
          return /\d/.test(character) ? (
            <span key={`d${place}`} className="motion-odometer__digit">
              <span
                className="motion-odometer__reel"
                style={{ '--digit': character } as React.CSSProperties}
              />
            </span>
          ) : <span key={`m${place}`} className="motion-odometer__mark" data-mark={character} />;
        })}
      </span>
    </span>
  );
};

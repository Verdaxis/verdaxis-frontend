import React, { useState } from 'react';
import { DrawnCheck } from './DrawnCheck';
import './motion.css';

/**
 * A progress ring that closes into a checkmark. Set `done` only after the server confirmed.
 * Unmount it when the action fails or its outcome is unknown.
 */
export const RingCheck: React.FC<{ done: boolean; size?: number; className?: string }> = ({
  done,
  size = 16,
  className = '',
}) => {
  const [startedDone] = useState(done);
  const [turning, setTurning] = useState(true);
  // Without a ring to close, the whole checkmark draws itself.
  if (startedDone) return <DrawnCheck size={size} className={className} />;
  return (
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
      data-done={done || undefined}
      className={`motion-ring ${className}`}
    >
      <g
        className={turning ? 'motion-ring__turn' : undefined}
        // A full turn ends where it began, so the ring can stop there without a jump.
        onAnimationIteration={() => { if (done) setTurning(false); }}
      >
        <circle cx="12" cy="12" r="10" pathLength={1} transform="rotate(-90 12 12)" />
      </g>
      <path d="m9 12 2 2 4-4" pathLength={1} />
    </svg>
  );
};

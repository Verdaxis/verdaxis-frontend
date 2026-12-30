import React, { useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion } from './effects';
import './motion.css';

const TIMING = { duration: 200, easing: 'ease-out' };

/**
 * A short status whose old words blur into the new ones. The page text is the new
 * status at once; the old words are generated content that assistive technology skips.
 */
export const TextMorph: React.FC<{ text: string }> = ({ text }) => {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const shown = useRef(text);
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = text;
    const box = outer.current;
    const words = inner.current;
    if (before === text || !box || !words?.animate || prefersReducedMotion()) return undefined;
    box.dataset.before = before;
    const leave = box.animate(
      [{ opacity: 1, filter: 'blur(0)' }, { opacity: 0, filter: 'blur(4px)', transform: 'translateY(-0.3em)' }],
      { ...TIMING, pseudoElement: '::after' },
    );
    const enter = words.animate(
      [{ opacity: 0, filter: 'blur(4px)', transform: 'translateY(0.3em)' }, { opacity: 1, filter: 'blur(0)' }],
      TIMING,
    );
    leave.onfinish = () => { delete box.dataset.before; };
    return () => {
      leave.cancel();
      enter.cancel();
      delete box.dataset.before;
    };
  }, [text]);
  return (
    <span ref={outer} className="motion-morph">
      <span ref={inner}>{text}</span>
    </span>
  );
};

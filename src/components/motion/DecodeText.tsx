import React, { useEffect, useRef } from 'react';
import { prefersReducedMotion } from './effects';

const GLYPHS = 'ABCDEF0123456789';
const DECODE_MS = 520;

/** `text` with its first `settled` characters, and random ones after them. Separators keep their place. */
export const scramble = (text: string, settled: number, random: () => number = Math.random): string => (
  [...text].map((character, index) => (
    index < settled || !/[a-z0-9]/i.test(character) ? character : GLYPHS[Math.floor(random() * GLYPHS.length)]
  )).join('')
);

/** A reference, such as an order ID, that settles out of random characters once. The page text is always the real one. */
export const DecodeText: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || prefersReducedMotion()) return undefined;
    let frame = 0;
    const startedAt = performance.now();
    const step = (now: number) => {
      const progress = (now - startedAt) / DECODE_MS;
      if (progress >= 1) {
        delete element.dataset.scramble;
        return;
      }
      element.dataset.scramble = scramble(text, Math.floor(Math.max(progress, 0) * text.length));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      delete element.dataset.scramble;
    };
  }, [text]);
  return <span ref={ref} className={`motion-decode font-mono ${className}`}>{text}</span>;
};

import { flushSync } from 'react-dom';
import './motion.css';

const EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

export const prefersReducedMotion = (): boolean => (
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
);

/**
 * How far an element follows a drag of `distance` past its edge: less and less, and never `limit`.
 */
export const rubberBand = (distance: number, limit: number): number => (
  (distance * limit) / (Math.abs(distance) + limit)
);

/** Slides `elements` from where they were in `before` to where they are now. */
export function slideFrom(before: Map<Element, DOMRect>): void {
  if (prefersReducedMotion()) return;
  for (const [element, from] of before) {
    if (!element.isConnected || !element.animate) continue;
    const to = element.getBoundingClientRect();
    const x = from.left - to.left;
    const y = from.top - to.top;
    if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
    element.animate(
      [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }],
      { duration: 220, easing: EASE_OUT },
    );
  }
}

export const positionsOf = (elements: Iterable<Element>): Map<Element, DOMRect> => (
  new Map([...elements].map((element) => [element, element.getBoundingClientRect()]))
);

/**
 * Folds `element` away, then runs `commit`, and its siblings close the gap.
 * `commit` must remove the element from React state at once, so call this
 * after the server accepted the removal. It always runs, also without motion.
 */
export async function foldAway(element: Element | null | undefined, commit: () => void): Promise<void> {
  if (!element?.isConnected || !element.animate || prefersReducedMotion()) {
    commit();
    return;
  }
  const fold = element.animate(
    [
      { transform: 'none', transformOrigin: 'top', opacity: 1 },
      { transform: 'perspective(600px) rotateX(-70deg) scaleY(0.4)', transformOrigin: 'top', opacity: 0 },
    ],
    { duration: 180, easing: 'ease-in', fill: 'forwards' },
  );
  await fold.finished.catch(() => undefined);
  const siblings = [...(element.parentElement?.children ?? [])].filter((sibling) => sibling !== element);
  const before = positionsOf(siblings);
  flushSync(commit);
  // An element that is still here was not removed after all, so it must show again.
  fold.cancel();
  slideFrom(before);
}

/**
 * Runs `apply`, which changes the theme, and reveals the result as a circle
 * that grows from `origin`. Without support or with reduced motion it only applies.
 */
export function wipeTheme(apply: () => void, origin: { x: number; y: number }): void {
  if (!document.startViewTransition || prefersReducedMotion()) {
    apply();
    return;
  }
  const root = document.documentElement;
  root.classList.add('motion-theme-wipe');
  const transition = document.startViewTransition(() => flushSync(apply));
  const { x, y } = origin;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  transition.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 420, easing: 'ease-in-out', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => undefined);
  transition.finished.catch(() => undefined).finally(() => root.classList.remove('motion-theme-wipe'));
}

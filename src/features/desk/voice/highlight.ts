/** How long the highlight waits for a lazily loaded page to show its target. */
const TARGET_WAIT_MS = 4000;
const TARGET_POLL_MS = 100;
const HIGHLIGHT_MS = 2600;

const prefersReducedMotion = () => (
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
);

/**
 * Outlines the element of `selector` for a moment, once it is on the page. It
 * uses an animation, so it changes no class or style that React owns, and it
 * neither scrolls nor moves the focus. Returns a function that stops it.
 */
export function highlightTarget(selector: string): () => void {
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let animation: Animation | undefined;
  const look = () => {
    const target = document.querySelector<HTMLElement>(selector);
    if (target && target.getClientRects().length > 0) {
      const on = { outline: '3px solid #8d94fa', outlineOffset: '-3px' };
      const off = { outline: '3px solid transparent', outlineOffset: '-3px' };
      const frames = prefersReducedMotion() ? [on, on] : [off, on, off, on, on, off];
      animation = target.animate?.(frames, { duration: HIGHLIGHT_MS, easing: 'ease-in-out' });
      return;
    }
    if (Date.now() - startedAt < TARGET_WAIT_MS) timer = setTimeout(look, TARGET_POLL_MS);
  };
  timer = setTimeout(look, TARGET_POLL_MS);
  return () => {
    clearTimeout(timer);
    animation?.cancel();
  };
}

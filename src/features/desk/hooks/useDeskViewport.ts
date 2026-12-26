import { useLayoutEffect, useRef, type RefObject } from 'react';

function acceptsTyping(element: Element | null) {
  return (element instanceof HTMLTextAreaElement
    || (element instanceof HTMLInputElement && /^(text|search|tel|url|email|password|number)$/.test(element.type)))
    && !element.disabled && !element.readOnly && element.inputMode !== 'none';
}

/**
 * A phone keyboard can cover part of 100dvh without resizing the layout
 * viewport. Keep only the focused Desk shell aligned with the visible area.
 * Browsers that resize the layout already get the right size from CSS.
 */
export function useDeskViewport(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    let adjusted: HTMLDivElement | null = null;
    let editor: Element | null = null;
    const clear = () => {
      if (!adjusted) return;
      adjusted.removeAttribute('data-keyboard');
      adjusted.style.removeProperty('--desk-visible-height');
      adjusted.style.removeProperty('--desk-visible-top');
      adjusted = null;
      editor = null;
    };

    const update = () => {
      // The shell ref is absent until capabilities and translations have loaded.
      const shell = ref.current;
      if (adjusted !== shell) clear();
      if (!shell) return;
      const field = document.activeElement;
      const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
      // Ignore fractional rounding, browser toolbars and pinch zoom.
      if (Math.abs(viewport.scale - 1) > 0.01 || viewport.height <= 0 || layoutHeight - viewport.height < 96) {
        clear();
        return;
      }
      // Tapping Send moves focus to the button (or the body in Safari)
      // before click. Keep it in place until the keyboard retreats, the
      // editor leaves the screen, or focus moves outside Desk.
      if (shell.contains(field) && acceptsTyping(field)) editor = field;
      else if (!shell.contains(editor) || (field !== document.body && !shell.contains(field))) {
        clear();
        return;
      }
      adjusted = shell;
      shell.style.setProperty('--desk-visible-height', `${viewport.height}px`);
      shell.style.setProperty('--desk-visible-top', `${Math.max(0, viewport.offsetTop)}px`);
      shell.dataset.keyboard = 'true';
    };

    document.addEventListener('focusin', update);
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    update();
    return () => {
      document.removeEventListener('focusin', update);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      clear();
    };
  }, []);

  return ref;
}

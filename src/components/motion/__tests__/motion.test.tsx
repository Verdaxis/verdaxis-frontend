import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DecodeText, scramble } from '../DecodeText';
import { foldAway, rubberBand, wipeTheme } from '../effects';
import { IconSwap } from '../IconSwap';
import { Odometer } from '../Odometer';
import { RingCheck } from '../RingCheck';
import { TextMorph } from '../TextMorph';

const { matchMedia } = window;
const reduceMotion = () => {
  window.matchMedia = (query) => ({ matches: query.includes('reduce'), media: query }) as MediaQueryList;
};

afterEach(() => {
  window.matchMedia = matchMedia;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  Reflect.deleteProperty(Element.prototype, 'animate');
  Reflect.deleteProperty(document, 'startViewTransition');
});

describe('rubberBand', () => {
  it('follows a small drag, resists a long one and never passes the limit', () => {
    expect(rubberBand(0, 40)).toBe(0);
    expect(rubberBand(4, 40)).toBeGreaterThan(3);
    expect(rubberBand(1000, 40)).toBeLessThan(40);
    expect(rubberBand(-1000, 40)).toBeGreaterThan(-40);
  });
});

describe('foldAway', () => {
  const animate = (finished: Promise<unknown>) => {
    const cancel = vi.fn();
    const spy = vi.fn(() => ({ finished, cancel }));
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: spy });
    return { spy, cancel };
  };

  it('removes after the fold, and shows the element again when it stays', async () => {
    document.body.innerHTML = '<ul><li id="a"></li><li id="b"></li></ul>';
    let finish!: () => void;
    const { cancel } = animate(new Promise<void>((resolve) => { finish = resolve; }));
    const commit = vi.fn();
    const done = foldAway(document.getElementById('a'), commit);
    expect(commit).not.toHaveBeenCalled();
    finish();
    await done;
    expect(commit).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  });

  it('removes at once without support, without the element and with reduced motion', () => {
    const commit = vi.fn();
    document.body.innerHTML = '<p id="a"></p>';
    void foldAway(document.getElementById('a'), commit);
    void foldAway(null, commit);
    const { spy } = animate(Promise.resolve());
    reduceMotion();
    void foldAway(document.getElementById('a'), commit);
    expect(commit).toHaveBeenCalledTimes(3);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('wipeTheme', () => {
  it('applies the theme at once without support or with reduced motion', () => {
    const apply = vi.fn();
    wipeTheme(apply, { x: 0, y: 0 });
    const start = vi.fn();
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start });
    reduceMotion();
    wipeTheme(apply, { x: 0, y: 0 });
    expect(apply).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
  });

  it('applies the theme also when the browser skips the transition', async () => {
    const apply = vi.fn();
    const skipped = Promise.reject(new DOMException('skipped', 'AbortError'));
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: (update: () => void) => {
        update();
        return { ready: skipped, finished: Promise.resolve() };
      },
    });
    wipeTheme(apply, { x: 10, y: 10 });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(document.documentElement.classList.contains('motion-theme-wipe')).toBe(false);
  });
});

describe('text and number effects', () => {
  it('keep the real value as the only text on the page', () => {
    const { container, rerender } = render(<Odometer value="$1,204" />);
    expect(container.textContent).toBe('$1,204');
    rerender(<Odometer value="$99" />);
    expect(container.textContent).toBe('$99');
    rerender(<DecodeText text="ord-7f3a" />);
    expect(container.textContent).toBe('ord-7f3a');
  });

  it('scramble settles from the left and keeps separators', () => {
    expect(scramble('ord-7f3a', 8, () => 0)).toBe('ord-7f3a');
    expect(scramble('ord-7f3a', 3, () => 0)).toBe('ord-AAAA');
  });

  it('hides the icon that does not apply', () => {
    const { container } = render(<IconSwap on whenOn={<i id="on" />} whenOff={<i id="off" />} />);
    expect(container.querySelector('#on')?.parentElement?.dataset.shown).toBe('true');
    expect(container.querySelector('#off')?.parentElement?.dataset.shown).toBe('false');
  });
});

describe('RingCheck', () => {
  it('keeps one ring from progress to result, and stops it only at the end of a turn', () => {
    const { container, rerender } = render(<RingCheck done={false} />);
    const ring = container.querySelector('.motion-ring')!;
    expect(ring.hasAttribute('data-done')).toBe(false);
    fireEvent.animationIteration(ring.querySelector('g')!);
    expect(ring.querySelector('.motion-ring__turn')).toBeTruthy();

    rerender(<RingCheck done />);
    expect(container.querySelector('.motion-ring')).toBe(ring);
    expect(ring.hasAttribute('data-done')).toBe(true);
    expect(ring.querySelector('.motion-ring__turn')).toBeTruthy();
    fireEvent.animationIteration(ring.querySelector('g')!);
    expect(ring.querySelector('.motion-ring__turn')).toBeNull();
  });

  it('draws the whole checkmark when no ring came before it', () => {
    const { container } = render(<RingCheck done />);
    expect(container.querySelector('.motion-check')).toBeTruthy();
    expect(container.querySelector('.motion-ring')).toBeNull();
  });
});

describe('TextMorph', () => {
  const animate = () => {
    const animations: { cancel: ReturnType<typeof vi.fn>; onfinish?: () => void }[] = [];
    const spy = vi.fn(() => {
      const animation = { cancel: vi.fn() };
      animations.push(animation);
      return animation;
    });
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: spy });
    return { spy, animations };
  };

  it('has only the new words as page text, and drops the old ones at the end', () => {
    const { spy, animations } = animate();
    const { container, rerender } = render(<TextMorph text="Listening" />);
    rerender(<TextMorph text="Listening" />);
    expect(spy).not.toHaveBeenCalled();
    rerender(<TextMorph text="Working" />);
    const box = container.querySelector<HTMLElement>('.motion-morph')!;
    expect(container.textContent).toBe('Working');
    expect(box.dataset.before).toBe('Listening');
    animations[0].onfinish?.();
    expect(box.dataset.before).toBeUndefined();
  });

  it('starts again from the latest words when the status changes during a morph', () => {
    const { animations } = animate();
    const { container, rerender } = render(<TextMorph text="Listening" />);
    rerender(<TextMorph text="Working" />);
    rerender(<TextMorph text="Speaking" />);
    expect(animations[0].cancel).toHaveBeenCalled();
    expect(animations[1].cancel).toHaveBeenCalled();
    expect(container.querySelector<HTMLElement>('.motion-morph')!.dataset.before).toBe('Working');
  });

  it('only changes the words with reduced motion', () => {
    const { spy } = animate();
    reduceMotion();
    const { container, rerender } = render(<TextMorph text="Listening" />);
    rerender(<TextMorph text="Working" />);
    expect(container.textContent).toBe('Working');
    expect(spy).not.toHaveBeenCalled();
  });
});

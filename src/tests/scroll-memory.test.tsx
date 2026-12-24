import React, { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { useEntryState, useScrollMemory } from '../hooks/useScrollMemory';

const Page: React.FC = () => {
  const [skip, setSkip] = useEntryState('list', 0);
  return <button type="button" onClick={() => setSkip(skip + 25)}>{`skip ${skip}`}</button>;
};

// Every test has its own first entry, as every visit to the site does.
let visit = 0;

const setup = () => {
  visit += 1;
  const list = `/list-${visit}`;
  const Shell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const ref = useRef<HTMLDivElement>(null);
    useScrollMemory(ref, 'test');
    return <div ref={ref} data-testid="scroller">{children}</div>;
  };
  const App: React.FC = () => <Shell><Page key={useLocation().pathname} /></Shell>;
  const router = createMemoryRouter([{ path: '*', Component: App }], { initialEntries: [list] });
  render(<RouterProvider router={router} />);
  const scroller = screen.getByTestId('scroller');
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    fireEvent.scroll(scroller);
  };
  const go = (to: string | number, options?: object) => act(async () => {
    await (typeof to === 'number' ? router.navigate(to) : router.navigate(to, options));
  });
  return { scroller, scrollTo, go, list };
};

describe('useScrollMemory', () => {
  it('starts a new page at the top and returns to the old place on Back and Forward', async () => {
    const { scroller, scrollTo, go } = setup();
    scrollTo(700);
    await go('/detail');
    expect(scroller.scrollTop).toBe(0);
    scrollTo(120);
    await go(-1);
    expect(scroller.scrollTop).toBe(700);
    await go(1);
    expect(scroller.scrollTop).toBe(120);
  });

  it('leaves the place alone when only the query changes or the state asks for it', async () => {
    const { scroller, scrollTo, go, list } = setup();
    scrollTo(300);
    await go(`${list}?tab=alerts`, { replace: true });
    expect(scroller.scrollTop).toBe(300);
    await go('/other', { state: { keepScroll: true } });
    expect(scroller.scrollTop).toBe(300);
  });

  it('goes on restoring while content arrives, and stops when the user moves', async () => {
    const { scroller, scrollTo, go } = setup();
    scrollTo(500);
    await go('/detail');
    await go(-1);
    // A shorter page pushes the place up until its content is there.
    scroller.scrollTop = 40;
    fireEvent.scroll(scroller);
    await act(async () => { scroller.append(document.createElement('p')); });
    expect(scroller.scrollTop).toBe(500);
    fireEvent.wheel(scroller);
    scroller.scrollTop = 40;
    await act(async () => { scroller.append(document.createElement('p')); });
    expect(scroller.scrollTop).toBe(40);
  });

  it('brings the page of a list back on Back, but not on a new visit', async () => {
    const { go, list } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'skip 0' }));
    await go('/detail');
    expect(screen.getByRole('button').textContent).toBe('skip 0');
    await go(-1);
    expect(screen.getByRole('button').textContent).toBe('skip 25');
    await go(list);
    await go('/detail');
    await go(list);
    expect(screen.getByRole('button').textContent).toBe('skip 0');
  });
});

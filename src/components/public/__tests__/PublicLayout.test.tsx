import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom';
import { PublicLayout } from '../PublicLayout';

const renderWithRouter = (route = '/') => {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<div>Page Content</div>} />
          <Route path="custom" element={<div>My Custom Page Content</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
};

describe('PublicLayout', () => {
  it('offers a skip link before navigation and focuses main content on activation', () => {
    const { container } = renderWithRouter();
    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    const main = screen.getByRole('main');
    expect(container.querySelector('a[href], button, [tabindex="0"]')).toBe(skipLink);
    expect(skipLink.getAttribute('href')).toBe(`#${main.id}`);
    expect(main.tabIndex).toBe(-1);

    skipLink.focus();
    fireEvent.click(skipLink);
    expect(document.activeElement).toBe(main);
  });

  it('renders navigation with Verdaxis brand logo', () => {
    renderWithRouter('/');
    const logos = screen.getAllByRole('img', { name: 'Verdaxis' });
    expect(logos.length).toBeGreaterThanOrEqual(1);
  });

  it('renders key nav links', () => {
    renderWithRouter('/');
    // Some links appear in both nav and footer, so use getAllByText
    expect(screen.getAllByText('How It Works').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Fuels').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Compliance').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Education').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Roadmap').length).toBeGreaterThanOrEqual(1);
  });

  it.each([
    ['Solutions', 'For Producers'],
    ['Fuels', 'Maritime'],
    ['Tools', 'Energy Calculator'],
  ])('opens %s on activation and restores trigger focus on Escape', (name, firstLink) => {
    const { container } = renderWithRouter();
    const nav = within(container.querySelector('nav')!);
    const trigger = nav.getAllByRole('button', { name })[0];
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(nav.queryByRole('link', { name: firstLink })).toBeNull();

    trigger.focus();
    // Native buttons dispatch click for Enter and Space as well as pointer activation.
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const link = nav.getByRole('link', { name: firstLink });
    const panel = document.getElementById(trigger.getAttribute('aria-controls')!);
    expect(panel?.contains(link)).toBe(true);
    expect(trigger.nextElementSibling).toBe(panel);

    link.focus();
    fireEvent.keyDown(link, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(nav.queryByRole('link', { name: firstLink })).toBeNull();
  });

  it('keeps hovered links open while they have keyboard focus', () => {
    const { container } = renderWithRouter();
    const nav = within(container.querySelector('nav')!);
    const trigger = nav.getAllByRole('button', { name: 'Solutions' })[0];
    fireEvent.mouseEnter(trigger);
    const link = nav.getByRole('link', { name: 'For Producers' });
    link.focus();
    fireEvent.mouseLeave(link);
    expect(document.activeElement).toBe(link);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const fuels = nav.getAllByRole('button', { name: 'Fuels' })[0];
    fireEvent.mouseEnter(fuels);
    expect(document.activeElement).toBe(link);
    fireEvent.focusOut(link, { relatedTarget: fuels });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('marks the current page in the desktop and mobile menus', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/en/fuels/aviation']}>
        <Routes><Route path="/:lang/fuels/:sector" element={<PublicLayout />} /></Routes>
      </MemoryRouter>,
    );
    const nav = within(container.querySelector('nav')!);
    expect(nav.getByRole('button', { name: 'Fuels' }).getAttribute('aria-current')).toBe('true');
    expect(nav.getByRole('button', { name: 'Solutions' }).hasAttribute('aria-current')).toBe(false);
    const menu = container.querySelector('.public-nav-hamburger')!;
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    const group = nav.getAllByRole('button', { name: 'Fuels' }).at(-1)!;
    fireEvent.click(group);
    expect(group.getAttribute('aria-expanded')).toBe('true');
    const mobile = within(container.querySelector<HTMLElement>('.public-nav-mobile-menu')!);
    expect(mobile.getByRole('link', { name: 'Aviation' }).getAttribute('aria-current')).toBe('page');
    expect(mobile.getByRole('link', { name: 'Maritime' }).hasAttribute('aria-current')).toBe(false);
  });

  it('renders footer with copyright', () => {
    renderWithRouter('/');
    const currentYear = new Date().getFullYear();
    expect(screen.getByText(new RegExp(`${currentYear}.*Verdaxis`))).toBeTruthy();
  });

  it('renders the confirmed public contact details and privacy controls', async () => {
    renderWithRouter('/');

    expect((await screen.findByRole('link', { name: 'info@verdaxis.exchange' })).getAttribute('href')).toBe('mailto:info@verdaxis.exchange');
    expect(screen.getByText('71 Ayer Rajah Crescent,')).toBeTruthy();
    expect(screen.getByText('#02-15, Singapore 139951')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cookie settings' })).toBeTruthy();
  });

  it('renders "Sign In" link', () => {
    renderWithRouter('/');
    const signIn = screen.getByText('Sign In');
    expect(signIn).toBeTruthy();
    expect(signIn.closest('a')?.getAttribute('href')).toBe('https://app.verdaxis.exchange/login?lang=en');
  });

  it('renders outlet content', () => {
    renderWithRouter('/custom');
    expect(screen.getByText('My Custom Page Content')).toBeTruthy();
  });

  it('cancels its smooth-scroll animation frame on cleanup', async () => {
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(42);
    const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);

    const view = renderWithRouter('/');
    await act(() => vi.dynamicImportSettled());
    expect(requestFrame).toHaveBeenCalled();
    view.unmount();
    expect(cancelFrame).toHaveBeenCalledWith(42);

    requestFrame.mockRestore();
    cancelFrame.mockRestore();
  });

  it('does not start smooth scrolling when reduced motion is requested', () => {
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame');

    const view = renderWithRouter('/');
    expect(requestFrame).not.toHaveBeenCalled();
    view.unmount();
    expect(document.body.style.overflow).toBe('');

    matchMedia.mockRestore();
    requestFrame.mockRestore();
  });
});

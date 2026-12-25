import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '../theme-provider';
import { AppShell } from './AppShell';

describe('AppShell', () => {
  const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');

  afterEach(() => {
    if (originalVisualViewport) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewport);
    } else {
      // @ts-expect-error cleanup test property
      delete window.visualViewport;
    }
  });

  it('uses consistent tab labels (Today, Notes, Community, More) and keeps 1-tap New in simple mode without abbreviations', async () => {
    const user = userEvent.setup();
    const setActiveTab = vi.fn();
    render(
      <ThemeProvider defaultTheme="light">
        <AppShell activeTab="home" setActiveTab={setActiveTab} advancedViews={false}>
          <div>Main Child</div>
        </AppShell>
      </ThemeProvider>,
    );

    expect(screen.getByText('Main Child')).toBeInTheDocument();
    // No truncated abbreviations
    expect(screen.queryByText('Comm.')).not.toBeInTheDocument();
    expect(screen.queryByText('Stats')).not.toBeInTheDocument();

    const desktopNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    const mobileNav = screen.getByRole('navigation', { name: 'Mobile navigation' });

    // Simple mode hides Explore/Insights tabs from desktop top nav (under More instead)
    expect(within(desktopNav).queryByRole('button', { name: /Explore/i })).not.toBeInTheDocument();
    expect(within(desktopNav).queryByRole('button', { name: /Insights/i })).not.toBeInTheDocument();

    // Mobile bar has exact 5 slots: Today | Notes | New | Community | More
    const mobileButtons = within(mobileNav).getAllByRole('button');
    expect(mobileButtons).toHaveLength(5);
    expect(mobileButtons.map((b) => b.textContent?.trim())).toEqual([
      'Today',
      'Notes',
      'New',
      'Community',
      'More',
    ]);

    await user.click(within(desktopNav).getByRole('button', { name: 'Today' }));
    expect(setActiveTab).toHaveBeenCalledWith('plan');

    await user.click(within(desktopNav).getByRole('button', { name: 'Notes' }));
    expect(setActiveTab).toHaveBeenCalledWith('home');

    await user.click(within(desktopNav).getByRole('button', { name: 'Community' }));
    expect(setActiveTab).toHaveBeenCalledWith('community');

    await user.click(within(desktopNav).getByRole('button', { name: 'More' }));
    expect(setActiveTab).toHaveBeenCalledWith('more');

    await user.click(within(desktopNav).getByRole('button', { name: 'New note' }));
    expect(setActiveTab).toHaveBeenCalledWith('write');
  });

  it('surfaces Explore and Insights tabs on desktop when advancedViews is enabled', async () => {
    const user = userEvent.setup();
    const setActiveTab = vi.fn();
    render(
      <ThemeProvider defaultTheme="light">
        <AppShell activeTab="plan" setActiveTab={setActiveTab} advancedViews={true}>
          <div />
        </AppShell>
      </ThemeProvider>,
    );

    const desktopNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    await user.click(within(desktopNav).getByRole('button', { name: 'Explore' }));
    expect(setActiveTab).toHaveBeenCalledWith('graph');

    await user.click(within(desktopNav).getByRole('button', { name: 'Insights' }));
    expect(setActiveTab).toHaveBeenCalledWith('insights');
  });

  it('toggles theme between light and dark', async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider defaultTheme="light">
        <AppShell>
          <div />
        </AppShell>
      </ThemeProvider>,
    );

    const toggle = screen.getByTitle('Toggle Theme');
    expect(toggle).toHaveTextContent('☀️');

    await user.click(toggle);
    expect(toggle).toHaveTextContent('🌙');

    await user.click(toggle);
    expect(toggle).toHaveTextContent('☀️');
  });

  it('hides mobile bottom nav and removes bottom padding when an input is focused', () => {
    vi.useFakeTimers();
    const { container } = render(
      <ThemeProvider defaultTheme="light">
        <AppShell activeTab="write">
          <input aria-label="Sermon input" />
        </AppShell>
      </ThemeProvider>,
    );

    const input = screen.getByLabelText('Sermon input');
    const main = container.querySelector('main')!;
    expect(main.className).toContain('pb-20');

    act(() => {
      input.focus();
      fireEvent.focusIn(input);
    });
    expect(main.className).toContain('pb-0');

    act(() => {
      input.blur();
      fireEvent.focusOut(input);
      vi.advanceTimersByTime(150);
    });
    expect(main.className).toContain('pb-20');
  });

  it('marks keyboard visible when visualViewport shrinks below 85% of innerHeight', () => {
    const listeners: Record<string, () => void> = {};
    const vv = {
      height: 800,
      addEventListener: vi.fn((ev: string, fn: () => void) => {
        listeners[ev] = fn;
      }),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    const { container, unmount } = render(
      <ThemeProvider defaultTheme="light">
        <AppShell>
          <div />
        </AppShell>
      </ThemeProvider>,
    );

    const main = container.querySelector('main')!;
    expect(main.className).toContain('pb-20');

    act(() => {
      vv.height = 500;
      listeners.resize();
    });
    expect(main.className).toContain('pb-0');

    unmount();
    expect(vv.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
  });

  it('uses full-width main container without max-w constraint on all tabs', () => {
    for (const tab of ['plan', 'home', 'community', 'insights', 'graph', 'more', 'settings']) {
      const { container, unmount } = render(
        <ThemeProvider defaultTheme="light">
          <AppShell activeTab={tab}>
            <div />
          </AppShell>
        </ThemeProvider>,
      );
      const mainClass = container.querySelector('main')!.className;
      expect(mainClass).toContain('w-full');
      expect(mainClass).not.toContain('max-w-');
      unmount();
    }
  });

  it('hides global header and removes bottom nav padding when hideHeader is enabled for focus mode', () => {
    const { container, rerender } = render(
      <ThemeProvider defaultTheme="light">
        <AppShell activeTab="write" hideHeader={false}>
          <div>Editor</div>
        </AppShell>
      </ThemeProvider>,
    );
    expect(screen.getByTestId('app-shell-header')).toBeInTheDocument();
    expect(container.querySelector('main')!.className).toContain('pb-20');

    rerender(
      <ThemeProvider defaultTheme="light">
        <AppShell activeTab="write" hideHeader={true}>
          <div>Editor</div>
        </AppShell>
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('app-shell-header')).not.toBeInTheDocument();
    expect(container.querySelector('main')!.className).toContain('pb-0');
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' }).className).toContain(
      'translate-y-full',
    );
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PwaUpdateBanner } from './PwaUpdateBanner';
import {
  initPwaUpdates,
  resetPwaUpdatesForTests,
  type RegisterSWCallbackOptions,
} from '../../lib/pwaUpdates';

describe('PwaUpdateBanner', () => {
  afterEach(() => {
    resetPwaUpdatesForTests();
  });

  it('renders nothing until an update is ready, then shows Update now and Later and supports session snooze', async () => {
    const user = userEvent.setup();
    let capturedOpts: RegisterSWCallbackOptions | undefined;
    initPwaUpdates((opts) => {
      capturedOpts = opts;
      return vi.fn().mockResolvedValue(undefined);
    });

    render(<PwaUpdateBanner />);
    expect(screen.queryByTestId('pwa-update-banner')).not.toBeInTheDocument();

    act(() => {
      capturedOpts?.onNeedRefresh?.();
    });

    const banner = screen.getByTestId('pwa-update-banner');
    expect(banner).toHaveTextContent('A new version of SanctuaryNotes is ready.');
    expect(screen.getByTestId('pwa-update-now-btn')).toHaveTextContent('Update now');
    expect(screen.getByTestId('pwa-update-later-btn')).toHaveTextContent('Later');

    // Later snoozes for this session
    await user.click(screen.getByTestId('pwa-update-later-btn'));
    expect(screen.queryByTestId('pwa-update-banner')).not.toBeInTheDocument();
  });

  it('defers banner while defer=true (e.g. open/dirty editor) and reveals immediately when defer becomes false', () => {
    let capturedOpts: RegisterSWCallbackOptions | undefined;
    initPwaUpdates((opts) => {
      capturedOpts = opts;
      return vi.fn().mockResolvedValue(undefined);
    });

    const { rerender } = render(<PwaUpdateBanner defer={true} />);
    act(() => {
      capturedOpts?.onNeedRefresh?.();
    });
    expect(screen.queryByTestId('pwa-update-banner')).not.toBeInTheDocument();

    rerender(<PwaUpdateBanner defer={false} />);
    expect(screen.getByTestId('pwa-update-banner')).toBeInTheDocument();
  });

  it('triggers skipWaiting and reloads once when Update now is clicked', async () => {
    const user = userEvent.setup();
    const reload = vi.fn();
    const updateSW = vi.fn().mockResolvedValue(undefined);
    let capturedOpts: RegisterSWCallbackOptions | undefined;

    initPwaUpdates(
      (opts) => {
        capturedOpts = opts;
        return updateSW;
      },
      {
        reload,
        nav: {
          onLine: true,
          serviceWorker: {
            controller: {} as ServiceWorker,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          },
        } as unknown as Navigator,
      },
    );

    render(<PwaUpdateBanner />);
    act(() => {
      capturedOpts?.onNeedRefresh?.();
    });

    await user.click(screen.getByTestId('pwa-update-now-btn'));
    expect(updateSW).toHaveBeenCalledWith(true);

    act(() => {
      capturedOpts?.onNeedReload?.();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

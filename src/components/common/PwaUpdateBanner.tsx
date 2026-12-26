import { RefreshCw } from 'lucide-react';
import { usePwaUpdate } from '../../lib/pwaUpdates';

export function PwaUpdateBanner({ defer = false }: { defer?: boolean }) {
  const { updateAvailable, dismissedForSession, isUpdating, applyUpdate, dismissForSession } =
    usePwaUpdate();

  if (!updateAvailable || dismissedForSession || defer) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-update-banner"
      className="shrink-0 w-full border-b border-primary/20 bg-primary/10 px-4 py-2 text-xs text-foreground"
    >
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <RefreshCw
            className={`w-3.5 h-3.5 text-primary shrink-0 ${isUpdating ? 'animate-spin' : ''}`}
          />
          <p className="font-medium leading-snug">
            A new version of SanctuaryNotes is ready.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="pwa-update-now-btn"
            disabled={isUpdating}
            onClick={() => {
              void applyUpdate();
            }}
            className="px-2.5 py-1 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90 disabled:opacity-60 transition-colors"
          >
            {isUpdating ? 'Updating...' : 'Update now'}
          </button>
          <button
            type="button"
            data-testid="pwa-update-later-btn"
            disabled={isUpdating}
            onClick={dismissForSession}
            className="px-2.5 py-1 rounded-lg border border-border bg-card text-muted-foreground font-semibold hover:text-foreground hover:bg-muted disabled:opacity-60 transition-colors"
          >
            Later
          </button>
        </div>
      </div>
    </div>
  );
}

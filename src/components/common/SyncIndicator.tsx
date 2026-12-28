import { AlertCircle, Cloud, CloudOff, Loader2, RefreshCw, Smartphone } from 'lucide-react';
import { useSyncStatus } from '../../lib/writeQueue';

export function SyncIndicator() {
  const { isOnline, pendingCount, isSyncing, syncError, syncNow } = useSyncStatus();

  const pendingSuffix = pendingCount > 1 ? ` (${pendingCount})` : '';

  if (!isOnline) {
    return (
      <div
        data-testid="sync-indicator"
        className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/60 rounded-full text-[10px] font-medium transition-colors border border-border"
      >
        <CloudOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
        <span className="text-muted-foreground hidden sm:inline">
          {pendingCount > 0
            ? `Saved on this phone${pendingSuffix} — will sync`
            : 'Offline (Saved locally)'}
        </span>
      </div>
    );
  }

  if (isSyncing) {
    return (
      <div
        data-testid="sync-indicator"
        className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/60 rounded-full text-[10px] font-medium transition-colors border border-border"
      >
        <Loader2 className="w-3.5 h-3.5 text-primary animate-spin shrink-0" />
        <span className="text-muted-foreground hidden sm:inline">Syncing…</span>
      </div>
    );
  }

  if (pendingCount > 0 || syncError) {
    const hasError = Boolean(syncError);
    return (
      <div
        data-testid="sync-indicator"
        role={hasError ? 'alert' : 'status'}
        title={syncError || `Saved on this phone${pendingSuffix} — will sync`}
        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-medium transition-colors border ${
          hasError
            ? 'bg-destructive/10 border-destructive/35'
            : 'bg-amber-500/10 border-amber-500/30'
        }`}
      >
        {hasError ? (
          <AlertCircle className="w-3.5 h-3.5 text-destructive shrink-0" />
        ) : (
          <Smartphone className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
        )}
        {hasError ? (
          <>
            <span className="text-destructive font-semibold sm:hidden">Sync issue</span>
            <span
              data-testid="sync-error-message"
              className="text-destructive font-semibold hidden sm:inline max-w-[240px] truncate"
            >
              {syncError}
            </span>
          </>
        ) : (
          <span className="text-foreground hidden sm:inline">
            {`Saved on this phone${pendingSuffix} — will sync`}
          </span>
        )}
        <button
          type="button"
          data-testid="sync-now-btn"
          onClick={() => {
            void syncNow();
          }}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-background/80 hover:bg-background text-primary font-semibold border border-border/70 transition-colors shrink-0"
          title="Sync now"
        >
          <RefreshCw className="w-2.5 h-2.5" />
          <span>Sync now</span>
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="sync-indicator"
      className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/60 rounded-full text-[10px] font-medium transition-colors border border-border"
    >
      <Cloud className="w-3.5 h-3.5 text-green-500 shrink-0" />
      <span className="text-muted-foreground hidden sm:inline">Synced</span>
    </div>
  );
}

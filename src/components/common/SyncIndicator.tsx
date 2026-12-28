import { useState } from 'react';
import { AlertCircle, Cloud, CloudOff, Loader2, RefreshCw, Smartphone } from 'lucide-react';
import { useSyncStatus } from '../../lib/writeQueue';
import { SyncDetailSheet } from './SyncDetailSheet';

export function SyncIndicator() {
  const { isOnline, pendingCount, isSyncing, syncError, syncNow } = useSyncStatus();
  const [isDetailOpen, setIsDetailOpen] = useState(false);

  const pendingSuffix = pendingCount > 1 ? ` (${pendingCount})` : '';

  if (!isOnline) {
    return (
      <>
        <button
          type="button"
          data-testid="sync-indicator"
          aria-label="Sync details: Offline"
          onClick={() => setIsDetailOpen(true)}
          className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/60 hover:bg-muted rounded-full text-[10px] font-medium transition-colors border border-border cursor-pointer"
        >
          <CloudOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="text-muted-foreground hidden sm:inline">
            {pendingCount > 0
              ? `Saved on this phone${pendingSuffix} — will sync`
              : 'Offline (Saved locally)'}
          </span>
        </button>
        {isDetailOpen && (
          <SyncDetailSheet open={isDetailOpen} onClose={() => setIsDetailOpen(false)} />
        )}
      </>
    );
  }

  if (isSyncing) {
    return (
      <>
        <button
          type="button"
          data-testid="sync-indicator"
          aria-label="Sync details: Syncing"
          onClick={() => setIsDetailOpen(true)}
          className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/60 hover:bg-muted rounded-full text-[10px] font-medium transition-colors border border-border cursor-pointer"
        >
          <Loader2 className="w-3.5 h-3.5 text-primary animate-spin shrink-0" />
          <span className="text-muted-foreground hidden sm:inline">Syncing…</span>
        </button>
        {isDetailOpen && (
          <SyncDetailSheet open={isDetailOpen} onClose={() => setIsDetailOpen(false)} />
        )}
      </>
    );
  }

  if (pendingCount > 0 || syncError) {
    const hasError = Boolean(syncError);
    return (
      <>
        <div
          data-testid="sync-indicator"
          role={hasError ? 'alert' : 'status'}
          title={syncError || `Saved on this phone${pendingSuffix} — will sync`}
          className={`flex items-center gap-1.5 px-2 py-1 rounded-full text-[10px] font-medium transition-colors border ${
            hasError
              ? 'bg-destructive/10 border-destructive/35'
              : 'bg-amber-500/10 border-amber-500/30'
          }`}
        >
          <button
            type="button"
            data-testid="sync-status-btn"
            aria-label={hasError ? 'View sync issue details' : 'View sync details'}
            onClick={() => setIsDetailOpen(true)}
            className="inline-flex items-center gap-1.5 min-w-0 text-left hover:opacity-80 transition-opacity cursor-pointer"
          >
            {hasError ? (
              <AlertCircle className="w-3.5 h-3.5 text-destructive shrink-0" />
            ) : (
              <Smartphone className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            {hasError ? (
              <>
                <span className="text-destructive font-semibold sm:hidden underline decoration-destructive/50 underline-offset-2">
                  Sync issue
                </span>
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
          </button>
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
        {isDetailOpen && (
          <SyncDetailSheet open={isDetailOpen} onClose={() => setIsDetailOpen(false)} />
        )}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        data-testid="sync-indicator"
        aria-label="Sync details: Synced"
        onClick={() => setIsDetailOpen(true)}
        className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/60 hover:bg-muted rounded-full text-[10px] font-medium transition-colors border border-border cursor-pointer"
      >
        <Cloud className="w-3.5 h-3.5 text-green-500 shrink-0" />
        <span className="text-muted-foreground hidden sm:inline">Synced</span>
      </button>
      {isDetailOpen && (
          <SyncDetailSheet open={isDetailOpen} onClose={() => setIsDetailOpen(false)} />
        )}
    </>
  );
}

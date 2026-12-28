import { useState, useEffect } from 'react';
import { AlertCircle, Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { useNoteSyncStatus } from '../../lib/noteSyncStatus';
import { manualSyncNow, useFirestoreNetworkState } from '../../lib/firestoreNetwork';

export function SyncIndicator() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const { hasPendingWrites, syncError } = useNoteSyncStatus();
  const { manualReconnect, paused, stillOfflineNotice } = useFirestoreNetworkState();

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (manualReconnect && (paused || !isOnline)) {
    return (
      <button
        type="button"
        onClick={() => { void manualSyncNow(); }}
        className="flex items-center gap-1.5 px-2.5 py-1 bg-amber-500/15 hover:bg-amber-500/25 rounded-full text-[10px] font-semibold text-amber-800 dark:text-amber-300 transition-colors border border-amber-500/30"
      >
        <CloudOff className="w-3.5 h-3.5 shrink-0" />
        <span>{stillOfflineNotice ? 'Still offline — tap Sync now' : 'Offline — tap Sync now'}</span>
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1.5 px-2.5 py-1 bg-muted/60 rounded-full text-[10px] font-medium transition-colors border border-border">
      {syncError ? (
        <>
          <AlertCircle className="w-3.5 h-3.5 text-destructive shrink-0" />
          <span role="alert" className="text-destructive">
            {syncError}
          </span>
        </>
      ) : hasPendingWrites ? (
        <>
          <RefreshCw className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />
          <span className="text-muted-foreground">Saved — syncing</span>
        </>
      ) : isOnline ? (
        <>
          <Cloud className="w-3.5 h-3.5 text-green-500" />
          <span className="text-muted-foreground hidden sm:inline">Synced</span>
        </>
      ) : (
        <>
          <CloudOff className="w-3.5 h-3.5 text-destructive" />
          <span className="text-muted-foreground hidden sm:inline">Offline (Saved locally)</span>
        </>
      )}
    </div>
  );
}

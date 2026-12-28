import { useContext, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cloud,
  CloudOff,
  Copy,
  Loader2,
  RefreshCw,
  RotateCcw,
  Smartphone,
  X,
} from 'lucide-react';
import { AppDataContext } from '../../lib/appDataContext';
import { resetFirestoreCachePreservingLocalData } from '../../lib/firebase';
import {
  backupPendingNotesBeforeCacheReset,
  buildSyncDiagnosticsText,
  getActiveSyncUser,
  getPendingNoteSummaries,
  refreshAuthDiagnosticsForSync,
  replayQueuedWritesNow,
  useSyncStatus,
  type SyncErrorCategory,
} from '../../lib/writeQueue';

interface SyncDetailSheetProps {
  open: boolean;
  onClose: () => void;
  userId?: string | null;
  onReloadApp?: () => void;
}

const CATEGORY_LABELS: Record<SyncErrorCategory, string> = {
  preflight: 'Note validation issue',
  'permission-denied': 'Permissions / rules rejected',
  connection: 'Connection / VPN issue',
  unauthenticated: 'Sign-in required',
  unknown: 'Sync error',
};

function formatAttemptTime(timestamp: number | null): string {
  if (!timestamp) return 'No sync attempt yet';
  return new Date(timestamp).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea fallback
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function SyncDetailSheet({ open, onClose, userId, onReloadApp }: SyncDetailSheetProps) {
  const {
    isOnline,
    pendingCount,
    isSyncing,
    syncError,
    syncErrorDetail,
    lastAttemptAt,
    nextRetryAllowedAt,
    syncNow,
  } = useSyncStatus(userId);
  const appData = useContext(AppDataContext);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isConfirmingCacheReset, setIsConfirmingCacheReset] = useState(false);
  const [isResettingCache, setIsResettingCache] = useState(false);

  useEffect(() => {
    if (!open) return;
    void refreshAuthDiagnosticsForSync();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !nextRetryAllowedAt) return;
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [open, nextRetryAllowedAt]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!open) return null;

  const resolvedUserId = userId ?? getActiveSyncUser();
  const pendingSummaries = getPendingNoteSummaries(userId, appData?.notes?.notes);
  const hasError = Boolean(syncError || syncErrorDetail);
  const category = syncErrorDetail?.category;
  const retryBlockedByClassification =
    category === 'preflight' || category === 'unauthenticated';
  const retryCooldownRemainingSec =
    nextRetryAllowedAt && nextRetryAllowedAt > nowMs
      ? Math.ceil((nextRetryAllowedAt - nowMs) / 1000)
      : 0;
  const showLastResortRecovery =
    isOnline &&
    !retryBlockedByClassification &&
    (category === 'connection' || pendingCount > 0);

  let plainStateHeading = 'All notes synced';
  let plainStateBody = 'Your notes are up to date with the cloud.';
  if (!isOnline) {
    plainStateHeading = 'Offline — saved on this phone';
    plainStateBody =
      pendingCount > 0
        ? 'Your edits are stored safely on this phone and will sync automatically once you reconnect.'
        : 'You are offline. Any notes you write will save locally on this phone.';
  } else if (isSyncing) {
    plainStateHeading = 'Syncing notes…';
    plainStateBody = 'Sending pending edits to the cloud now.';
  } else if (hasError) {
    plainStateHeading = category ? CATEGORY_LABELS[category] : 'Sync issue';
    plainStateBody =
      syncErrorDetail?.plainSummary ||
      syncError ||
      'Your note is saved safely on this phone, but could not sync yet.';
  } else if (pendingCount > 0) {
    plainStateHeading = 'Saved on this phone — waiting to sync';
    plainStateBody =
      'Your note is safely stored on this phone. Tap Sync now to retry syncing to the cloud.';
  }

  const handleCopyDiagnostics = async () => {
    await refreshAuthDiagnosticsForSync();
    const text = buildSyncDiagnosticsText(userId);
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopied(true);
    }
  };

  const handleConfirmResetCache = async () => {
    if (isResettingCache) return;
    setIsResettingCache(true);
    try {
      if (resolvedUserId) {
        // Back up every pending Firestore note into localStorage queue before clearing Firestore IndexedDB
        backupPendingNotesBeforeCacheReset(resolvedUserId, appData?.notes?.notes);
      }
      await resetFirestoreCachePreservingLocalData();
      if (onReloadApp) {
        onReloadApp();
      } else if (typeof window !== 'undefined' && window.location?.reload) {
        window.location.reload();
      }
    } finally {
      setIsResettingCache(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4"
      data-testid="sync-detail-backdrop"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/45 backdrop-blur-[1px]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Sync details"
        data-testid="sync-detail-sheet"
        onClick={(e) => e.stopPropagation()}
        className="relative z-10 w-full sm:max-w-md max-h-[85vh] flex flex-col bg-card border-t sm:border border-border rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-border bg-muted/30">
          <div className="flex items-center gap-2 min-w-0">
            {!isOnline ? (
              <CloudOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            ) : isSyncing ? (
              <Loader2 className="w-4 h-4 text-primary animate-spin shrink-0" />
            ) : hasError ? (
              <AlertCircle className="w-4 h-4 text-destructive shrink-0" />
            ) : pendingCount > 0 ? (
              <Smartphone className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            ) : (
              <Cloud className="w-4 h-4 text-green-500 shrink-0" />
            )}
            <h2 className="text-sm font-bold text-foreground truncate">{plainStateHeading}</h2>
          </div>
          <button
            type="button"
            data-testid="sync-detail-close"
            onClick={onClose}
            aria-label="Close sync details"
            className="inline-flex items-center justify-center min-w-[36px] h-9 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3 text-xs">
          <p className="text-sm text-foreground leading-relaxed" data-testid="sync-detail-summary">
            {plainStateBody}
          </p>

          {/* Exact Error Code + Message */}
          {syncErrorDetail && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-destructive">
                  Error details
                </span>
                <code
                  data-testid="sync-detail-error-code"
                  className="px-1.5 py-0.5 rounded bg-background/80 text-[11px] font-mono text-destructive border border-destructive/20"
                >
                  {syncErrorDetail.code}
                </code>
              </div>
              <p
                data-testid="sync-detail-error-message"
                className="text-xs text-foreground break-words"
              >
                {syncErrorDetail.message}
              </p>

              {syncErrorDetail.violations && syncErrorDetail.violations.length > 0 && (
                <ul
                  data-testid="sync-detail-violations"
                  className="pt-1.5 mt-1.5 border-t border-destructive/20 space-y-1 list-disc list-inside text-foreground"
                >
                  {syncErrorDetail.violations.map((v, idx) => (
                    <li key={`${v.field}-${idx}`}>
                      <span className="font-semibold">{v.field}</span> ({v.rule}): {v.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Metadata rows */}
          <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Connection</span>
              <span className="font-semibold text-foreground">
                {isOnline ? 'Online' : 'Offline'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Last sync attempt</span>
              <span data-testid="sync-detail-last-attempt" className="font-semibold text-foreground">
                {formatAttemptTime(lastAttemptAt)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Pending notes</span>
              <span className="font-semibold text-foreground">{pendingCount}</span>
            </div>
          </div>

          {/* Pending Note Titles */}
          {pendingSummaries.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Notes waiting to sync
              </p>
              <ul
                data-testid="sync-detail-pending-notes"
                className="rounded-xl border border-border divide-y divide-border bg-background/60"
              >
                {pendingSummaries.map((item) => (
                  <li
                    key={item.noteId}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <span className="font-medium text-foreground truncate">{item.title}</span>
                    <span className="text-[10px] font-medium text-muted-foreground shrink-0">
                      {item.source === 'queue' ? 'Saved on phone' : 'Pending cloud ack'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {retryCooldownRemainingSec > 0 && category === 'connection' && (
            <p className="text-[11px] text-muted-foreground">
              Waiting ~{retryCooldownRemainingSec}s between retries to protect battery and network.
            </p>
          )}

          {/* Safe Recovery Section (Replay fresh write; last-resort user-confirmed cache reset) */}
          {showLastResortRecovery && (
            <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Recovery tools
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="replay-queued-writes-btn"
                  disabled={isSyncing || isResettingCache}
                  onClick={() => {
                    void replayQueuedWritesNow(resolvedUserId);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors disabled:opacity-60"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Replay queued writes</span>
                </button>

                {!isConfirmingCacheReset ? (
                  <button
                    type="button"
                    data-testid="reset-sync-cache-btn"
                    disabled={isResettingCache}
                    onClick={() => setIsConfirmingCacheReset(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-500/20 transition-colors disabled:opacity-60"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset local sync cache</span>
                  </button>
                ) : (
                  <div className="w-full rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2">
                    <p className="text-[11px] text-foreground leading-relaxed">
                      Clears Firestore&apos;s local IndexedDB sync cache and reloads the app. Your
                      notes and local drafts on this phone are backed up first and re-queued to
                      sync automatically — nothing is deleted.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        data-testid="confirm-reset-sync-cache-btn"
                        disabled={isResettingCache}
                        onClick={() => {
                          void handleConfirmResetCache();
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 transition-colors disabled:opacity-60"
                      >
                        {isResettingCache ? 'Resetting…' : 'Confirm reset & reload'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsConfirmingCacheReset(false)}
                        disabled={isResettingCache}
                        className="px-2.5 py-1.5 rounded-lg border border-border bg-card text-xs font-medium text-muted-foreground hover:text-foreground"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-border bg-background/95 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            data-testid="copy-diagnostics-btn"
            onClick={() => {
              void handleCopyDiagnostics();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span>Copied diagnostics</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy diagnostics</span>
              </>
            )}
          </button>

          {isOnline && (pendingCount > 0 || hasError) && !retryBlockedByClassification && (
            <button
              type="button"
              data-testid="sync-detail-sync-now-btn"
              disabled={isSyncing}
              onClick={() => {
                void syncNow();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Syncing…' : 'Sync now'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

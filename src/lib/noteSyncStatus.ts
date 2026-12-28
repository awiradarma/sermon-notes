import { useSyncExternalStore } from 'react';

export interface NoteSyncStatus {
  hasPendingWrites: boolean;
  syncError: string | null;
}

const PERMANENT_CODES = new Set([
  'permission-denied', 'unauthenticated', 'invalid-argument',
  'failed-precondition', 'resource-exhausted', 'out-of-range',
]);

let status: NoteSyncStatus = { hasPendingWrites: false, syncError: null };
const listeners = new Set<() => void>();

export function emitNoteSyncStatus(next: Partial<NoteSyncStatus>): void {
  const hasPendingWrites = next.hasPendingWrites ?? status.hasPendingWrites;
  const syncError = next.syncError !== undefined ? next.syncError : status.syncError;
  if (hasPendingWrites === status.hasPendingWrites && syncError === status.syncError) return;
  status = { hasPendingWrites, syncError };
  listeners.forEach((fn) => fn());
}

export const resetNoteSyncStatus = () => emitNoteSyncStatus({ hasPendingWrites: false, syncError: null });
export const getNoteSyncStatus = (): NoteSyncStatus => status;

export function useNoteSyncStatus(): NoteSyncStatus {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => status,
    () => status,
  );
}

const errCode = (err: unknown) =>
  typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code.toLowerCase() : '';

export function isOfflineLikeWriteError(err: unknown): boolean {
  const code = errCode(err);
  if (PERMANENT_CODES.has(code)) return false;
  if (code === 'unavailable' || code === 'aborted' || code === 'deadline-exceeded') return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(offline|network|failed to fetch|unavailable)\b/i.test(msg) || (typeof navigator !== 'undefined' && !navigator.onLine);
}

export function formatWriteError(err: unknown): string {
  const code = errCode(err);
  if (code === 'permission-denied') return 'Sync issue: permission denied';
  if (code === 'unauthenticated') return 'Sync issue: please sign in again';
  return code ? `Sync issue (${code})` : 'Sync issue: could not sync changes';
}

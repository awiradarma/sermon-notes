import type { Note, PlanProgress } from './types';

export function exportUserDataJson(notes: Note[], progress: PlanProgress | null): void {
  const payload = {
    exportedAt: new Date().toISOString(),
    appVersion: import.meta.env.VITE_APP_VERSION || '1.0.0',
    notes: notes.map((n) => ({
      ...n,
      sermonDate: n.sermonDate instanceof Date ? n.sermonDate.toISOString() : n.sermonDate,
      updatedAt: n.updatedAt instanceof Date ? n.updatedAt.toISOString() : n.updatedAt,
    })),
    planProgress: progress
      ? {
          ...progress,
          lastCompletedAt:
            progress.lastCompletedAt instanceof Date
              ? progress.lastCompletedAt.toISOString()
              : progress.lastCompletedAt ?? null,
          updatedAt:
            progress.updatedAt instanceof Date
              ? progress.updatedAt.toISOString()
              : progress.updatedAt,
        }
      : null,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sanctuary-notes-export-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

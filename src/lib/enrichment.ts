import { isOnline } from './networkStatus';

export interface EnrichmentPodcast {
  title: string;
  audioFileId?: string;
  audioUrl: string;
  durationSecs?: number;
}

export interface EnrichmentSource {
  title: string;
  publisher: string;
  url: string;
}

export interface DayEnrichment {
  date: string;
  day?: number;
  readings?: string[];
  podcast?: EnrichmentPodcast;
  sources?: EnrichmentSource[];
  discussionQuestions?: string[];
}

export interface PlanDaysManifestEntry {
  date: string;
  day?: number;
  enrichment?: string;
}

export interface PlanDaysManifest {
  planId?: string;
  folderId?: string;
  days: PlanDaysManifestEntry[];
}

const dayCache = new Map<string, DayEnrichment | null>();
let manifestCache: PlanDaysManifest | null | undefined;

export function clearEnrichmentCache() {
  dayCache.clear();
  manifestCache = undefined;
}

export async function fetchPlanDaysManifest(): Promise<PlanDaysManifest | null> {
  if (manifestCache !== undefined) return manifestCache;
  if (!isOnline()) return null;
  try {
    const res = await fetch('/api/plan-days/index');
    if (!res.ok) {
      manifestCache = null;
      return null;
    }
    const data = (await res.json()) as PlanDaysManifest;
    manifestCache = Array.isArray(data?.days) ? data : { days: [] };
    return manifestCache;
  } catch {
    manifestCache = null;
    return null;
  }
}

export async function fetchDayEnrichment(dateIso: string): Promise<DayEnrichment | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
  if (dayCache.has(dateIso)) return dayCache.get(dateIso)!;
  if (!isOnline()) return null;

  try {
    const res = await fetch(`/api/plan-days/${encodeURIComponent(dateIso)}`);
    if (!res.ok) {
      dayCache.set(dateIso, null);
      return null;
    }
    const data = (await res.json()) as DayEnrichment;
    dayCache.set(dateIso, data);
    return data;
  } catch {
    dayCache.set(dateIso, null);
    return null;
  }
}

export function formatDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return '';
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

import { createContext } from 'react';
import type { Note, PlanProgress, UserProfile } from './types';

export interface NoteWriteOptions {
  isAutosave?: boolean;
}

export interface NotesHookResult {
  notes: Note[];
  loading: boolean;
  pendingNoteIds: ReadonlySet<string>;
  generateNoteId: () => string;
  addNote: (
    note: Omit<Note, 'docId' | 'userId' | 'updatedAt' | 'heartCount'>,
    explicitDocId?: string,
    options?: NoteWriteOptions,
  ) => Promise<{ id: string }>;
  updateNote: (
    docId: string,
    updates: Partial<Note>,
    options?: NoteWriteOptions,
  ) => Promise<void>;
  removeNote: (docId: string) => Promise<void>;
}

export interface UserProfileHookResult {
  profile: UserProfile | null;
  loading: boolean;
  displayName: string;
  knownPreachers: string[];
  knownTags: string[];
  advancedViews: boolean;
  defaultReflectionPublic: boolean;
  updateUserProfile: (updates: Partial<Omit<UserProfile, 'userId'>>) => Promise<void>;
}

export interface PlanProgressHookResult {
  progress: PlanProgress | null;
  startDate: string;
  completedDays: number[];
  loading: boolean;
  toggleDayComplete: (day: number) => Promise<void>;
  updateStartDate: (startDate: string) => Promise<void>;
}

export interface AppDataContextValue {
  notes: NotesHookResult;
  profile: UserProfileHookResult;
  planProgress: PlanProgressHookResult;
  sermonCaptureActive: boolean;
  setSermonCaptureActive: (active: boolean) => void;
}

export const AppDataContext = createContext<AppDataContextValue | null>(null);

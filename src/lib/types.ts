export interface Note {
  docId?: string;
  userId: string;
  authorName?: string;
  title: string;
  preacher: string;
  sermonDate: Date;
  verses: string[];
  tags: string[];
  seriesTitle?: string;
  content: string;
  scriptureContent?: string | null;
  bibleVersion?: string | null;
  isPublic: boolean;
  heartCount: number;
  imageUrls: string[];
  updatedAt: Date;
  planId?: string;
  planDay?: number;
}

export interface PlanProgress {
  docId?: string;
  userId: string;
  planId: string;
  startDate: string; // ISO YYYY-MM-DD
  completedDays: number[];
  lastCompletedAt?: Date | null;
  updatedAt: Date;
}

export interface UserProfile {
  userId: string;
  knownPreachers: string[];
  knownTags?: string[];
  displayName: string;
  themePreference: 'light' | 'dark' | 'auto';
  defaultReflectionPublic?: boolean;
  advancedViews?: boolean;
  inviteVerified?: boolean;
  inviteCodeHash?: string;
}

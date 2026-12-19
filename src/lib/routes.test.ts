import { describe, it, expect } from 'vitest';
import { parseDeepLink, getPathForTab } from './routes';

describe('routes (deep links)', () => {
  it('preserves Plan and Graph deep links unchanged', () => {
    expect(parseDeepLink('/plan/2027-01-01', '')).toMatchObject({
      tab: 'plan',
      planDateIso: '2027-01-01',
    });
    expect(parseDeepLink('/plan', '?day=42')).toMatchObject({
      tab: 'plan',
      planDay: 42,
    });
    expect(parseDeepLink('/graph', '?dataset=genealogy-jesus&node=jesus')).toMatchObject({
      tab: 'graph',
      graphDatasetId: 'genealogy-jesus',
      graphNodeId: 'jesus',
    });
  });

  it('parses real URLs for Notes, note read view, editor, Community, Insights, More, and Settings', () => {
    expect(parseDeepLink('/notes', '')).toMatchObject({ tab: 'home', viewingNoteId: null });
    expect(parseDeepLink('/notes/abc-123', '')).toMatchObject({
      tab: 'home',
      viewingNoteId: 'abc-123',
    });
    expect(parseDeepLink('/notes/abc-123/edit', '')).toMatchObject({
      tab: 'write',
      editingNoteId: 'abc-123',
    });
    expect(parseDeepLink('/notes/new', '')).toMatchObject({
      tab: 'write',
      editingNoteId: null,
    });
    expect(parseDeepLink('/community', '')).toMatchObject({ tab: 'community' });
    expect(parseDeepLink('/insights', '')).toMatchObject({ tab: 'insights' });
    expect(parseDeepLink('/more', '')).toMatchObject({ tab: 'more' });
    expect(parseDeepLink('/settings', '')).toMatchObject({ tab: 'settings' });
  });

  it('maps tabs back to canonical paths', () => {
    expect(getPathForTab('plan')).toBe('/plan');
    expect(getPathForTab('home')).toBe('/notes');
    expect(getPathForTab('community')).toBe('/community');
    expect(getPathForTab('graph')).toBe('/graph');
    expect(getPathForTab('insights')).toBe('/insights');
    expect(getPathForTab('more')).toBe('/more');
    expect(getPathForTab('settings')).toBe('/settings');
    expect(getPathForTab('write')).toBe('/notes/new');
  });
});

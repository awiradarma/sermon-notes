import { describe, it, expect } from 'vitest';
import {
  NOTE_SHAPE_LIMITS,
  preflightAndRepairQueuedPayload,
  summarizePayloadForDiagnostics,
} from './notePreflight';

describe('notePreflight — firestore.rules isValidNoteShape mirror & lossless repair', () => {
  const validNote = {
    title: 'Judge Not?',
    preacher: 'Daniel Mollenkopf',
    sermonDate: '2026-12-27T12:00:00.000Z',
    seriesTitle: 'Sermon on the Mount',
    authorName: 'Andre',
    verses: ['Matthew 7:1-6'],
    tags: ['matthew'],
    content: '<p>Hold fast to grace and truth.</p>',
    scriptureContent: null,
    bibleVersion: 'ESV',
    isPublic: false,
    imageUrls: [],
  };

  it('passes a valid note payload with zero violations and zero repairs', () => {
    const res = preflightAndRepairQueuedPayload('add', validNote);
    expect(res.valid).toBe(true);
    expect(res.violations).toEqual([]);
    expect(res.repairs).toEqual([]);
  });

  it('catches every firestore.rules isValidNoteShape violation class without truncating lossy fields', () => {
    const oversizedContent = 'x'.repeat(NOTE_SHAPE_LIMITS.contentMax + 50);
    const oversizedTitle = 'T'.repeat(NOTE_SHAPE_LIMITS.titleMax + 5);
    const distinctVerses = Array.from(
      { length: NOTE_SHAPE_LIMITS.versesMax + 3 },
      (_, i) => `Psalm ${i + 1}:1`,
    );

    const cases: Array<{
      label: string;
      operation?: 'add' | 'update';
      patch: Record<string, unknown>;
      expectedField: string;
    }> = [
      { label: 'empty title', patch: { title: '' }, expectedField: 'title' },
      { label: 'whitespace-only title', patch: { title: '   ' }, expectedField: 'title' },
      { label: 'title > 300', patch: { title: oversizedTitle }, expectedField: 'title' },
      { label: 'content > 200000', patch: { content: oversizedContent }, expectedField: 'content' },
      { label: 'verses > 100 distinct', patch: { verses: distinctVerses }, expectedField: 'verses' },
      {
        label: 'preacher > 150',
        patch: { preacher: 'P'.repeat(NOTE_SHAPE_LIMITS.preacherMax + 1) },
        expectedField: 'preacher',
      },
      {
        label: 'seriesTitle > 200',
        patch: { seriesTitle: 'S'.repeat(NOTE_SHAPE_LIMITS.seriesTitleMax + 1) },
        expectedField: 'seriesTitle',
      },
      {
        label: 'authorName > 100',
        patch: { authorName: 'A'.repeat(NOTE_SHAPE_LIMITS.authorNameMax + 1) },
        expectedField: 'authorName',
      },
      {
        label: 'non-ESV scriptureContent > 100000',
        patch: {
          bibleVersion: 'KJV',
          scriptureContent: 'V'.repeat(NOTE_SHAPE_LIMITS.scriptureContentMax + 1),
        },
        expectedField: 'scriptureContent',
      },
      {
        label: 'bibleVersion > 64',
        patch: { bibleVersion: 'B'.repeat(NOTE_SHAPE_LIMITS.bibleVersionMax + 1) },
        expectedField: 'bibleVersion',
      },
      {
        label: 'imageUrls > 10',
        patch: { imageUrls: Array.from({ length: 11 }, (_, i) => `https://img/${i}.png`) },
        expectedField: 'imageUrls',
      },
      {
        label: 'planId > 64',
        patch: { planId: 'p'.repeat(NOTE_SHAPE_LIMITS.planIdMax + 1) },
        expectedField: 'planId',
      },
      { label: 'planDay < 1', patch: { planDay: 0 }, expectedField: 'planDay' },
      { label: 'planDay > 731', patch: { planDay: 732 }, expectedField: 'planDay' },
      { label: 'planDay non-integer', patch: { planDay: 12.5 }, expectedField: 'planDay' },
      { label: 'wrong isPublic type', patch: { isPublic: 'true' }, expectedField: 'isPublic' },
      { label: 'wrong tags type', patch: { tags: 'matthew' }, expectedField: 'tags' },
      { label: 'wrong verses type', patch: { verses: 'John 3:16' }, expectedField: 'verses' },
      { label: 'invalid sermonDate', patch: { sermonDate: 'not-a-date' }, expectedField: 'sermonDate' },
    ];

    for (const c of cases) {
      const res = preflightAndRepairQueuedPayload(c.operation ?? 'update', {
        ...validNote,
        ...c.patch,
      });
      expect(res.valid, `expected violation for ${c.label}`).toBe(false);
      expect(
        res.violations.some((v) => v.field === c.expectedField),
        `expected violation on ${c.expectedField} for ${c.label}`,
      ).toBe(true);
    }

    // Verify oversized content and title are NEVER silently truncated
    const contentRes = preflightAndRepairQueuedPayload('update', {
      ...validNote,
      content: oversizedContent,
    });
    expect(contentRes.repairedPayload.content).toBe(oversizedContent);

    const titleRes = preflightAndRepairQueuedPayload('update', {
      ...validNote,
      title: oversizedTitle,
    });
    expect(titleRes.repairedPayload.title).toBe(oversizedTitle);
  });

  it('applies safe lossless repairs: tag dedupe/clamp to 30, unknown key drop, null coercions, and ESV stripping', () => {
    const rawTags = [
      'matthew',
      'matthew',
      '  grace  ',
      '',
      ...Array.from({ length: 35 }, (_, i) => `tag-${i + 1}`),
    ];

    const res = preflightAndRepairQueuedPayload('add', {
      title: 'Judge Not?',
      preacher: null as unknown as string,
      imageUrls: null as unknown as string[],
      planId: '',
      bibleVersion: 'ESV',
      scriptureContent: '<p>MUST NEVER BE PERSISTED ESV TEXT</p>',
      tags: rawTags,
      verses: ['Matthew 7:1-6', 'Matthew 7:1-6', '  '],
      // Unknown stray fields must be dropped
      docId: 'should-drop',
      composerKind: 'sermon',
      savedLocallyAt: 12345,
    });

    expect(res.valid).toBe(true);
    expect(res.repairedPayload.tags).toHaveLength(30);
    expect(res.repairedPayload.tags?.[0]).toBe('matthew');
    expect(res.repairedPayload.tags?.[1]).toBe('grace');
    expect(res.repairedPayload.verses).toEqual(['Matthew 7:1-6']);
    expect(res.repairedPayload.preacher).toBe('');
    expect(res.repairedPayload.imageUrls).toEqual([]);
    expect(res.repairedPayload.planId).toBeNull();
    expect(res.repairedPayload.scriptureContent).toBeNull();
    expect(res.repairedPayload.isPublic).toBe(false);
    expect(res.repairedPayload.content).toBe('');
    expect('docId' in res.repairedPayload).toBe(false);
    expect('composerKind' in res.repairedPayload).toBe(false);
    expect('savedLocallyAt' in res.repairedPayload).toBe(false);
    expect(res.repairs.length).toBeGreaterThanOrEqual(5);
  });

  it('summarizePayloadForDiagnostics contains ONLY field names & sizes/counts (no content, title, preacher, or scripture)', () => {
    const meta = summarizePayloadForDiagnostics({
      ...validNote,
      title: 'SECRET_SERMON_TITLE_123',
      preacher: 'SECRET_PREACHER_NAME',
      content: '<p>SECRET_SERMON_BODY_TEXT</p>',
      scriptureContent: '<p>SECRET_SCRIPTURE_TEXT</p>',
      verses: ['SECRET_VERSE_REF'],
      tags: ['SECRET_TAG'],
    });
    const serialized = JSON.stringify(meta);

    expect(meta.titleLength).toBe('SECRET_SERMON_TITLE_123'.length);
    expect(meta.contentLength).toBe('<p>SECRET_SERMON_BODY_TEXT</p>'.length);
    expect(meta.preacherLength).toBe('SECRET_PREACHER_NAME'.length);
    expect(meta.versesCount).toBe(1);
    expect(meta.tagsCount).toBe(1);
    expect(meta.fields).toContain('title');
    expect(meta.fields).toContain('content');

    expect(serialized).not.toContain('SECRET_SERMON_TITLE_123');
    expect(serialized).not.toContain('SECRET_PREACHER_NAME');
    expect(serialized).not.toContain('SECRET_SERMON_BODY_TEXT');
    expect(serialized).not.toContain('SECRET_SCRIPTURE_TEXT');
    expect(serialized).not.toContain('SECRET_VERSE_REF');
    expect(serialized).not.toContain('SECRET_TAG');
  });
});

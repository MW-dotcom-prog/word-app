import { describe, expect, it } from 'vitest';
import {
  MAX_CUSTOM_LISTS,
  MAX_CUSTOM_LIST_NAME,
  MAX_CUSTOM_WORDS_TOTAL,
  MAX_WORDS_PER_LIST,
  addCustomList,
  createCustomListId,
  customListKeys,
  customWordDisplayMap,
  findCustomList,
  normalizeCustomList,
  normalizeCustomLists,
  normalizeWord,
  wordKey,
} from '../src/lib/customLists';
import type { CustomWordList } from '../src/types';

const makeList = (overrides: Partial<CustomWordList> = {}): CustomWordList => ({
  id: 'custom-abc123',
  name: '我的词库',
  createdAt: '2026-12-03T00:00:00.000Z',
  words: ['abandon', 'resilience'],
  ...overrides,
});

function manyWords(count: number, prefix = 'word'): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`);
}

describe('wordKey', () => {
  it('trims and lowercases', () => {
    expect(wordKey('  Abandon ')).toBe('abandon');
  });
});

describe('normalizeWord', () => {
  it('keeps display casing and trims quotes/whitespace', () => {
    expect(normalizeWord('  Abandon  ')).toBe('Abandon');
    expect(normalizeWord('"serendipity"')).toBe('serendipity');
    expect(normalizeWord('“resilience”')).toBe('resilience');
    expect(normalizeWord('take   off')).toBe('take off');
  });

  it('normalizes decomposed accents to NFC', () => {
    expect(normalizeWord('cafe\u0301')).toBe('caf\u00E9');
  });

  it('strips pasted numbering and bullets', () => {
    expect(normalizeWord('1. apple')).toBe('apple');
    expect(normalizeWord('12) apple')).toBe('apple');
    expect(normalizeWord('- apple')).toBe('apple');
    expect(normalizeWord('• apple')).toBe('apple');
  });

  it('cuts Chinese notes after the English word/phrase', () => {
    expect(normalizeWord('apple 苹果')).toBe('apple');
    expect(normalizeWord('apple,苹果')).toBe('apple');
    expect(normalizeWord('apple、香蕉')).toBe('apple');
    expect(normalizeWord('take off 起飞')).toBe('take off');
  });

  it('accepts contractions, hyphens, periods and digits with letters', () => {
    expect(normalizeWord("don't")).toBe("don't");
    expect(normalizeWord('don’t')).toBe("don't");
    expect(normalizeWord('well-known')).toBe('well-known');
    expect(normalizeWord('e.g.')).toBe('e.g.');
    expect(normalizeWord('COVID-19')).toBe('COVID-19');
  });

  it('rejects Chinese, bare numbers, control chars and overlong tokens', () => {
    expect(normalizeWord('苹果')).toBeNull();
    expect(normalizeWord('123')).toBeNull();
    expect(normalizeWord('bad\u0000word')).toBeNull();
    expect(normalizeWord('a'.repeat(65))).toBeNull();
    expect(normalizeWord(42)).toBeNull();
  });

  it('accepts the maximum length', () => {
    expect(normalizeWord('a'.repeat(64))).toBe('a'.repeat(64));
  });
});

describe('createCustomListId', () => {
  it('uses the reserved custom- prefix and is unique', () => {
    const first = createCustomListId();
    const second = createCustomListId();
    expect(first).toMatch(/^custom-[A-Za-z0-9-]{6,64}$/);
    expect(second).toMatch(/^custom-[A-Za-z0-9-]{6,64}$/);
    expect(first).not.toBe(second);
  });
});

describe('normalizeCustomList', () => {
  it('validates and dedupes words case-insensitively', () => {
    const list = normalizeCustomList({
      id: 'custom-abc123',
      name: '  My Words  ',
      createdAt: '2026-12-03',
      words: ['Abandon', 'abandon', 'DNA', '苹果', ''],
    });

    expect(list).toEqual({
      id: 'custom-abc123',
      name: 'My Words',
      createdAt: '2026-12-03',
      words: ['Abandon', 'DNA'],
    });
  });

  it('falls back to a default name and clamps its length', () => {
    const unnamed = normalizeCustomList({
      id: 'custom-abc123',
      name: '   ',
      words: ['apple'],
    });
    expect(unnamed?.name).toBe('未命名词库');

    const long = normalizeCustomList({
      id: 'custom-abc123',
      name: 'x'.repeat(80),
      words: ['apple'],
    });
    expect(long?.name).toHaveLength(MAX_CUSTOM_LIST_NAME);
  });

  it('rejects invalid ids and empty word lists', () => {
    expect(normalizeCustomList({ id: 'nope', words: ['apple'] })).toBeNull();
    expect(normalizeCustomList({ id: 'custom-abc123', words: [] })).toBeNull();
    expect(normalizeCustomList({ id: 'custom-abc123', words: ['苹果'] })).toBeNull();
    expect(normalizeCustomList(null)).toBeNull();
  });

  it('caps words per list', () => {
    const list = normalizeCustomList({
      id: 'custom-abc123',
      name: 'Big',
      words: manyWords(MAX_WORDS_PER_LIST + 5),
    });
    expect(list?.words).toHaveLength(MAX_WORDS_PER_LIST);
  });
});

describe('normalizeCustomLists', () => {
  it('returns an empty array for invalid payloads', () => {
    expect(normalizeCustomLists(undefined)).toEqual([]);
    expect(normalizeCustomLists('nope')).toEqual([]);
  });

  it('drops invalid lists and duplicate ids', () => {
    const lists = normalizeCustomLists([
      makeList({ id: 'custom-abc123' }),
      makeList({ id: 'custom-abc123', name: 'duplicate' }),
      makeList({ id: 'bad' }),
      null,
    ]);
    expect(lists.map((list) => list.id)).toEqual(['custom-abc123']);
  });

  it('caps the number of lists', () => {
    const payload = Array.from({ length: MAX_CUSTOM_LISTS + 2 }, (_, index) =>
      makeList({ id: `custom-list-${index}`, words: [`word${index}`] }),
    );
    expect(normalizeCustomLists(payload)).toHaveLength(MAX_CUSTOM_LISTS);
  });

  it('caps the cumulative word count', () => {
    const perList = manyWords(MAX_WORDS_PER_LIST);
    const payload = Array.from({ length: 6 }, (_, index) =>
      makeList({ id: `custom-list-${index}`, words: perList }),
    );
    const lists = normalizeCustomLists(payload);
    const total = lists.reduce((sum, list) => sum + list.words.length, 0);
    expect(total).toBe(MAX_CUSTOM_WORDS_TOTAL);
  });
});

describe('addCustomList', () => {
  it('appends a valid list', () => {
    const next = addCustomList([], makeList());
    expect(next).toHaveLength(1);
    expect(next?.[0].id).toBe('custom-abc123');
  });

  it('rejects duplicate ids and invalid lists', () => {
    const first = addCustomList([], makeList()) ?? [];
    expect(addCustomList(first, makeList())).toBeNull();
    expect(addCustomList(first, makeList({ id: 'bad' }))).toBeNull();
    expect(addCustomList(first, makeList({ words: [] }))).toBeNull();
  });

  it('enforces the list count and cumulative word caps', () => {
    const full = Array.from({ length: MAX_CUSTOM_LISTS }, (_, index) =>
      makeList({ id: `custom-list-${index}`, words: [`word${index}`] }),
    );
    expect(addCustomList(full, makeList({ id: 'custom-extra-1' }))).toBeNull();

    const wordsFull = manyWords(MAX_WORDS_PER_LIST);
    const nearCap = Array.from({ length: 5 }, (_, index) =>
      makeList({ id: `custom-list-${index}`, words: wordsFull }),
    );
    expect(addCustomList(nearCap, makeList({ id: 'custom-extra-1', words: ['extra'] }))).toBeNull();
  });
});

describe('custom list helpers', () => {
  it('returns lowercase deduped keys', () => {
    expect(customListKeys(makeList({ words: ['Abandon', 'abandon', 'DNA'] }))).toEqual([
      'abandon',
      'dna',
    ]);
  });

  it('keeps the first display form per key', () => {
    const map = customWordDisplayMap([
      makeList({ words: ['Abandon', 'DNA'] }),
      makeList({ id: 'custom-abc124', words: ['abandon', 'Serendipity'] }),
    ]);
    expect(map.get('abandon')).toBe('Abandon');
    expect(map.get('serendipity')).toBe('Serendipity');
  });

  it('finds lists by id', () => {
    const list = makeList();
    expect(findCustomList([list], list.id)).toBe(list);
    expect(findCustomList([list], 'custom-missing')).toBeNull();
  });
});

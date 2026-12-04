import { describe, expect, it } from 'vitest';
import { createDefaultState } from '../src/lib/storage';
import {
  getKnownWordTotals,
  listSummaries,
  loadKeysForList,
  resolveActiveList,
} from '../src/lib/wordLists';
import type { AppState, CustomWordList, DataMeta, WordProgress } from '../src/types';

const META: DataMeta = {
  version: 'test',
  generatedAt: '2026-01-01T00:00:00.000Z',
  source: { repo: 'test', url: '', license: 'GPL-3.0', note: '' },
  totalRawEntries: 3,
  uniqueWords: 3,
  lists: [
    {
      id: 'gaokao',
      name: '高考',
      short: '高考',
      description: '高考词汇',
      file: 'data/lists/gaokao.json',
      count: 2,
      rawCount: 2,
    },
    {
      id: 'ielts',
      name: '雅思',
      short: '雅思',
      description: '雅思词汇',
      file: 'data/lists/ielts.json',
      count: 1,
      rawCount: 1,
    },
  ],
};

const CUSTOM: CustomWordList = {
  id: 'custom-abc123',
  name: '我的生词本',
  createdAt: '2026-12-03T08:00:00.000Z',
  words: ['Abandon', 'serendipity'],
};

function stateWith(overrides: Partial<AppState> = {}): AppState {
  return { ...createDefaultState(), ...overrides };
}

function progress(overrides: Partial<WordProgress> = {}): WordProgress {
  return {
    stage: 1,
    nextReview: '2026-12-04',
    firstLearned: '2026-12-03',
    lastReview: null,
    seen: 1,
    correct: 1,
    wrong: 0,
    correctStreak: 1,
    ...overrides,
  };
}

describe('listSummaries', () => {
  it('lists built-in lists first and custom lists after', () => {
    const summaries = listSummaries(META, stateWith({ customLists: [CUSTOM] }));

    expect(summaries.map((summary) => summary.id)).toEqual([
      'gaokao',
      'ielts',
      'custom-abc123',
    ]);
    expect(summaries[2]).toMatchObject({
      name: '我的生词本',
      short: '我的',
      count: 2,
      kind: 'custom',
    });
    expect(summaries[2].description).toContain('2026-12-03');
  });

  it('returns only custom lists before meta loads', () => {
    const summaries = listSummaries(null, stateWith({ customLists: [CUSTOM] }));
    expect(summaries.map((summary) => summary.id)).toEqual(['custom-abc123']);
  });
});

describe('resolveActiveList', () => {
  it('resolves a custom active list', () => {
    const state = stateWith({ customLists: [CUSTOM] });
    state.settings.activeListId = CUSTOM.id;

    const active = resolveActiveList(META, state);
    expect(active?.id).toBe(CUSTOM.id);
    expect(active?.customList).toBe(CUSTOM);
    expect(active?.metaList).toBeNull();
    expect(active?.kind).toBe('custom');
  });

  it('resolves a built-in active list', () => {
    const state = stateWith();
    state.settings.activeListId = 'ielts';

    const active = resolveActiveList(META, state);
    expect(active?.id).toBe('ielts');
    expect(active?.metaList?.id).toBe('ielts');
    expect(active?.customList).toBeNull();
    expect(active?.kind).toBe('builtin');
  });

  it('falls back to the first built-in list for unknown ids', () => {
    const state = stateWith();
    state.settings.activeListId = 'missing';

    expect(resolveActiveList(META, state)?.id).toBe('gaokao');
  });

  it('resolves a custom list without meta and returns null otherwise', () => {
    const customState = stateWith({ customLists: [CUSTOM] });
    customState.settings.activeListId = CUSTOM.id;
    expect(resolveActiveList(null, customState)?.id).toBe(CUSTOM.id);

    const builtinState = stateWith();
    builtinState.settings.activeListId = 'gaokao';
    expect(resolveActiveList(null, builtinState)).toBeNull();
  });
});

describe('loadKeysForList', () => {
  it('returns lowercase deduped keys for custom lists', async () => {
    const state = stateWith({
      customLists: [{ ...CUSTOM, words: ['Abandon', 'abandon', 'serendipity'] }],
    });
    await expect(loadKeysForList(state, CUSTOM.id)).resolves.toEqual([
      'abandon',
      'serendipity',
    ]);
  });

  it('returns no keys for an unknown custom id instead of fetching', async () => {
    await expect(loadKeysForList(stateWith(), 'custom-missing')).resolves.toEqual([]);
  });
});

describe('getKnownWordTotals', () => {
  it('counts the deduped union of built-in and custom words', () => {
    const totals = getKnownWordTotals(
      {
        gaokao: ['abandon', 'ability'],
        ielts: ['abandon', 'resilient'],
      },
      [CUSTOM],
      {},
    );
    expect(totals).toEqual({ learned: 0, total: 4 });
  });

  it('excludes orphan progress keys from the completion ratio', () => {
    const totals = getKnownWordTotals(
      { gaokao: ['abandon', 'ability'] },
      [CUSTOM],
      {
        abandon: progress(),
        ability: progress(),
        orphan: progress(),
      },
    );
    expect(totals).toEqual({ learned: 2, total: 3 });
  });
});

import { describe, expect, it } from 'vitest';
import {
  composeCustomWordEntry,
  loadWordExamples,
  resolveCustomWord,
} from '../src/lib/customWordData';
import type {
  DictionaryApiEntry,
  OnlineLookupResult,
} from '../src/lib/onlineDict';
import type { StorageLike } from '../src/lib/storage';
import type { WordDetails } from '../src/lib/wordDetails';
import type { DictEntry } from '../src/types';

const CACHE_KEY = 'shici-custom-words-v1';

const DICT_API_ENTRY: DictionaryApiEntry = {
  word: 'serendipity',
  phonetic: '/ˌserənˈdɪpəti/',
  meanings: [
    {
      partOfSpeech: 'noun',
      definitions: [
        {
          definition: 'The occurrence of a fortunate discovery by chance.',
          example: 'Finding the book was serendipity.',
        },
      ],
    },
  ],
};

function details(overrides: Partial<WordDetails> = {}): WordDetails {
  return {
    word: 'test',
    definitions: [],
    phrases: [],
    examples: [],
    synonyms: [],
    wordForms: [],
    derivatives: [],
    mnemonic: '',
    englishDefinitions: [],
    ...overrides,
  };
}

function online(overrides: Partial<OnlineLookupResult> = {}): OnlineLookupResult {
  return { youdao: [], dictApi: [], errors: [], ...overrides };
}

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

class FailingStorage implements StorageLike {
  getItem(): string | null {
    return null;
  }

  setItem(): void {
    throw new Error('quota exceeded');
  }
}

describe('composeCustomWordEntry', () => {
  it('prefers rich detailed definitions over the online fallback', () => {
    const result = composeCustomWordEntry(
      'Serendipity',
      details({ definitions: ['n. 意外发现'] }),
      online({ youdao: [{ entry: 'serendipity', explain: 'n. 运气' }] }),
    );

    expect(result).toMatchObject({
      entry: { w: 'Serendipity', t: ['n. 意外发现'], lists: [] },
      source: 'details',
    });
  });

  it('falls back to an exact Youdao title when details are empty', () => {
    const result = composeCustomWordEntry(
      'serendipity',
      details(),
      online({
        youdao: [
          { entry: 'serendipity', explain: 'n. 意外发现' },
          { entry: 'serendipity2', explain: '不相关' },
        ],
      }),
    );

    expect(result?.source).toBe('online');
    expect(result?.entry.t).toEqual(['n. 意外发现']);
  });

  it('ignores related Youdao entries and falls back to English definitions', () => {
    const result = composeCustomWordEntry(
      'serendipity',
      details(),
      online({
        youdao: [{ entry: 'serendip', explain: '相关词' }],
        dictApi: [DICT_API_ENTRY],
      }),
    );

    expect(result?.source).toBe('online');
    expect(result?.entry.t).toEqual([
      'noun The occurrence of a fortunate discovery by chance.',
    ]);
    expect(result?.phonetic).toBe('/ˌserənˈdɪpəti/');
    expect(result?.entry.us).toBeUndefined();
    expect(result?.entry.uk).toBeUndefined();
  });

  it('returns null when no source provides a meaning', () => {
    expect(composeCustomWordEntry('x', details(), online())).toBeNull();
    expect(composeCustomWordEntry('x', null, null)).toBeNull();
  });

  it('deduplicates and caps meanings', () => {
    const result = composeCustomWordEntry(
      'word',
      details({ definitions: ['a', 'a', 'b', 'c', 'd', 'e'] }),
      null,
    );
    expect(result?.entry.t).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('resolveCustomWord', () => {
  it('uses the local dictionary first without calling the network', async () => {
    const local: DictEntry = {
      w: 'Local',
      t: ['本地释义'],
      us: 'ˈloʊkl',
      lists: ['gaokao'],
    };
    let detailsCalled = false;

    const result = await resolveCustomWord('LocalWord', {
      storage: null,
      dictionaryIndex: new Map([['localword', local]]),
      lookupDetails: async () => {
        detailsCalled = true;
        return details();
      },
    });

    expect(detailsCalled).toBe(false);
    expect(result.source).toBe('dictionary');
    expect(result.entry).toBe(local);
    expect(result.phonetic).toBe('ˈloʊkl');
  });

  it('reads a previously cached definition before the network', async () => {
    const storage = new MemoryStorage();
    storage.setItem(
      CACHE_KEY,
      JSON.stringify({
        version: 1,
        entries: {
          cacheword: {
            w: 'cacheword',
            t: ['n. 缓存释义'],
            phonetic: '/kæʃ/',
            at: '2026-12-03T00:00:00.000Z',
          },
        },
      }),
    );

    const result = await resolveCustomWord('CacheWord', {
      storage,
      dictionaryIndex: new Map(),
      lookupDetails: async () => {
        throw new Error('should not be called');
      },
    });

    expect(result.source).toBe('cache');
    expect(result.entry.w).toBe('CacheWord');
    expect(result.entry.t).toEqual(['n. 缓存释义']);
    expect(result.phonetic).toBe('/kæʃ/');
  });

  it('persists successful online resolutions', async () => {
    const storage = new MemoryStorage();

    const result = await resolveCustomWord('persistword', {
      storage,
      dictionaryIndex: new Map(),
      lookupDetails: async () => details({ definitions: ['n. 持久化'] }),
    });

    expect(result.source).toBe('details');
    const raw = storage.getItem(CACHE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw ?? '{}') as {
      entries: Record<string, { t: string[] }>;
    };
    expect(parsed.entries.persistword.t).toEqual(['n. 持久化']);
  });

  it('falls back to the generic online lookup when details are empty', async () => {
    const result = await resolveCustomWord('fallbackword', {
      storage: null,
      dictionaryIndex: new Map(),
      lookupDetails: async () => details(),
      lookupOnline: async () =>
        online({ youdao: [{ entry: 'fallbackword', explain: 'n. 在线回退' }] }),
    });

    expect(result.source).toBe('online');
    expect(result.entry.t).toEqual(['n. 在线回退']);
  });

  it('falls back to the generic online lookup when details throw', async () => {
    const result = await resolveCustomWord('throwword', {
      storage: null,
      dictionaryIndex: new Map(),
      lookupDetails: async () => {
        throw new Error('offline');
      },
      lookupOnline: async () =>
        online({ youdao: [{ entry: 'throwword', explain: 'n. 熔断回退' }] }),
    });

    expect(result.source).toBe('online');
    expect(result.entry.t).toEqual(['n. 熔断回退']);
  });

  it('rejects with a friendly error when every source fails', async () => {
    await expect(
      resolveCustomWord('failword', {
        storage: null,
        dictionaryIndex: new Map(),
        lookupDetails: async () => {
          throw new Error('offline');
        },
        lookupOnline: async () => online(),
      }),
    ).rejects.toThrow('暂时无法获取');
  });

  it('ignores corrupt cache data', async () => {
    const storage = new MemoryStorage();
    storage.setItem(CACHE_KEY, '{not json');

    const result = await resolveCustomWord('corruptword', {
      storage,
      dictionaryIndex: new Map(),
      lookupDetails: async () => details({ definitions: ['ok'] }),
    });

    expect(result.entry.t).toEqual(['ok']);
  });

  it('still resolves when the cache cannot be written', async () => {
    const result = await resolveCustomWord('quotaword', {
      storage: new FailingStorage(),
      dictionaryIndex: new Map(),
      lookupDetails: async () => details({ definitions: ['quota ok'] }),
    });

    expect(result.entry.t).toEqual(['quota ok']);
  });

  it('evicts the oldest cache entries beyond the limit', async () => {
    const storage = new MemoryStorage();
    const entries: Record<string, unknown> = {};
    for (let index = 0; index < 401; index += 1) {
      entries[`old${index}`] = {
        w: `old${index}`,
        t: ['old'],
        phonetic: null,
        at: index === 0 ? '2000-01-01T00:00:00.000Z' : '2026-01-01T00:00:00.000Z',
      };
    }
    storage.setItem(CACHE_KEY, JSON.stringify({ version: 1, entries }));

    await resolveCustomWord('evictword', {
      storage,
      dictionaryIndex: new Map(),
      lookupDetails: async () => details({ definitions: ['new'] }),
    });

    const parsed = JSON.parse(storage.getItem(CACHE_KEY) ?? '{}') as {
      entries: Record<string, unknown>;
    };
    expect(Object.keys(parsed.entries)).toHaveLength(400);
    expect(parsed.entries.evictword).toBeTruthy();
    expect(parsed.entries.old0).toBeUndefined();
  });
});

describe('loadWordExamples', () => {
  it('returns the first two detailed bilingual examples', async () => {
    const examples = await loadWordExamples('exampleword', {
      lookupDetails: async () =>
        details({
          examples: [
            { en: 'One', zh: '一' },
            { en: 'Two', zh: '二' },
            { en: 'Three', zh: '三' },
          ],
        }),
    });

    expect(examples).toEqual([
      { en: 'One', zh: '一' },
      { en: 'Two', zh: '二' },
    ]);
  });

  it('falls back to Free Dictionary example sentences', async () => {
    const examples = await loadWordExamples('apiexample', {
      lookupDetails: async () => details(),
      lookupDictApi: async () => [DICT_API_ENTRY],
    });

    expect(examples).toEqual([
      { en: 'Finding the book was serendipity.', zh: '' },
    ]);
  });

  it('rejects when both example sources fail', async () => {
    await expect(
      loadWordExamples('noexamples', {
        lookupDetails: async () => {
          throw new Error('offline');
        },
        lookupDictApi: async () => {
          throw new Error('offline');
        },
      }),
    ).rejects.toThrow('例句加载失败');
  });
});

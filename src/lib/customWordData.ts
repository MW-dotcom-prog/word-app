import type { DictEntry } from '../types';
import { indexDictionary, loadDictionary } from './data';
import {
  bestPhonetic,
  lookupDictionaryApi,
  lookupOnlineCached,
  type DictionaryApiEntry,
  type OnlineLookupResult,
} from './onlineDict';
import type { StorageLike } from './storage';
import { lookupWordDetails, type WordDetails, type WordExample } from './wordDetails';

export interface CustomWordResolution {
  entry: DictEntry;
  /** Generic IPA when available; never promoted to the US/UK fields. */
  phonetic: string | null;
  source: 'dictionary' | 'cache' | 'details' | 'online';
}

export interface ResolveOptions {
  signal?: AbortSignal;
  /** `null` disables persistence; omit to use window.localStorage. */
  storage?: StorageLike | null;
  dictionaryIndex?: Map<string, DictEntry>;
  lookupDetails?: (word: string) => Promise<WordDetails>;
  lookupOnline?: (word: string, signal?: AbortSignal) => Promise<OnlineLookupResult>;
  lookupDictApi?: (word: string, signal?: AbortSignal) => Promise<DictionaryApiEntry[]>;
}

interface CachedWord {
  w: string;
  t: string[];
  phonetic: string | null;
  at: string;
}

interface CacheFile {
  version: 1;
  entries: Record<string, CachedWord>;
}

const CACHE_KEY = 'shici-custom-words-v1';
const CACHE_VERSION = 1;
const CACHE_LIMIT = 400;
const MAX_MEANINGS = 4;
const MAX_EXAMPLES = 2;
const MAX_CONCURRENT_REQUESTS = 3;
const DETAILS_COOLDOWN_MS = 60_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

// ---------------------------------------------------------------------------
// Request throttling / promise dedupe
// ---------------------------------------------------------------------------

let activeRequests = 0;
const requestWaiters: Array<() => void> = [];

async function withLimit<T>(task: () => Promise<T>): Promise<T> {
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
    await new Promise<void>((resolve) => requestWaiters.push(resolve));
  }
  activeRequests += 1;
  try {
    return await task();
  } finally {
    activeRequests -= 1;
    requestWaiters.shift()?.();
  }
}

const inflightEntries = new Map<string, Promise<CustomWordResolution>>();
const inflightExamples = new Map<string, Promise<WordExample[]>>();

let detailsUnavailableUntil = 0;

// ---------------------------------------------------------------------------
// Local dictionary
// ---------------------------------------------------------------------------

let dictionaryIndexPromise: Promise<Map<string, DictEntry>> | null = null;

function defaultDictionaryIndex(): Promise<Map<string, DictEntry>> {
  dictionaryIndexPromise ??= loadDictionary()
    .then(indexDictionary)
    .catch((error: unknown) => {
      dictionaryIndexPromise = null;
      throw error;
    });
  return dictionaryIndexPromise;
}

// ---------------------------------------------------------------------------
// Persistent definition cache
// ---------------------------------------------------------------------------

const cacheByStorage = new WeakMap<StorageLike, Map<string, CachedWord>>();

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function parseCachedWord(value: unknown): CachedWord | null {
  if (!isRecord(value)) return null;
  if (!isNonEmptyString(value.w)) return null;
  if (!Array.isArray(value.t)) return null;
  const t = value.t.filter(isNonEmptyString).slice(0, MAX_MEANINGS);
  if (t.length === 0) return null;
  const phonetic =
    value.phonetic === null || typeof value.phonetic === 'string'
      ? value.phonetic
      : null;
  const at = typeof value.at === 'string' ? value.at : '';
  return { w: value.w.trim(), t, phonetic, at };
}

function readCache(storage: StorageLike | null): Map<string, CachedWord> {
  if (!storage) return new Map();
  const existing = cacheByStorage.get(storage);
  if (existing) return existing;

  const cache = new Map<string, CachedWord>();
  try {
    const raw = storage.getItem(CACHE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && parsed.version === CACHE_VERSION && isRecord(parsed.entries)) {
        for (const [key, value] of Object.entries(parsed.entries)) {
          const entry = parseCachedWord(value);
          if (entry) cache.set(key, entry);
        }
      }
    }
  } catch {
    // Corrupt or unavailable storage: fall back to an empty in-memory cache.
  }
  cacheByStorage.set(storage, cache);
  return cache;
}

function writeCache(storage: StorageLike | null, cache: Map<string, CachedWord>): void {
  if (!storage) return;
  if (cache.size > CACHE_LIMIT) {
    const sorted = [...cache.entries()].sort((a, b) => a[1].at.localeCompare(b[1].at));
    for (const [key] of sorted.slice(0, sorted.length - CACHE_LIMIT)) cache.delete(key);
  }
  const file: CacheFile = { version: CACHE_VERSION, entries: Object.fromEntries(cache) };
  try {
    storage.setItem(CACHE_KEY, JSON.stringify(file));
  } catch {
    // Quota or private mode: the in-memory map still helps this session.
  }
}

// ---------------------------------------------------------------------------
// Composition (pure, exported for tests)
// ---------------------------------------------------------------------------

function pushMeaning(target: string[], value: string): boolean {
  const text = value.trim();
  if (!text || target.includes(text)) return false;
  target.push(text);
  return target.length >= MAX_MEANINGS;
}

/**
 * Build a displayable entry from the rich Youdao response and/or the generic
 * online fallback. Chinese meanings win; English definitions are last resort.
 */
export function composeCustomWordEntry(
  word: string,
  details: WordDetails | null,
  online: OnlineLookupResult | null,
): CustomWordResolution | null {
  const display = word.trim();
  const meanings: string[] = [];
  let source: 'details' | 'online' = 'details';

  if (details) {
    for (const line of details.definitions) {
      if (pushMeaning(meanings, line)) break;
    }
  }

  if (meanings.length === 0 && online) {
    const normalized = display.toLowerCase();
    const exact = online.youdao.filter(
      (item) => item.entry.trim().toLowerCase() === normalized,
    );
    for (const item of exact) {
      if (pushMeaning(meanings, item.explain)) break;
    }
    if (meanings.length > 0) source = 'online';
  }

  if (meanings.length === 0 && online) {
    for (const entry of online.dictApi) {
      for (const meaning of entry.meanings ?? []) {
        for (const definition of meaning.definitions.slice(0, 2)) {
          const text = [meaning.partOfSpeech, definition.definition]
            .filter(Boolean)
            .join(' ')
            .trim();
          if (pushMeaning(meanings, text)) break;
        }
        if (meanings.length >= MAX_MEANINGS) break;
      }
      if (meanings.length >= MAX_MEANINGS) break;
    }
    if (meanings.length > 0) source = 'online';
  }

  if (meanings.length === 0) return null;

  let phonetic: string | null = null;
  if (online) {
    for (const entry of online.dictApi) {
      phonetic = bestPhonetic(entry);
      if (phonetic) break;
    }
  }

  return {
    entry: { w: display, t: meanings, lists: [] },
    phonetic,
    source,
  };
}

function collectApiExamples(entries: DictionaryApiEntry[]): WordExample[] {
  const examples: WordExample[] = [];
  for (const entry of entries) {
    for (const meaning of entry.meanings ?? []) {
      for (const definition of meaning.definitions) {
        if (!definition.example) continue;
        if (examples.some((item) => item.en === definition.example)) continue;
        examples.push({ en: definition.example, zh: '' });
        if (examples.length >= MAX_EXAMPLES) return examples;
      }
    }
  }
  return examples;
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

async function resolveUncached(
  display: string,
  key: string,
  options: ResolveOptions,
): Promise<CustomWordResolution> {
  let dictionaryIndex: Map<string, DictEntry> | null = options.dictionaryIndex ?? null;
  if (!dictionaryIndex) {
    try {
      dictionaryIndex = await defaultDictionaryIndex();
    } catch {
      dictionaryIndex = null;
    }
  }

  const local = dictionaryIndex?.get(key);
  if (local) {
    return {
      entry: local,
      phonetic: local.us ?? local.uk ?? null,
      source: 'dictionary',
    };
  }

  const storage =
    options.storage === undefined ? defaultStorage() : options.storage;
  const cache = readCache(storage);
  const cached = cache.get(key);
  if (cached) {
    return {
      entry: { w: display, t: cached.t, lists: [] },
      phonetic: cached.phonetic,
      source: 'cache',
    };
  }

  const detailsLookup = options.lookupDetails ?? lookupWordDetails;
  const bypassCooldown = Boolean(options.lookupDetails);
  let details: WordDetails | null = null;

  if (!bypassCooldown && Date.now() < detailsUnavailableUntil) {
    details = null;
  } else {
    try {
      details = await withLimit(() => detailsLookup(display));
    } catch {
      if (!bypassCooldown) detailsUnavailableUntil = Date.now() + DETAILS_COOLDOWN_MS;
      details = null;
    }
  }

  let online: OnlineLookupResult | null = null;
  if (!details || details.definitions.length === 0) {
    const onlineLookup = options.lookupOnline ?? lookupOnlineCached;
    try {
      online = await withLimit(() => onlineLookup(display, options.signal));
    } catch {
      online = null;
    }
  }

  const resolution = composeCustomWordEntry(display, details, online);
  if (!resolution) {
    throw new Error(`暂时无法获取「${display}」的释义，请检查网络后重试`);
  }

  cache.set(key, {
    w: display,
    t: resolution.entry.t,
    phonetic: resolution.phonetic,
    at: new Date().toISOString(),
  });
  writeCache(storage, cache);

  return resolution;
}

/**
 * Resolve a word to a displayable entry. Local dictionary words never hit the
 * network; everything else uses rich Youdao details first, then the generic
 * online fallback, then the device cache.
 */
export function resolveCustomWord(
  word: string,
  options: ResolveOptions = {},
): Promise<CustomWordResolution> {
  const display = word.trim();
  const key = display.toLowerCase();
  if (!key) return Promise.reject(new Error('缺少单词'));

  const existing = inflightEntries.get(key);
  if (existing) return existing;

  const promise = resolveUncached(display, key, options).catch((error: unknown) => {
    inflightEntries.delete(key);
    throw error;
  });
  inflightEntries.set(key, promise);
  return promise;
}

/**
 * First 1–2 bilingual examples for a word. Reuses the same rich-details promise
 * cache as WordDetailsSection, so the card and the expandable section share one
 * request.
 */
export function loadWordExamples(
  word: string,
  options: ResolveOptions = {},
): Promise<WordExample[]> {
  const display = word.trim();
  const key = display.toLowerCase();
  if (!key) return Promise.resolve([]);

  const existing = inflightExamples.get(key);
  if (existing) return existing;

  const promise = (async () => {
    const detailsLookup = options.lookupDetails ?? lookupWordDetails;
    const bypassCooldown = Boolean(options.lookupDetails);
    let hadSuccess = false;

    if (bypassCooldown || Date.now() >= detailsUnavailableUntil) {
      try {
        const details = await withLimit(() => detailsLookup(display));
        hadSuccess = true;
        if (details.examples.length > 0) {
          return details.examples.slice(0, MAX_EXAMPLES);
        }
      } catch {
        if (!bypassCooldown) detailsUnavailableUntil = Date.now() + DETAILS_COOLDOWN_MS;
      }
    }

    const dictApiLookup = options.lookupDictApi ?? lookupDictionaryApi;
    try {
      const entries = await withLimit(() => dictApiLookup(display, options.signal));
      hadSuccess = true;
      const examples = collectApiExamples(entries);
      if (examples.length > 0) return examples;
    } catch {
      // fall through
    }

    if (!hadSuccess) throw new Error('例句加载失败，请检查网络后重试');
    return [];
  })().catch((error: unknown) => {
    inflightExamples.delete(key);
    throw error;
  });

  inflightExamples.set(key, promise);
  return promise;
}

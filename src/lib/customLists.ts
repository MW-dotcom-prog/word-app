import type { CustomWordList } from '../types';

export const MAX_CUSTOM_LISTS = 20;
export const MAX_WORDS_PER_LIST = 2000;
export const MAX_CUSTOM_WORDS_TOTAL = 10000;
export const MAX_CUSTOM_LIST_NAME = 40;
export const MAX_CUSTOM_WORD_LENGTH = 64;
export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;

const CUSTOM_LIST_ID_PATTERN = /^custom-[A-Za-z0-9-]{6,64}$/;
const LATIN_LETTER_PATTERN = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/;
const WORD_CHAR_PATTERN = /^[A-Za-z\u00C0-\u024F\u1E00-\u1EFF0-9'\u2019.\- ]+$/;
const CJK_PATTERN = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const UNICODE_SPACE_PATTERN = /[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g;
const QUOTE_EDGE_PATTERN = /^["\u201C\u201D'\u2018\u2019]+|["\u201C\u201D'\u2018\u2019]+$/g;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** Stable lookup key: progress, favorites and dedupe all use this form. */
export function wordKey(word: string): string {
  return word.trim().toLowerCase();
}

/**
 * Normalize one word/phrase from a file, storage or cloud payload. Returns the
 * display form (original casing preserved) or null when the token is unusable.
 */
export function normalizeWord(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;

  let value = raw.replace(/^\uFEFF/, '').normalize('NFC').replace(/’/g, "'").trim();
  value = value.replace(QUOTE_EDGE_PATTERN, '').trim();
  value = value.replace(UNICODE_SPACE_PATTERN, ' ');
  value = value.replace(/\s+/g, ' ').trim();

  // Tolerate pasted lists such as "1. apple", "- apple" or "• apple".
  value = value.replace(/^(?:[-*•·]|\d{1,3}[.)、])\s+/, '').trim();

  // Tolerate "apple 苹果" / "take off 起飞" by cutting at the first CJK char.
  const cjkIndex = value.search(CJK_PATTERN);
  if (cjkIndex >= 0) value = value.slice(0, cjkIndex).trim();
  value = value.replace(/[,;:，；：、。]+$/, '').trim();

  if (!value || value.length > MAX_CUSTOM_WORD_LENGTH) return null;
  if (hasControlChar(value)) return null;
  if (!WORD_CHAR_PATTERN.test(value)) return null;
  if (!LATIN_LETTER_PATTERN.test(value)) return null;
  return value;
}

export function createCustomListId(): string {
  const cryptoObject = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
    return `custom-${cryptoObject.randomUUID()}`;
  }
  return `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeCustomList(value: unknown): CustomWordList | null {
  if (!isRecord(value)) return null;

  const id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!CUSTOM_LIST_ID_PATTERN.test(id)) return null;

  const rawName = typeof value.name === 'string' ? value.name.trim() : '';
  const name = (rawName || '未命名词库').slice(0, MAX_CUSTOM_LIST_NAME);
  const createdAt = typeof value.createdAt === 'string' ? value.createdAt.trim() : '';

  const words: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value.words)) {
    for (const rawWord of value.words) {
      const word = normalizeWord(rawWord);
      if (!word) continue;
      const key = wordKey(word);
      if (seen.has(key)) continue;
      seen.add(key);
      words.push(word);
      if (words.length >= MAX_WORDS_PER_LIST) break;
    }
  }
  if (words.length === 0) return null;

  return { id, name, createdAt, words };
}

/** Validate an untrusted list payload (local storage or cloud sync). */
export function normalizeCustomLists(value: unknown): CustomWordList[] {
  if (!Array.isArray(value)) return [];

  const lists: CustomWordList[] = [];
  const ids = new Set<string>();
  let totalWords = 0;

  for (const item of value) {
    if (lists.length >= MAX_CUSTOM_LISTS) break;
    const list = normalizeCustomList(item);
    if (!list || ids.has(list.id)) continue;

    const remaining = MAX_CUSTOM_WORDS_TOTAL - totalWords;
    if (remaining <= 0) break;
    const words = list.words.length > remaining ? list.words.slice(0, remaining) : list.words;
    if (words.length === 0) continue;

    lists.push({ ...list, words });
    ids.add(list.id);
    totalWords += words.length;
  }

  return lists;
}

/** Append a validated list, enforcing all caps. Returns null when rejected. */
export function addCustomList(
  lists: CustomWordList[],
  candidate: unknown,
): CustomWordList[] | null {
  const list = normalizeCustomList(candidate);
  if (!list) return null;
  if (lists.length >= MAX_CUSTOM_LISTS) return null;
  if (lists.some((item) => item.id === list.id)) return null;

  const totalWords = lists.reduce((sum, item) => sum + item.words.length, 0);
  if (totalWords + list.words.length > MAX_CUSTOM_WORDS_TOTAL) return null;

  return [...lists, list];
}

export function customListKeys(list: CustomWordList): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const word of list.words) {
    const key = wordKey(word);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/** Lowercase key -> original display form, first occurrence wins. */
export function customWordDisplayMap(lists: CustomWordList[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const list of lists) {
    for (const word of list.words) {
      const key = wordKey(word);
      if (key && !map.has(key)) map.set(key, word);
    }
  }
  return map;
}

export function findCustomList(
  lists: CustomWordList[],
  id: string,
): CustomWordList | null {
  return lists.find((list) => list.id === id) ?? null;
}

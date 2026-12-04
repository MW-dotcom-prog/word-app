import type {
  AppState,
  CustomWordList,
  DataMeta,
  WordListMeta,
  WordProgress,
} from '../types';
import { customListKeys, findCustomList } from './customLists';
import { loadListKeys } from './data';

export interface ListSummary {
  id: string;
  name: string;
  short: string;
  description: string;
  count: number;
  kind: 'builtin' | 'custom';
}

export interface ActiveListInfo extends ListSummary {
  customList: CustomWordList | null;
  metaList: WordListMeta | null;
}

function builtinSummary(list: WordListMeta): ListSummary {
  return {
    id: list.id,
    name: list.name,
    short: list.short,
    description: list.description,
    count: list.count,
    kind: 'builtin',
  };
}

function customSummary(list: CustomWordList): ListSummary {
  const name = list.name || '自定义词库';
  const short = Array.from(name).slice(0, 2).join('') || '自定';
  const date = list.createdAt.slice(0, 10);
  return {
    id: list.id,
    name,
    short,
    description: date ? `自定义词库 · 导入于 ${date}` : '自定义词库',
    count: list.words.length,
    kind: 'custom',
  };
}

/** Built-in lists first, then user-imported lists. */
export function listSummaries(meta: DataMeta | null, state: AppState): ListSummary[] {
  const builtins = meta?.lists.map(builtinSummary) ?? [];
  return [...builtins, ...state.customLists.map(customSummary)];
}

/**
 * Resolve the active list, falling back to the first built-in list when the
 * stored id no longer exists. A custom active list works even before meta.json
 * has loaded.
 */
export function resolveActiveList(
  meta: DataMeta | null,
  state: AppState,
): ActiveListInfo | null {
  const id = state.settings.activeListId;

  const customList = findCustomList(state.customLists, id);
  if (customList) {
    return { ...customSummary(customList), customList, metaList: null };
  }

  const metaList = meta?.lists.find((list) => list.id === id) ?? meta?.lists[0] ?? null;
  if (metaList) {
    return { ...builtinSummary(metaList), customList: null, metaList };
  }
  return null;
}

/** Lowercased keys for either a built-in list file or an imported list. */
export function loadKeysForList(state: AppState, listId: string): Promise<string[]> {
  const customList = findCustomList(state.customLists, listId);
  if (customList) return Promise.resolve(customListKeys(customList));
  if (listId.startsWith('custom-')) return Promise.resolve([]);
  return loadListKeys(listId);
}

/**
 * Union of every known word (built-in + imported). Progress keys outside the
 * union (orphans from deleted lists) are deliberately excluded.
 */
export function getKnownWordTotals(
  builtinKeys: Record<string, string[]>,
  customLists: CustomWordList[],
  progress: Record<string, WordProgress>,
): { learned: number; total: number } {
  const keys = new Set<string>();

  for (const listKeys of Object.values(builtinKeys)) {
    for (const key of listKeys) keys.add(key.toLowerCase());
  }
  for (const list of customLists) {
    for (const key of customListKeys(list)) keys.add(key);
  }

  let learned = 0;
  for (const key of keys) {
    if (progress[key]) learned += 1;
  }
  return { learned, total: keys.size };
}

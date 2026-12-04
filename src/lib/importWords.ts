import {
  MAX_CUSTOM_LIST_NAME,
  MAX_IMPORT_FILE_BYTES,
  MAX_WORDS_PER_LIST,
  normalizeWord,
  wordKey,
} from './customLists';

export type ImportFormat = 'txt' | 'csv' | 'json' | 'image';

export interface ImportStats {
  /** English word candidates extracted from the file. */
  total: number;
  /** Unique valid words accepted (capped at MAX_WORDS_PER_LIST). */
  accepted: number;
  duplicates: number;
  invalid: number;
  invalidSamples: string[];
  /** Unique valid words beyond MAX_WORDS_PER_LIST. */
  overflow: number;
}

export type ParseImportResult =
  | { ok: true; format: ImportFormat; words: string[]; stats: ImportStats }
  | { ok: false; error: string };

const CSV_HEADERS = new Set([
  'word',
  'words',
  'term',
  'vocabulary',
  '单词',
  '英文',
  '英文单词',
]);

const OCR_LIGATURES: Record<string, string> = {
  'ﬁ': 'fi',
  'ﬂ': 'fl',
  'ﬀ': 'ff',
  'ﬃ': 'ffi',
  'ﬄ': 'ffl',
};

const OCR_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'than', 'so', 'to', 'of',
  'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'into', 'onto', 'about',
  'over', 'under', 'after', 'before', 'between', 'through', 'during', 'without',
  'within', 'up', 'down', 'out', 'off', 'again', 'further', 'once', 'here',
  'there', 'when', 'where', 'why', 'how', 'all', 'any', 'both', 'each', 'few',
  'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'not', 'only', 'own',
  'same', 'too', 'very', 'can', 'could', 'will', 'would', 'shall', 'should',
  'may', 'might', 'must', 'is', 'am', 'are', 'was', 'were', 'be', 'been',
  'being', 'have', 'has', 'had', 'having', 'do', 'does', 'did', 'doing', 'i',
  'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
  'my', 'your', 'his', 'its', 'our', 'their', 'this', 'that', 'these', 'those',
  'who', 'whom', 'which', 'what', 'whose',
]);

const OCR_LATIN_WORD_PATTERN =
  /[A-Za-zÀ-ɏḀ-ỿ][A-Za-zÀ-ɏḀ-ỿ'’-]*/g;
const OCR_CJK_PATTERN = /[㐀-鿿豈-﫿]/;
const OCR_IPA_PATTERN = /\s+[əɪʊɛæɑɒɔʌɜɚɝθðʃʒŋˈˌː].*$/;
const OCR_POS_SUFFIX =
  /\s*(?:\((?:n|v|vt|vi|adj|adv|prep|pron|conj|num|art|int)\.?\)|\b(?:n|v|vt|vi|adj|adv|prep|pron|conj|num|art|int)\.)\s*$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function formatFromName(fileName: string): ImportFormat | null {
  const match = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  if (!match) return null;
  const extension = match[1].toLowerCase();
  return extension === 'txt' || extension === 'csv' || extension === 'json'
    ? extension
    : null;
}

/** Filename without extension, ready to use as a default list name. */
export function suggestedListName(fileName: string): string {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (base || '我的词库').slice(0, MAX_CUSTOM_LIST_NAME).trim() || '我的词库';
}

/** RFC-4180-ish CSV reader; keeps all cells, quoted commas/newlines included. */
function parseCsvRows(content: string): { rows: string[][]; error?: string } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let index = 0;

  while (index < content.length) {
    const char = content[index];

    if (inQuotes) {
      if (char === '"') {
        if (content[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
      } else {
        field += char;
      }
      index += 1;
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === ',') {
      row.push(field);
      field = '';
      index += 1;
      continue;
    }
    if (char === '\r' || char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (char === '\r' && content[index + 1] === '\n') index += 1;
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }

  if (inQuotes) return { rows: [], error: 'CSV 格式错误：存在未闭合的引号' };

  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return { rows };
}

function csvCellCandidates(cell: string): string[] {
  // Newlines inside a quoted cell are treated as spaces, not as new entries.
  return mixedTextCandidates(cell.replace(/[\r\n]+/g, ' '), {
    splitLongSegments: false,
  });
}

function csvCandidates(content: string): { candidates: string[]; error?: string } {
  const parsed = parseCsvRows(content);
  if (parsed.error) return { candidates: [], error: parsed.error };

  const rows = parsed.rows;
  if (rows.length === 0) return { candidates: [] };

  // Prefer a conventional word header (word / 单词 / 英文 ...).
  let headerRow = -1;
  let headerColumn = -1;
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 3); rowIndex += 1) {
    const cells = rows[rowIndex];
    for (let column = 0; column < cells.length; column += 1) {
      if (CSV_HEADERS.has(cells[column].trim().toLowerCase())) {
        headerRow = rowIndex;
        headerColumn = column;
        break;
      }
    }
    if (headerRow >= 0) break;
  }

  const dataRows = rows.slice(headerRow >= 0 ? headerRow + 1 : 0);
  if (dataRows.length === 0) return { candidates: [] };

  const extractColumn = (column: number): string[] => {
    const candidates: string[] = [];
    for (const row of dataRows) {
      const cell = row[column] ?? '';
      if (cell.trim()) candidates.push(...csvCellCandidates(cell));
    }
    return candidates;
  };

  if (headerColumn >= 0) {
    const fromHeader = extractColumn(headerColumn);
    if (fromHeader.length > 0) return { candidates: fromHeader };
  }

  // No usable header: score every column by the number of rows that yield
  // English words. This handles files like "序号,单词,释义" or "中文,英文".
  const columnCount = dataRows.reduce(
    (max, row) => Math.max(max, row.length),
    0,
  );
  let bestColumn = 0;
  let bestScore = -1;
  for (let column = 0; column < columnCount; column += 1) {
    let score = 0;
    for (const row of dataRows) {
      if (csvCellCandidates(row[column] ?? '').length > 0) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestColumn = column;
    }
  }

  return { candidates: extractColumn(bestColumn) };
}

interface JsonItem {
  raw: string;
  isWord: boolean;
}

function jsonItems(content: string): JsonItem[] {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    throw new Error('JSON 格式错误，请检查文件内容');
  }

  let items: unknown[];
  if (Array.isArray(data)) {
    items = data;
  } else if (isRecord(data) && Array.isArray(data.words)) {
    items = data.words;
  } else {
    throw new Error('JSON 需要是单词数组，或包含 words 数组的对象');
  }

  return items.map((item) => {
    if (typeof item === 'string') return { raw: item, isWord: true };
    if (isRecord(item)) {
      for (const key of ['word', 'w', 'term'] as const) {
        const value = item[key];
        if (typeof value === 'string') return { raw: value, isWord: true };
      }
    }
    if (item === null) return { raw: 'null', isWord: false };
    if (typeof item === 'object') {
      return { raw: JSON.stringify(item).slice(0, 80), isWord: false };
    }
    return { raw: String(item), isWord: false };
  });
}

function cleanMixedSegment(raw: string): string {
  let value = raw.trim();
  value = value.replace(/^[|¦_~=—–-]+\s*/, '').trim();
  value = value.replace(/^(?:[-*•·]|\d{1,3}[.)、])\s*/, '').trim();
  value = value.replace(/^\d{1,3}[.)、]\s*/, '').trim();

  // Keep the first Latin-script segment of a mixed line. This handles both
  // "abandon 放弃" and "放弃 abandon", while dropping Chinese-only segments.
  const latinSegments = value.split(OCR_CJK_PATTERN).map((segment) => segment.trim());
  value =
    latinSegments.find(
      (segment) => (segment.match(OCR_LATIN_WORD_PATTERN) ?? []).length > 0,
    ) ?? '';

  // Cut phonetic transcriptions: "abandon /əˈbændən/", "abandon [...]".
  value = value.replace(/\s+\/[^/]*\/?\s*$/, '').trim();
  value = value.replace(/\s+\[[^\]]*\]?\s*$/, '').trim();
  value = value.replace(OCR_IPA_PATTERN, '').trim();

  value = value.replace(OCR_POS_SUFFIX, '').trim();
  value = value.replace(/[,;:，；：、。.!?[(|¦—–]+\s*$/, '').trim();
  return value;
}

function mixedTextCandidates(
  content: string,
  options: { splitLongSegments?: boolean } = {},
): string[] {
  const candidates: string[] = [];
  // OCR text may contain sentences; file entries may legitimately be long
  // phrases, so files disable sentence splitting.
  const splitLongSegments = options.splitLongSegments ?? true;

  // NFKC turns full-width Latin/digits (common in Chinese OCR output) into
  // normal ASCII and expands most ligatures.
  const normalized = content
    .normalize('NFKC')
    .replace(/[ﬁﬂﬀﬃﬄ]/g, (char) => OCR_LIGATURES[char] ?? char);

  for (const rawLine of normalized.split(/\r\n|\n|\r/)) {
    const line = rawLine.replace(/ /g, ' ').trim();
    if (!line || line.startsWith('#')) continue;

    const columns = line
      .split(/\t+|\s{2,}/)
      .map((column) => column.trim())
      .filter(Boolean);

    for (const column of columns) {
      const segments = column
        .split(/[,;，；、•·]\s*/)
        .map((segment) => segment.trim())
        .filter(Boolean);

      for (const segment of segments) {
        const cleaned = cleanMixedSegment(segment);
        if (!cleaned) continue;
        const words = cleaned.match(OCR_LATIN_WORD_PATTERN) ?? [];
        if (words.length === 0) continue;

        if (words.length <= 4 || !splitLongSegments) {
          candidates.push(cleaned);
        } else {
          for (const word of words) {
            if (!OCR_STOPWORDS.has(word.toLowerCase())) candidates.push(word);
          }
        }
      }
    }
  }

  return candidates;
}

function buildResult(format: ImportFormat, candidates: string[]): ParseImportResult {
  const words: string[] = [];
  const seen = new Set<string>();
  const invalidSamples: string[] = [];
  let duplicates = 0;
  let invalid = 0;
  let overflow = 0;

  for (const raw of candidates) {
    const word = normalizeWord(raw);
    if (!word) {
      invalid += 1;
      if (invalidSamples.length < 3) invalidSamples.push(raw.trim().slice(0, 40));
      continue;
    }
    const key = wordKey(word);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    if (words.length >= MAX_WORDS_PER_LIST) {
      overflow += 1;
      continue;
    }
    seen.add(key);
    words.push(word);
  }

  if (words.length === 0) {
    return {
      ok: false,
      error:
        format === 'image'
          ? '没有识别到有效单词，可以修改识别文字后重试'
          : '没有识别到有效单词，请检查文件格式（每行一个英文单词或短语）',
    };
  }

  return {
    ok: true,
    format,
    words,
    stats: {
      total: candidates.length,
      accepted: words.length,
      duplicates,
      invalid,
      invalidSamples,
      overflow,
    },
  };
}

/**
 * Extract English word candidates from mixed Chinese/English content. Short
 * segments (1–4 words) are kept as phrases; long segments are split into
 * individual words with common stopwords removed. Used by both OCR text and
 * text-like file formats.
 */
export function parseOcrText(content: string): ParseImportResult {
  if (content.length > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, error: '识别文字过多，请精简后再试' };
  }
  return buildResult('image', mixedTextCandidates(content));
}

export function parseWordFile(fileName: string, content: string): ParseImportResult {
  if (content.length > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, error: '文件太大，请控制在 2 MB 以内' };
  }

  const format = formatFromName(fileName);
  if (!format) {
    return { ok: false, error: '仅支持 .txt、.csv 或 .json 文件' };
  }

  const normalizedContent = content.replace(/^﻿/, '');
  let candidates: string[];
  try {
    if (format === 'txt') {
      candidates = mixedTextCandidates(normalizedContent, {
        splitLongSegments: false,
      });
    } else if (format === 'csv') {
      const result = csvCandidates(normalizedContent);
      if (result.error) return { ok: false, error: result.error };
      candidates = result.candidates;
    } else {
      candidates = jsonItems(normalizedContent).flatMap((item) => {
        if (!item.isWord) return [item.raw];
        const extracted = mixedTextCandidates(
          item.raw.replace(/[\r\n]+/g, ' '),
          { splitLongSegments: false },
        );
        return extracted.length > 0 ? extracted : [item.raw];
      });
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '文件解析失败',
    };
  }

  return buildResult(format, candidates);
}

/**
 * Conservative spelling correction for OCR output using the bundled exam
 * dictionary. One-edit candidates are preferred; if none exist, a single
 * unambiguous two-edit candidate is accepted (e.g. "tenific" -> "terrific",
 * where OCR dropped one r and read the other as n). Ambiguous words, short
 * words and acronyms are left untouched.
 */

export interface OcrCorrection {
  original: string;
  corrected: string;
}

type DictionaryIndex = Map<string, string[]>;

const MIN_CORRECTABLE_LENGTH = 5;
const WORD_PATTERN = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
const PURE_WORD_PATTERN = /^[A-Za-z]+$/;
const LOWERCASE_WORD_PATTERN = /^[a-z]+$/;
const TITLECASE_WORD_PATTERN = /^[A-Z][a-z]+$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

function caseLike(original: string, correctedLower: string): string {
  if (TITLECASE_WORD_PATTERN.test(original)) {
    return correctedLower.charAt(0).toUpperCase() + correctedLower.slice(1);
  }
  return correctedLower;
}

function buildDictionaryIndex(dictionary: Set<string>): DictionaryIndex {
  const index: DictionaryIndex = new Map();
  for (const word of dictionary) {
    const first = word[0];
    if (!first) continue;
    const bucket = index.get(first);
    if (bucket) bucket.push(word);
    else index.set(first, [word]);
  }
  return index;
}

/** Damerau-Levenshtein distance with early exit once `max` is exceeded. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;

  let previousPrevious = new Array<number>(b.length + 1).fill(0);
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);

  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    let rowMinimum = row;

    for (let column = 1; column <= b.length; column += 1) {
      const substitution = a[row - 1] === b[column - 1] ? 0 : 1;
      let value = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + substitution,
      );
      if (
        row > 1 &&
        column > 1 &&
        a[row - 1] === b[column - 2] &&
        a[row - 2] === b[column - 1]
      ) {
        value = Math.min(value, previousPrevious[column - 2] + 1);
      }
      current[column] = value;
      if (value < rowMinimum) rowMinimum = value;
    }

    if (rowMinimum > max) return max + 1;
    previousPrevious = previous;
    previous = current;
  }

  return previous[b.length];
}

function findTwoEditCorrection(
  lower: string,
  index: DictionaryIndex,
): string | null {
  const candidates = index.get(lower[0]);
  if (!candidates) return null;

  let match: string | null = null;
  for (const candidate of candidates) {
    if (candidate === lower) continue;
    if (Math.abs(candidate.length - lower.length) > 1) continue;
    if (editDistance(lower, candidate, 2) !== 2) continue;
    if (match !== null) return null;
    match = candidate;
  }
  return match;
}

function findCorrection(
  word: string,
  dictionary: Set<string>,
  index: DictionaryIndex,
): string | null {
  if (!PURE_WORD_PATTERN.test(word)) return null;
  if (word.length < MIN_CORRECTABLE_LENGTH) return null;
  if (!LOWERCASE_WORD_PATTERN.test(word) && !TITLECASE_WORD_PATTERN.test(word)) {
    return null;
  }

  const lower = word.toLowerCase();
  if (dictionary.has(lower)) return null;

  const candidates = new Set<string>();

  // Substitutions and transpositions keep the length and the first letter.
  for (let position = 1; position < lower.length; position += 1) {
    for (const letter of ALPHABET) {
      if (letter === lower[position]) continue;
      const candidate =
        lower.slice(0, position) + letter + lower.slice(position + 1);
      if (dictionary.has(candidate)) candidates.add(candidate);
    }
  }
  for (let position = 1; position < lower.length - 1; position += 1) {
    const candidate =
      lower.slice(0, position) +
      lower[position + 1] +
      lower[position] +
      lower.slice(position + 2);
    if (dictionary.has(candidate)) candidates.add(candidate);
  }

  // Dropped/extra letters are riskier; only use them when no same-length
  // candidate exists.
  if (candidates.size === 0) {
    for (let position = 1; position < lower.length; position += 1) {
      const candidate = lower.slice(0, position) + lower.slice(position + 1);
      if (dictionary.has(candidate)) candidates.add(candidate);
    }
    for (let position = 1; position <= lower.length; position += 1) {
      for (const letter of ALPHABET) {
        const candidate =
          lower.slice(0, position) + letter + lower.slice(position);
        if (dictionary.has(candidate)) candidates.add(candidate);
      }
    }
  }

  if (candidates.size === 1) return caseLike(word, [...candidates][0]);
  if (candidates.size > 1) return null;

  const twoEditCandidate = findTwoEditCorrection(lower, index);
  return twoEditCandidate ? caseLike(word, twoEditCandidate) : null;
}

/**
 * Return a dictionary-backed correction, or null when the word is already
 * known, too short, not a plain word, an acronym, mixed-case, or ambiguous.
 */
export function findOcrCorrection(
  word: string,
  dictionary: Set<string>,
): string | null {
  return findCorrection(word, dictionary, buildDictionaryIndex(dictionary));
}

/**
 * Correct plain English tokens in OCR text. Punctuation and non-English text
 * are preserved; the returned list drives the "已自动纠正" UI notice.
 */
/** Correct a parsed word/phrase list, deduping any words that converge. */
export function correctWordList(
  words: string[],
  dictionary: Set<string>,
): { words: string[]; corrections: OcrCorrection[] } {
  const index = buildDictionaryIndex(dictionary);
  const corrections: OcrCorrection[] = [];
  const seenCorrections = new Set<string>();
  const correctedWords: string[] = [];
  const seenWords = new Set<string>();

  for (const word of words) {
    const corrected = word.replace(WORD_PATTERN, (token) => {
      const replacement = findCorrection(token, dictionary, index);
      if (!replacement) return token;
      const key = `${token}->${replacement}`;
      if (!seenCorrections.has(key)) {
        seenCorrections.add(key);
        corrections.push({ original: token, corrected: replacement });
      }
      return replacement;
    });

    const key = corrected.toLowerCase();
    if (!key || seenWords.has(key)) continue;
    seenWords.add(key);
    correctedWords.push(corrected);
  }

  return { words: correctedWords, corrections };
}

export function correctOcrText(
  text: string,
  dictionary: Set<string>,
): { text: string; corrections: OcrCorrection[] } {
  const index = buildDictionaryIndex(dictionary);
  const corrections: OcrCorrection[] = [];
  const seen = new Set<string>();

  const correctedText = text
    .split('\n')
    .map((line) =>
      line.replace(WORD_PATTERN, (token) => {
        const corrected = findCorrection(token, dictionary, index);
        if (!corrected) return token;
        const key = `${token}->${corrected}`;
        if (!seen.has(key)) {
          seen.add(key);
          corrections.push({ original: token, corrected });
        }
        return corrected;
      }),
    )
    .join('\n');

  return { text: correctedText, corrections };
}

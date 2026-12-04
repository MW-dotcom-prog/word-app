import { describe, expect, it } from 'vitest';
import {
  correctOcrText,
  correctWordList,
  findOcrCorrection,
} from '../src/lib/ocrCorrection';

const DICTIONARY = new Set([
  'abandon',
  'ability',
  'resilience',
  'serendipity',
  'terrific',
  'take',
  'off',
]);

describe('findOcrCorrection', () => {
  it('leaves dictionary words alone', () => {
    expect(findOcrCorrection('resilience', DICTIONARY)).toBeNull();
  });

  it('fixes a single substituted letter', () => {
    expect(findOcrCorrection('abilitv', DICTIONARY)).toBe('ability');
  });

  it('fixes an adjacent transposition', () => {
    expect(findOcrCorrection('abnadon', DICTIONARY)).toBe('abandon');
  });

  it('fixes a dropped letter when no same-length candidate exists', () => {
    expect(findOcrCorrection('resilence', DICTIONARY)).toBe('resilience');
  });

  it('fixes a two-edit OCR error when the match is unique', () => {
    expect(findOcrCorrection('tenific', DICTIONARY)).toBe('terrific');
  });

  it('preserves title case', () => {
    expect(findOcrCorrection('Abandou', DICTIONARY)).toBe('Abandon');
    expect(findOcrCorrection('Tenific', DICTIONARY)).toBe('Terrific');
  });

  it('skips short words, acronyms, mixed case and non-words', () => {
    expect(findOcrCorrection('cat', new Set(['cat', 'cut']))).toBeNull();
    expect(findOcrCorrection('ABANDON', DICTIONARY)).toBeNull();
    expect(findOcrCorrection('AbAnDon', DICTIONARY)).toBeNull();
    expect(findOcrCorrection("don't", DICTIONARY)).toBeNull();
  });

  it('skips ambiguous corrections', () => {
    const dictionary = new Set(['stone', 'store']);
    expect(findOcrCorrection('stope', dictionary)).toBeNull();
  });

  it('does not invent a correction for unrelated words', () => {
    expect(findOcrCorrection('photosynthesis', DICTIONARY)).toBeNull();
  });
});

describe('correctOcrText', () => {
  it('corrects tokens and reports each change once', () => {
    const result = correctOcrText(
      'abandon\nabilitv resilience\nabilitv',
      DICTIONARY,
    );

    expect(result.text).toBe('abandon\nability resilience\nability');
    expect(result.corrections).toEqual([
      { original: 'abilitv', corrected: 'ability' },
    ]);
  });

  it('leaves correct text and punctuation untouched', () => {
    const result = correctOcrText('take off, resilience!', DICTIONARY);
    expect(result.text).toBe('take off, resilience!');
    expect(result.corrections).toEqual([]);
  });
});

describe('correctWordList', () => {
  it('corrects words and phrase tokens and reports changes', () => {
    const result = correctWordList(
      ['abandon', 'tenific', 'takke off', 'Ability'],
      DICTIONARY,
    );

    expect(result.words).toEqual([
      'abandon',
      'terrific',
      'take off',
      'Ability',
    ]);
    expect(result.corrections).toEqual([
      { original: 'tenific', corrected: 'terrific' },
      { original: 'takke', corrected: 'take' },
    ]);
  });

  it('deduplicates words that converge after correction', () => {
    const result = correctWordList(['abilitv', 'ability'], DICTIONARY);

    expect(result.words).toEqual(['ability']);
    expect(result.corrections).toEqual([
      { original: 'abilitv', corrected: 'ability' },
    ]);
  });
});

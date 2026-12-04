import { describe, expect, it } from 'vitest';
import { parseOcrText } from '../src/lib/importWords';

const LF = String.fromCharCode(10);

function accepted(text: string): string[] {
  const result = parseOcrText(text);
  if (!result.ok) throw new Error(result.error);
  return result.words;
}

describe('OCR text parsing', () => {
  it('extracts one word per line and cuts Chinese meanings', () => {
    const text = ['abandon 放弃', 'resilience 韧性', 'ability 能力'].join(LF);
    expect(accepted(text)).toEqual(['abandon', 'resilience', 'ability']);
  });

  it('strips numbering, bullets and table borders', () => {
    const text = ['1. abandon', '- resilience', '• ability', '| serendipity |'].join(LF);
    expect(accepted(text)).toEqual(['abandon', 'resilience', 'ability', 'serendipity']);
  });

  it('separates English from Chinese regardless of order', () => {
    const text = [
      'abandon 放弃',
      '放弃 resilience',
      'ability n. 能力',
      'take off 起飞',
    ].join(LF);
    expect(accepted(text)).toEqual([
      'abandon',
      'resilience',
      'ability',
      'take off',
    ]);
  });

  it('keeps multiple entries separated by a Chinese enumeration comma', () => {
    expect(accepted('abandon 放弃、resilience 韧性')).toEqual([
      'abandon',
      'resilience',
    ]);
  });

  it('normalizes full-width Latin characters from Chinese OCR output', () => {
    expect(accepted('ａｂａｎｄｏｎ 放弃')).toEqual(['abandon']);
  });

  it('strips part-of-speech labels and phonetic transcriptions', () => {
    const text = [
      'abandon vt. 放弃',
      'resilience /rɪˈzɪliəns/ 韧性',
      'ability n. 能力',
      'serendipity ˌserənˈdɪpəti 意外发现',
    ].join(LF);
    expect(accepted(text)).toEqual([
      'abandon',
      'resilience',
      'ability',
      'serendipity',
    ]);
  });

  it('splits columns separated by multiple spaces', () => {
    const text = ['abandon    resilience    ability', 'take off    ice cream'].join(LF);
    expect(accepted(text)).toEqual([
      'abandon',
      'resilience',
      'ability',
      'take off',
      'ice cream',
    ]);
  });

  it('splits comma-separated tokens', () => {
    expect(accepted('abandon, resilience, ability')).toEqual([
      'abandon',
      'resilience',
      'ability',
    ]);
  });

  it('extracts individual words from long lines and removes stopwords', () => {
    const text = 'The quick brown fox jumps over the lazy dog';
    expect(accepted(text)).toEqual([
      'quick',
      'brown',
      'fox',
      'jumps',
      'lazy',
      'dog',
    ]);
  });

  it('normalizes common OCR ligatures', () => {
    expect(accepted('ﬁnance')).toEqual(['finance']);
  });

  it('deduplicates words case-insensitively', () => {
    const result = parseOcrText(['Abandon', 'abandon', 'ABILITY'].join(LF));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['Abandon', 'ABILITY']);
    expect(result.stats.duplicates).toBe(1);
  });

  it('reports an error when no valid words are found', () => {
    const result = parseOcrText('苹果 123 !!!');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('没有识别到有效单词');
  });

  it('drops long lines made only of stopwords', () => {
    const result = parseOcrText('the and of to in');
    expect(result.ok).toBe(false);
  });
});

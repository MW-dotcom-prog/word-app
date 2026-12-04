import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_FILE_BYTES, MAX_WORDS_PER_LIST } from '../src/lib/customLists';
import { parseWordFile, suggestedListName } from '../src/lib/importWords';

const LF = String.fromCharCode(10);
const CRLF = String.fromCharCode(13, 10);
const TAB = String.fromCharCode(9);
const BOM = String.fromCharCode(0xfeff);

describe('txt parsing', () => {
  it('accepts one word per line, ignores comments/blanks and reports duplicates', () => {
    const content = [BOM + '# comment', 'Abandon', '', ' resilience ', 'abandon'].join(CRLF);
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.format).toBe('txt');
    expect(result.words).toEqual(['Abandon', 'resilience']);
    expect(result.stats).toMatchObject({
      total: 3,
      accepted: 2,
      duplicates: 1,
      invalid: 0,
      overflow: 0,
    });
  });

  it('uses the first tab-separated column and keeps phrases', () => {
    const content = ['apple' + TAB + '苹果', 'take off' + TAB + '起飞', 'ice cream'].join(LF);
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['apple', 'take off', 'ice cream']);
  });

  it('tolerates numbering, bullets and Chinese notes', () => {
    const content = ['1. apple', '- banana', '• cherry 樱桃', 'date,枣'].join(LF);
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['apple', 'banana', 'cherry', 'date']);
  });

  it('silently skips non-English lines', () => {
    const content = ['apple', '苹果', '123', '!!!'].join(LF);
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['apple']);
    expect(result.stats.invalid).toBe(0);
    expect(result.stats.invalidSamples).toEqual([]);
  });

  it('extracts English from Chinese-first and mixed lines', () => {
    const content = [
      '放弃 abandon',
      'resilience 韧性',
      'take off 起飞',
      'ability n. 能力',
    ].join(LF);
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual([
      'abandon',
      'resilience',
      'take off',
      'ability',
    ]);
  });

  it('normalizes full-width Latin and Chinese punctuation', () => {
    const content = 'ａｂａｎｄｏｎ 放弃、ｒｅｓｉｌｉｅｎｃｅ 韧性';
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['abandon', 'resilience']);
  });

  it('preserves long phrases in files instead of splitting them into words', () => {
    const content = 'as far as I am concerned 就我而言';
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['as far as I am concerned']);
  });

  it('rejects files with no valid words', () => {
    const result = parseWordFile('words.txt', ['苹果', '123'].join(LF));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('没有识别到有效单词');
  });
});

describe('csv parsing', () => {
  it('skips a known header and uses only the first column', () => {
    const content = ['word,meaning', 'apple,苹果', '" banana ",水果', 'cherry,樱桃'].join(CRLF);
    const result = parseWordFile('words.csv', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.format).toBe('csv');
    expect(result.words).toEqual(['apple', 'banana', 'cherry']);
    expect(result.stats.total).toBe(3);
  });

  it('handles quoted commas, escaped quotes and newlines inside quotes', () => {
    const content = [
      'word,meaning',
      '"take' + LF + 'off",起飞',
      '"apple""x",说明',
      'banana,香蕉',
    ].join(LF);
    const result = parseWordFile('words.csv', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Newline inside a quoted cell collapses to a space; the malformed
    // apple"x token is counted invalid instead of breaking later rows.
    expect(result.words).toEqual(['take off', 'banana']);
    expect(result.stats.invalid).toBe(1);
    expect(result.stats.total).toBe(3);
  });

  it('reports an unclosed quote', () => {
    const content = ['word', '"apple'].join(LF);
    const result = parseWordFile('words.csv', content);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('未闭合');
  });

  it('ignores extra columns', () => {
    const content = ['apple,苹果,note1,note2', 'banana,香蕉'].join(LF);
    const result = parseWordFile('words.csv', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['apple', 'banana']);
  });

  it('selects the word column when the first column is an index', () => {
    const content = [
      '序号,单词,释义',
      '1,abandon,放弃',
      '2,resilience,韧性',
    ].join(LF);
    const result = parseWordFile('words.csv', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['abandon', 'resilience']);
  });

  it('selects the English column when Chinese comes first', () => {
    const content = ['中文,英文', '放弃,abandon', '韧性,resilience'].join(LF);
    const result = parseWordFile('words.csv', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['abandon', 'resilience']);
  });

  it('scores columns when there is no header', () => {
    const content = ['1,abandon,放弃', '2,resilience,韧性'].join(LF);
    const result = parseWordFile('words.csv', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['abandon', 'resilience']);
  });
});

describe('json parsing', () => {
  it('accepts a string array', () => {
    const result = parseWordFile(
      'words.json',
      '["Abandon", "resilience", "abandon"]',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['Abandon', 'resilience']);
    expect(result.stats.duplicates).toBe(1);
  });

  it('accepts {words:[...]} with strings and word objects', () => {
    const content =
      '{"words":["apple",{"word":"banana"},{"w":"cherry"},{"meaning":"x"}]}';
    const result = parseWordFile('words.json', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['apple', 'banana', 'cherry']);
    expect(result.stats.invalid).toBe(1);
  });

  it('accepts a top-level object array', () => {
    const result = parseWordFile('words.json', '[{"word":"apple"},{"w":"banana"}]');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['apple', 'banana']);
  });

  it('extracts English from Chinese-first JSON strings', () => {
    const result = parseWordFile(
      'words.json',
      '["放弃 abandon",{"word":"resilience 韧性"}]',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toEqual(['abandon', 'resilience']);
  });

  it('reports malformed JSON and wrong shapes', () => {
    const malformed = parseWordFile('words.json', '{oops');
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error).toContain('JSON');

    const wrongShape = parseWordFile('words.json', '{"foo":1}');
    expect(wrongShape.ok).toBe(false);
    if (!wrongShape.ok) expect(wrongShape.error).toContain('words');
  });
});

describe('limits and file names', () => {
  it('rejects unsupported extensions', () => {
    const result = parseWordFile('words.md', 'apple');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('仅支持');
  });

  it('rejects oversized content', () => {
    const result = parseWordFile('words.txt', 'a'.repeat(MAX_IMPORT_FILE_BYTES + 1));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('文件太大');
  });

  it('reports words beyond the per-list limit as overflow', () => {
    const content = Array.from(
      { length: MAX_WORDS_PER_LIST + 3 },
      (_, index) => `word${index}`,
    ).join(LF);
    const result = parseWordFile('words.txt', content);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.words).toHaveLength(MAX_WORDS_PER_LIST);
    expect(result.stats.overflow).toBe(3);
  });

  it('suggests a readable list name from the file name', () => {
    expect(suggestedListName('My_Words-2026.txt')).toBe('My Words 2026');
    expect(suggestedListName('单词表.csv')).toBe('单词表');
    expect(suggestedListName('.txt')).toBe('我的词库');
  });
});

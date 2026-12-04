import { describe, expect, it } from 'vitest';
import { cleanOcrLines, type OcrWordBox } from '../src/lib/ocr';

function word(
  text: string,
  confidence: number,
  x0: number,
  x1: number,
): OcrWordBox {
  return { text, confidence, bbox: { x0, y0: 0, x1, y1: 20 } };
}

describe('cleanOcrLines', () => {
  it('drops low-confidence garbage such as Chinese misread as Latin', () => {
    const cleaned = cleanOcrLines([
      { words: [word('abandon', 95, 0, 100), word('IH', 23, 120, 150)] },
    ]);

    expect(cleaned.text).toBe('abandon');
    expect(cleaned.filteredWords).toBe(1);
  });

  it('keeps English and drops Chinese from the editable text', () => {
    const cleaned = cleanOcrLines([
      { words: [word('韧性', 94, 0, 60), word('resilience', 96, 80, 200)] },
    ]);

    expect(cleaned.text).toBe('resilience');
    expect(cleaned.filteredWords).toBe(0);
  });

  it('uses Chinese as an entry separator instead of merging words', () => {
    const cleaned = cleanOcrLines([
      {
        words: [
          word('abandon', 95, 0, 100),
          word('放弃', 94, 120, 180),
          word('resilience', 95, 200, 320),
        ],
      },
    ]);

    expect(cleaned.text).toBe('abandon\nresilience');
  });

  it('drops English words much less confident than the best word on the line', () => {
    const cleaned = cleanOcrLines([
      { words: [word('abandon', 96, 0, 100), word('garbage', 60, 120, 200)] },
    ]);

    expect(cleaned.text).toBe('abandon');
    expect(cleaned.filteredWords).toBe(1);
  });

  it('does not split a phrase on punctuation-only words', () => {
    const cleaned = cleanOcrLines([
      {
        words: [
          word('take', 95, 0, 40),
          word(',', 95, 45, 50),
          word('off', 95, 55, 90),
        ],
      },
    ]);

    expect(cleaned.text).toBe('take off');
  });

  it('preserves wide column gaps for the word parser', () => {
    const cleaned = cleanOcrLines([
      {
        words: [
          word('abandon', 95, 0, 80),
          word('resilience', 95, 200, 320),
        ],
      },
    ]);

    expect(cleaned.text).toBe('abandon    resilience');
  });

  it('drops lines made only of low-confidence words', () => {
    const cleaned = cleanOcrLines([
      { words: [word('noise', 10, 0, 40)] },
      { words: [word('apple', 92, 0, 60)] },
    ]);

    expect(cleaned.text).toBe('apple');
    expect(cleaned.filteredWords).toBe(1);
  });

  it('deduplicates repeated words and repeated lines', () => {
    const cleaned = cleanOcrLines([
      {
        words: [
          word('abandon', 95, 0, 100),
          word('abandon', 95, 120, 220),
        ],
      },
      { words: [word('abandon', 95, 0, 100)] },
      { words: [word('resilience', 95, 0, 100)] },
    ]);

    expect(cleaned.text).toBe('abandon\nresilience');
  });

  it('ignores blank words and joins lines with newlines', () => {
    const cleaned = cleanOcrLines([
      { words: [word('   ', 90, 0, 0), word('apple', 90, 10, 60)] },
      { words: [word('banana', 90, 0, 60)] },
    ]);

    expect(cleaned.text).toBe('apple\nbanana');
    expect(cleaned.filteredWords).toBe(0);
  });
});

/**
 * Browser-local OCR for word-list images. Tesseract.js downloads its worker,
 * WASM core and English traineddata on first use (then they are cached); the
 * image itself never leaves the device.
 */

export const MAX_OCR_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_OCR_IMAGE_SIDE = 3200;
const MIN_OCR_IMAGE_SIDE = 1600;
const OCR_TIMEOUT_MS = 180_000;
const TIMEOUT_MESSAGE = '图片识别超时，请检查网络后重试';
const MIN_OCR_WORD_CONFIDENCE = 50;
const CONFIDENCE_GAP = 30;
const COLUMN_GAP_FACTOR = 0.8;
const OCR_CJK_PATTERN = /[㐀-鿿豈-﫿]/;
const OCR_LATIN_PATTERN = /[A-Za-zÀ-ɏḀ-ỿ]/;
// The worker, WASM core and traineddata are bundled under /public/tesseract
// so first use does not depend on a third-party CDN (which can be slow or
// unreachable in some networks).
const OCR_ASSET_BASE = `${import.meta.env.BASE_URL}tesseract/v7/`;

export interface OcrProgress {
  status: string;
  progress: number;
}

export interface OcrResult {
  text: string;
  confidence: number | null;
  /** Words discarded because Tesseract was not confident about them. */
  filteredWords: number;
}

export interface OcrWordBox {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface OcrLineBox {
  words: OcrWordBox[];
}

function isEnglishWord(word: OcrWordBox): boolean {
  return OCR_LATIN_PATTERN.test(word.text) && !OCR_CJK_PATTERN.test(word.text);
}

function dedupeWords(words: OcrWordBox[]): OcrWordBox[] {
  const seen = new Set<string>();
  const unique: OcrWordBox[] = [];
  for (const word of words) {
    const key = word.text.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(word);
  }
  return unique;
}

function joinEnglishWords(words: OcrWordBox[]): string {
  const unique = dedupeWords(words);
  if (unique.length === 0) return '';
  let text = unique[0].text.trim();
  for (let index = 1; index < unique.length; index += 1) {
    const previous = unique[index - 1];
    const word = unique[index];
    const gap = word.bbox.x0 - previous.bbox.x1;
    const height = Math.max(
      1,
      previous.bbox.y1 - previous.bbox.y0,
      word.bbox.y1 - word.bbox.y0,
    );
    const separator = gap > height * COLUMN_GAP_FACTOR ? '    ' : ' ';
    text += `${separator}${word.text.trim()}`;
  }
  return text;
}

/**
 * Rebuild OCR text from word boxes as English-only lines. Chinese text and
 * other scripts act as separators (so "abandon 放弃" and "放弃 abandon" both
 * yield "abandon" without merging adjacent entries), and English words whose
 * confidence is low—both absolutely and relative to the clearest word on the
 * same line—are discarded as likely OCR garbage. Exported for unit tests.
 */
export function cleanOcrLines(lines: OcrLineBox[]): {
  text: string;
  filteredWords: number;
} {
  const cleanedLines: string[] = [];
  const seenLines = new Set<string>();
  let filteredWords = 0;

  for (const line of lines) {
    const words = line.words.filter((word) => word.text.trim().length > 0);
    if (words.length === 0) continue;

    const englishWords = words.filter(isEnglishWord);
    const bestConfidence = englishWords.reduce(
      (best, word) => Math.max(best, word.confidence),
      0,
    );
    const threshold = Math.max(
      MIN_OCR_WORD_CONFIDENCE,
      bestConfidence - CONFIDENCE_GAP,
    );

    let segment: OcrWordBox[] = [];
    const flush = () => {
      if (segment.length === 0) return;
      const lineText = joinEnglishWords(segment);
      const key = lineText.toLowerCase().replace(/\s+/g, ' ').trim();
      if (lineText && key && !seenLines.has(key)) {
        seenLines.add(key);
        cleanedLines.push(lineText);
      }
      segment = [];
    };

    for (const word of words) {
      if (isEnglishWord(word)) {
        if (word.confidence >= threshold) segment.push(word);
        else filteredWords += 1;
        continue;
      }

      // Chinese/Japanese/Korean text separates adjacent English entries.
      if (OCR_CJK_PATTERN.test(word.text)) flush();
      // Punctuation and numbers are ignored without splitting a phrase.
    }

    flush();
  }

  return { text: cleanedLines.join('\n'), filteredWords };
}

export interface RecognizeImageOptions {
  onProgress?: (progress: OcrProgress) => void;
  signal?: AbortSignal;
}

const STATUS_LABELS: Record<string, string> = {
  'loading tesseract core': '正在加载识别引擎',
  'initializing tesseract': '正在初始化识别引擎',
  'loading language traineddata': '正在加载英语模型',
  'initializing api': '正在准备识别',
  'recognizing text': '正在识别文字',
};

const abortError = () => new DOMException('OCR aborted', 'AbortError');

/**
 * Improve OCR input: upscale tiny screenshots, cap huge photos and apply
 * grayscale/contrast. Keep the original on any processing failure.
 */
async function prepareImage(file: File): Promise<Blob | File> {
  if (typeof createImageBitmap !== 'function') return file;

  try {
    const bitmap = await createImageBitmap(file);
    const largestSide = Math.max(bitmap.width, bitmap.height);
    if (largestSide <= 0) {
      bitmap.close();
      return file;
    }

    let scale = 1;
    if (largestSide > MAX_OCR_IMAGE_SIDE) {
      scale = MAX_OCR_IMAGE_SIDE / largestSide;
    } else if (largestSide < MIN_OCR_IMAGE_SIDE) {
      scale = Math.min(3, MIN_OCR_IMAGE_SIDE / largestSide);
    }

    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close();
      return file;
    }

    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.filter = 'grayscale(1) contrast(1.35)';
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', 0.92);
    });
    return blob ?? file;
  } catch {
    return file;
  }
}

/**
 * Recognize English text from an image locally. Progress is reported as a
 * 0–1 fraction. Abort/timeout races every stage (including worker creation,
 * which Tesseract does not reject when its worker is terminated).
 */
export async function recognizeImage(
  file: File,
  options: RecognizeImageOptions = {},
): Promise<OcrResult> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择图片文件');
  }
  if (file.size > MAX_OCR_IMAGE_BYTES) {
    throw new Error('图片太大，请控制在 15 MB 以内');
  }
  if (options.signal?.aborted) throw abortError();

  let worker: { terminate: () => Promise<unknown> } | null = null;
  let aborted = false;
  let timedOut = false;
  let lastStatus = '';
  let lastProgress = -1;

  let rejectInterrupt: ((error: Error) => void) | null = null;
  const interruptPromise = new Promise<never>((_, reject) => {
    rejectInterrupt = reject;
  });
  void interruptPromise.catch(() => {
    // The race below observes the rejection; this only prevents an unhandled
    // rejection when no stage is awaiting it yet.
  });

  const interrupt = (error: Error) => {
    rejectInterrupt?.(error);
  };
  const terminate = () => {
    void worker?.terminate().catch(() => {
      // The worker may already be gone.
    });
  };

  const abort = () => {
    if (aborted) return;
    aborted = true;
    interrupt(abortError());
    terminate();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) aborted = true;

  const timeoutId = window.setTimeout(() => {
    if (aborted) return;
    timedOut = true;
    aborted = true;
    interrupt(new Error(TIMEOUT_MESSAGE));
    terminate();
  }, OCR_TIMEOUT_MS);

  const race = <T>(promise: Promise<T>): Promise<T> =>
    Promise.race([promise, interruptPromise]);

  try {
    const importPromise = import('tesseract.js');
    void importPromise.catch(() => {});
    let tesseractModule: typeof import('tesseract.js');
    try {
      tesseractModule = await race(importPromise);
    } catch (error) {
      if (aborted) throw error;
      throw new Error('识别引擎加载失败，请联网后重试');
    }

    const { createWorker } = tesseractModule;
    const image = await prepareImage(file);
    if (aborted) throw abortError();

    const logger = (message: { status: string; progress: number }) => {
      if (aborted) return;
      const status = STATUS_LABELS[message.status] ?? '正在识别';
      const progress = Math.max(0, Math.min(1, message.progress || 0));
      if (status === lastStatus && progress - lastProgress < 0.02 && progress < 1) {
        return;
      }
      lastStatus = status;
      lastProgress = progress;
      options.onProgress?.({ status, progress });
    };

    // English + simplified Chinese lets Tesseract emit real Chinese characters
    // instead of turning them into Latin garbage, so the parser can separate
    // the two scripts reliably.
    const createPromise = createWorker(['eng', 'chi_sim'], undefined, {
      logger,
      workerPath: `${OCR_ASSET_BASE}worker.min.js`,
      corePath: OCR_ASSET_BASE,
      langPath: `${OCR_ASSET_BASE}lang`,
      gzip: true,
    });
    void createPromise
      .then((created) => {
        if (aborted) void created.terminate().catch(() => {});
      })
      .catch(() => {
        // Observed by the race below.
      });

    let created: Awaited<ReturnType<typeof createWorker>>;
    try {
      created = await race(createPromise);
    } catch (error) {
      if (aborted) throw error;
      throw new Error('识别引擎加载失败，请联网后重试');
    }
    worker = created;
    if (aborted) throw abortError();

    try {
      await race(created.setParameters({ preserve_interword_spaces: '1' }));
    } catch (error) {
      if (aborted) throw error;
      throw new Error('识别引擎初始化失败，请重试');
    }

    const recognizePromise = created.recognize(image, {}, { blocks: true });
    void recognizePromise.catch(() => {
      // Observed by the race below.
    });

    try {
      const { data } = await race(recognizePromise);
      if (aborted) throw abortError();

      let text = data.text ?? '';
      let filteredWords = 0;
      if (data.blocks) {
        const lines = data.blocks.flatMap((block) =>
          block.paragraphs.flatMap((paragraph) => paragraph.lines),
        );
        if (lines.length > 0) {
          const cleaned = cleanOcrLines(lines);
          text = cleaned.text;
          filteredWords = cleaned.filteredWords;
        }
      }

      return {
        text,
        confidence:
          typeof data.confidence === 'number' ? data.confidence : null,
        filteredWords,
      };
    } catch (error) {
      if (aborted) throw error;
      throw new Error('图片识别失败，请换一张更清晰的照片后重试');
    }
  } catch (error) {
    if (timedOut) throw new Error(TIMEOUT_MESSAGE);
    if (aborted) throw abortError();
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
    options.signal?.removeEventListener('abort', abort);
    await worker?.terminate().catch(() => {
      // Ignore terminate races after abort/completion.
    });
  }
}

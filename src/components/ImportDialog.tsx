import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  MAX_CUSTOM_LIST_NAME,
  MAX_CUSTOM_LISTS,
  MAX_CUSTOM_WORDS_TOTAL,
  MAX_IMPORT_FILE_BYTES,
  MAX_WORDS_PER_LIST,
  addCustomList as appendCustomList,
  createCustomListId,
} from '../lib/customLists';
import {
  parseOcrText,
  parseWordFile,
  suggestedListName,
  type ParseImportResult,
} from '../lib/importWords';
import { loadDictionary } from '../lib/data';
import { MAX_OCR_IMAGE_BYTES, recognizeImage, type OcrProgress } from '../lib/ocr';
import {
  correctOcrText,
  correctWordList,
  type OcrCorrection,
} from '../lib/ocrCorrection';
import { useAppState } from '../state/AppState';
import type { CustomWordList } from '../types';
import { ProgressBar } from './Common';
import { Icon } from './Icon';

type ParsedFile = Extract<ParseImportResult, { ok: true }>;
type ImportMode = 'file' | 'image';
type OcrStatus = 'idle' | 'recognizing' | 'done' | 'error';

export function ImportDialog({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (listId: string) => void;
}) {
  const { state, dispatch } = useAppState();
  const [mode, setMode] = useState<ImportMode>('file');
  const [name, setName] = useState('');
  const [dragging, setDragging] = useState(false);

  const [fileName, setFileName] = useState('');
  const [fileParsed, setFileParsed] = useState<ParsedFile | null>(null);
  const [fileCorrections, setFileCorrections] = useState<OcrCorrection[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [ocrStatus, setOcrStatus] = useState<OcrStatus>('idle');
  const [ocrText, setOcrText] = useState('');
  const [ocrProgress, setOcrProgress] = useState<OcrProgress | null>(null);
  const [ocrConfidence, setOcrConfidence] = useState<number | null>(null);
  const [ocrFilteredWords, setOcrFilteredWords] = useState(0);
  const [ocrCorrections, setOcrCorrections] = useState<OcrCorrection[]>([]);
  const [ocrError, setOcrError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const ocrRunRef = useRef(0);
  const fileRunRef = useRef(0);
  const dictionaryPromiseRef = useRef<Promise<Set<string>> | null>(null);

  useEffect(() => {
    if (!open) return;
    abortRef.current?.abort();
    abortRef.current = null;
    ocrRunRef.current += 1;
    fileRunRef.current += 1;

    setMode('file');
    setName('');
    setDragging(false);
    setFileName('');
    setFileParsed(null);
    setFileCorrections([]);
    setFileError(null);
    setReading(false);
    setImageFile(null);
    setOcrStatus('idle');
    setOcrText('');
    setOcrProgress(null);
    setOcrConfidence(null);
    setOcrFilteredWords(0);
    setOcrCorrections([]);
    setOcrError(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      ocrRunRef.current += 1;
    };
  }, [open]);

  useEffect(() => {
    if (!imageFile) {
      setImageUrl(null);
      return;
    }
    const url = URL.createObjectURL(imageFile);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const getDictionary = async (): Promise<Set<string>> => {
    dictionaryPromiseRef.current ??= loadDictionary()
      .then(
        (entries) => new Set(entries.map((entry) => entry.w.toLowerCase())),
      )
      .catch(() => new Set<string>());
    return Promise.race([
      dictionaryPromiseRef.current,
      new Promise<Set<string>>((resolve) => {
        window.setTimeout(() => resolve(new Set<string>()), 3000);
      }),
    ]);
  };

  const handleFile = async (file: File) => {
    const runId = ++fileRunRef.current;
    setFileError(null);
    setFileParsed(null);
    setFileCorrections([]);
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setFileError('文件太大，请控制在 2 MB 以内');
      return;
    }

    setReading(true);
    try {
      const content = await file.text();
      const result = parseWordFile(file.name, content);
      if (!result.ok) {
        setFileError(result.error);
        return;
      }

      setFileName(file.name);
      setName(suggestedListName(file.name));
      if (result.stats.overflow > 0) {
        setFileError(
          `识别到超过 ${MAX_WORDS_PER_LIST} 个有效单词，请拆分文件后分批导入。`,
        );
      }

      const dictionary = await getDictionary();
      if (runId !== fileRunRef.current) return;
      const corrected = correctWordList(result.words, dictionary);
      const accepted = corrected.words.length;
      const duplicateDelta = result.words.length - accepted;

      setFileParsed({
        ...result,
        words: corrected.words,
        stats: {
          ...result.stats,
          accepted,
          duplicates: result.stats.duplicates + Math.max(0, duplicateDelta),
        },
      });
      setFileCorrections(corrected.corrections);
    } catch {
      if (runId === fileRunRef.current) setFileError('文件读取失败，请重试');
    } finally {
      if (runId === fileRunRef.current) setReading(false);
    }
  };

  const abortOcr = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    ocrRunRef.current += 1;
  };

  const handleImage = (file: File) => {
    setOcrError(null);
    if (!file.type.startsWith('image/')) {
      setOcrError('请选择图片文件');
      return;
    }
    if (file.size > MAX_OCR_IMAGE_BYTES) {
      setOcrError('图片太大，请控制在 15 MB 以内');
      return;
    }

    abortOcr();
    setImageFile(file);
    setOcrStatus('idle');
    setOcrText('');
    setOcrProgress(null);
    setOcrConfidence(null);
    setOcrFilteredWords(0);
    setOcrCorrections([]);
    setName(suggestedListName(file.name));
  };

  const clearImage = () => {
    abortOcr();
    setImageFile(null);
    setOcrStatus('idle');
    setOcrText('');
    setOcrProgress(null);
    setOcrConfidence(null);
    setOcrFilteredWords(0);
    setOcrCorrections([]);
    setOcrError(null);
  };

  const runOcr = async () => {
    if (!imageFile || ocrStatus === 'recognizing') return;

    abortOcr();
    const controller = new AbortController();
    abortRef.current = controller;
    const runId = ocrRunRef.current;

    setOcrStatus('recognizing');
    setOcrError(null);
    setOcrProgress({ status: '正在准备识别…', progress: 0 });
    setOcrConfidence(null);
    setOcrFilteredWords(0);
    setOcrCorrections([]);
    setOcrText('');

    try {
      const result = await recognizeImage(imageFile, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (runId !== ocrRunRef.current) return;
          setOcrProgress(progress);
        },
      });
      if (runId !== ocrRunRef.current) return;

      setOcrProgress({ status: '正在校正识别结果…', progress: 1 });
      let correctedText = result.text;
      let corrections: OcrCorrection[] = [];
      try {
        const dictionary = await getDictionary();
        if (runId !== ocrRunRef.current) return;
        const corrected = correctOcrText(result.text, dictionary);
        correctedText = corrected.text;
        corrections = corrected.corrections;
      } catch {
        // Correction is best-effort; OCR text is still usable.
      }

      setOcrText(correctedText);
      setOcrConfidence(result.confidence);
      setOcrFilteredWords(result.filteredWords);
      setOcrCorrections(corrections);
      setOcrStatus('done');
      setOcrProgress(null);
    } catch (error) {
      if (runId !== ocrRunRef.current || controller.signal.aborted) return;
      setOcrStatus('error');
      setOcrError(
        error instanceof Error ? error.message : '图片识别失败，请重试',
      );
      setOcrProgress(null);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const cancelOcr = () => {
    abortOcr();
    setOcrStatus('idle');
    setOcrProgress(null);
  };

  const ocrParsed = useMemo(
    () => (ocrText.trim() ? parseOcrText(ocrText) : null),
    [ocrText],
  );
  const parsed: ParsedFile | null =
    mode === 'file'
      ? fileParsed
      : ocrStatus === 'done' && ocrParsed?.ok
        ? ocrParsed
        : null;
  const ocrParseError =
    mode === 'image' && ocrStatus === 'done' && ocrParsed && !ocrParsed.ok
      ? ocrParsed.error
      : mode === 'image' && ocrStatus === 'done' && !ocrText.trim()
        ? '没有识别到文字，请换一张更清晰的照片或手动输入'
        : null;
  const error = mode === 'file' ? fileError : ocrError ?? ocrParseError;

  if (!open) return null;

  const existingWords = state.customLists.reduce(
    (sum, list) => sum + list.words.length,
    0,
  );
  const capError =
    state.customLists.length >= MAX_CUSTOM_LISTS
      ? `最多只能创建 ${MAX_CUSTOM_LISTS} 个自定义词库，请先删除一个。`
      : parsed && existingWords + parsed.stats.accepted > MAX_CUSTOM_WORDS_TOTAL
        ? `自定义词库总词数上限为 ${MAX_CUSTOM_WORDS_TOTAL}，请减少单词后再导入。`
        : null;
  const canImport = Boolean(
    parsed &&
      parsed.stats.overflow === 0 &&
      parsed.words.length > 0 &&
      name.trim() &&
      !capError &&
      (mode === 'file' ? !reading : ocrStatus === 'done'),
  );

  const handleImport = () => {
    if (!parsed || !canImport) return;

    const list: CustomWordList = {
      id: createCustomListId(),
      name: name.trim().slice(0, MAX_CUSTOM_LIST_NAME) || '我的词库',
      createdAt: new Date().toISOString(),
      words: parsed.words,
    };

    if (!appendCustomList(state.customLists, list)) {
      setFileError('导入失败：词库数量或总词数超出上限。');
      setOcrError('导入失败：词库数量或总词数超出上限。');
      return;
    }

    dispatch({ type: 'addCustomList', list });
    onImported(list.id);
    onClose();
  };

  const stats = parsed?.stats;

  const dialog = (
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <div
        className="dialog import-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导入自定义词库"
        onClick={(event) => event.stopPropagation()}
      >
        <h2>导入自定义词库</h2>
        <p className="muted small import-lead">
          上传单词文件或拍照识别单词，导入后会自动查询释义和中英双语例句，并像内置词库一样参与学习与复习。
        </p>

        <div className="import-tabs" role="tablist" aria-label="导入方式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'file'}
            className={mode === 'file' ? 'is-active' : ''}
            onClick={() => setMode('file')}
          >
            <Icon name="upload" size={15} />
            文件导入
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'image'}
            className={mode === 'image' ? 'is-active' : ''}
            onClick={() => setMode('image')}
          >
            <Icon name="image" size={15} />
            图片识别
          </button>
        </div>

        {error ? <p className="form-error import-dialog-error">{error}</p> : null}
        {capError && !error ? (
          <p className="form-error import-dialog-error">{capError}</p>
        ) : null}

        <div className="import-dialog-scroll">
        {mode === 'file' ? (
          <>
            <label
              className={`import-dropzone${dragging ? ' is-dragging' : ''}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files?.[0];
                if (file) void handleFile(file);
              }}
            >
              <span className="import-dropzone-icon">
                <Icon name="upload" size={24} />
              </span>
              <strong>{reading ? '正在读取…' : fileName || '选择或拖入单词文件'}</strong>
              <span>.txt / .csv / .json · 最大 2 MB</span>
              <input
                type="file"
                className="import-file-input"
                accept=".txt,.csv,.json,text/plain,text/csv,application/json"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void handleFile(file);
                }}
              />
            </label>

            <p className="muted tiny import-format-hint">
              txt 每行一个词或短语，可带中文释义；csv 会自动选择英文词列（支持序号/中文在前）；json 支持字符串数组或包含 word / w 的对象数组。中文内容会被忽略，并会基于内置词库纠正常见拼写错误。
            </p>
          </>
        ) : (
          <>
            {!imageFile ? (
              <label
                className={`import-dropzone${dragging ? ' is-dragging' : ''}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  const file = event.dataTransfer.files?.[0];
                  if (file) handleImage(file);
                }}
              >
                <span className="import-dropzone-icon">
                  <Icon name="image" size={24} />
                </span>
                <strong>拍照或选择单词图片</strong>
                <span>JPG / PNG 等图片 · 最大 15 MB · 本地识别</span>
                <input
                  type="file"
                  className="import-file-input"
                  accept="image/*"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) handleImage(file);
                  }}
                />
              </label>
            ) : (
              <div className="ocr-selected">
                {imageUrl ? (
                  <img className="ocr-image-preview" src={imageUrl} alt="待识别图片预览" />
                ) : null}
                <div className="ocr-selected-meta">
                  <strong>{imageFile.name}</strong>
                  <span>{(imageFile.size / 1024 / 1024).toFixed(1)} MB</span>
                </div>
                <div className="ocr-selected-actions">
                  <button type="button" className="ghost-button compact" onClick={clearImage}>
                    重新选择
                  </button>
                  {ocrStatus === 'done' ? (
                    <button
                      type="button"
                      className="ghost-button compact"
                      onClick={() => void runOcr()}
                    >
                      重新识别
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary-button compact"
                      disabled={ocrStatus === 'recognizing'}
                      onClick={() => void runOcr()}
                    >
                      <Icon name="sparkle" size={15} />
                      开始识别
                    </button>
                  )}
                </div>
              </div>
            )}

            {ocrStatus === 'recognizing' && ocrProgress ? (
              <div className="ocr-progress" aria-live="polite">
                <div className="ocr-progress-head">
                  <span>{ocrProgress.status}</span>
                  <span>{Math.round(ocrProgress.progress * 100)}%</span>
                </div>
                <ProgressBar
                  value={Math.round(ocrProgress.progress * 100)}
                  max={100}
                  label="图片识别进度"
                />
                <button type="button" className="ghost-button compact" onClick={cancelOcr}>
                  取消识别
                </button>
              </div>
            ) : null}

            {ocrStatus === 'done' ? (
              <>
                {ocrConfidence !== null ? (
                  <p
                    className={`ocr-confidence${ocrConfidence < 70 ? ' is-low' : ''}`}
                  >
                    识别置信度 {Math.round(ocrConfidence)}%
                    {ocrConfidence < 70 ? ' · 建议核对识别文字' : ''}
                  </p>
                ) : null}
                {ocrFilteredWords > 0 ? (
                  <p className="ocr-confidence is-low">
                    已自动忽略 {ocrFilteredWords} 个低置信度识别结果，请核对识别文字。
                  </p>
                ) : null}
                {ocrCorrections.length > 0 ? (
                  <p className="ocr-confidence is-low">
                    已自动纠正 {ocrCorrections.length} 个疑似字母错误：
                    {ocrCorrections
                      .slice(0, 3)
                      .map((item) => `${item.original} → ${item.corrected}`)
                      .join('、')}
                    {ocrCorrections.length > 3 ? ' 等' : ''}。请核对识别文字。
                  </p>
                ) : null}
                <label className="field ocr-text-field">
                  识别文字（已只保留英文，可修正）
                  <textarea
                    value={ocrText}
                    rows={6}
                    onChange={(event) => {
                      setOcrText(event.target.value);
                      setOcrCorrections([]);
                    }}
                    placeholder="识别结果会显示在这里，可以直接修改。"
                  />
                </label>
              </>
            ) : null}

            <p className="muted tiny import-format-hint">
              图片只在本地识别，不会上传。识别引擎和中英双语模型随应用提供，首次使用会从本站加载并缓存（约 8 MB）；识别文字已只保留英文单词/短语，中文释义和低置信度结果会被自动过滤，并会基于内置词库纠正常见字母错误。如仍有乱码，可以直接在识别文字中删除。
            </p>
          </>
        )}

        {parsed && stats ? (
          <div className="import-preview">
            {mode === 'file' && fileCorrections.length > 0 ? (
              <p className="ocr-confidence is-low">
                已自动纠正 {fileCorrections.length} 个疑似拼写错误：
                {fileCorrections
                  .slice(0, 3)
                  .map((item) => `${item.original} → ${item.corrected}`)
                  .join('、')}
                {fileCorrections.length > 3 ? ' 等' : ''}。请核对单词。
              </p>
            ) : null}
            <div className="import-preview-stats">
              <span className="import-count">
                <strong>{stats.accepted}</strong> 个单词
              </span>
              {stats.duplicates > 0 ? <span>跳过重复 {stats.duplicates}</span> : null}
              {stats.invalid > 0 ? <span>忽略无效 {stats.invalid}</span> : null}
              {stats.overflow > 0 ? <span>超出上限 {stats.overflow}</span> : null}
            </div>

            {stats.invalidSamples.length > 0 ? (
              <p className="muted tiny">
                无法识别：{stats.invalidSamples.join('、')}
              </p>
            ) : null}

            <div className="import-sample-chips" aria-label="单词预览">
              {parsed.words.slice(0, 8).map((word) => (
                <span className="chip" key={word}>
                  {word}
                </span>
              ))}
              {parsed.words.length > 8 ? (
                <span className="muted tiny">等 {parsed.words.length} 个</span>
              ) : null}
            </div>

            <label className="field import-name-field">
              词库名称
              <input
                type="text"
                value={name}
                maxLength={MAX_CUSTOM_LIST_NAME}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：我的生词本"
              />
            </label>
          </div>
        ) : null}
        </div>

        <div className="dialog-actions">
          <button type="button" className="ghost-button" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canImport}
            onClick={handleImport}
          >
            {parsed ? `导入 ${parsed.stats.accepted} 个单词` : '导入'}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

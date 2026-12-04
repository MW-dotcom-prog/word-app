import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { DictEntry, NewRating, ReviewRating } from '../types';
import { customWordDisplayMap } from '../lib/customLists';
import { resolveCustomWord } from '../lib/customWordData';
import { indexDictionary, loadDictionary, loadMeta } from '../lib/data';
import { todayKey } from '../lib/date';
import {
  getDaily,
  getDueWords,
  getFavoriteKeys,
  getNewKeys,
  getTodayNewRemaining,
  shuffle,
} from '../lib/selectors';
import { AUTO_UNFAVORITE_STREAK } from '../lib/srs';
import { useAsync } from '../lib/useAsync';
import { loadKeysForList, resolveActiveList } from '../lib/wordLists';
import { useAppState } from '../state/AppState';
import { ConfirmDialog, EmptyState, ErrorState, LoadingState, ProgressBar } from './Common';
import { FavoriteButton } from './FavoriteButton';
import { Icon } from './Icon';
import { PronunciationControls } from './PronunciationControls';
import { WordDetailsSection } from './WordDetailsSection';

type StudyMode = 'learn' | 'review';
type StudyScope = 'all' | 'favorites';
type QueueReason = 'ok' | 'empty' | 'exhausted';
type Tone = 'good' | 'mid' | 'bad';

interface QueueWord {
  /** Lowercase progress/favorite key. */
  key: string;
  /** Display form, preferring the bundled dictionary/custom list casing. */
  word: string;
}

type ResolutionState =
  | { status: 'loading' }
  | { status: 'ready'; entry: DictEntry; phonetic: string | null }
  | { status: 'error'; message: string };

interface RatingOption {
  rating: NewRating | ReviewRating;
  label: string;
  hint: string;
  tone: Tone;
}

const LEARN_RATINGS: RatingOption[] = [
  { rating: 'know', label: '认识', hint: '记得很清楚', tone: 'good' },
  { rating: 'fuzzy', label: '模糊', hint: '有点印象', tone: 'mid' },
  { rating: 'unknown', label: '不认识', hint: '完全没印象', tone: 'bad' },
];

const REVIEW_RATINGS: RatingOption[] = [
  { rating: 'remember', label: '记得', hint: '轻松想起', tone: 'good' },
  { rating: 'fuzzy', label: '模糊', hint: '需要巩固', tone: 'mid' },
  { rating: 'forgot', label: '忘了', hint: '重新开始', tone: 'bad' },
];

export function StudySession({
  mode,
  scope = 'all',
}: {
  mode: StudyMode;
  scope?: StudyScope;
}) {
  const navigate = useNavigate();
  const { state, dispatch } = useAppState();
  const [sessionDate] = useState(() => todayKey());
  const isFavoriteScope = scope === 'favorites';
  const sessionTitle = isFavoriteScope
    ? '收藏复习'
    : mode === 'learn'
      ? '今日新词'
      : '今日复习';
  const exitTarget = isFavoriteScope ? '/favorites' : '/';

  const metaState = useAsync(loadMeta, []);
  const activeList = resolveActiveList(metaState.data, state);
  const keysState = useAsync<{ listId: string | null; keys: string[] }>(
    async () => {
      if (mode !== 'learn' || !activeList) return { listId: null, keys: [] };
      return {
        listId: activeList.id,
        keys: await loadKeysForList(state, activeList.id),
      };
    },
    [activeList?.id, mode, state.customLists],
  );
  const dictState = useAsync(loadDictionary, []);

  const [queue, setQueue] = useState<QueueWord[] | null>(null);
  const [reason, setReason] = useState<QueueReason>('ok');
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [finished, setFinished] = useState(false);
  const [counts, setCounts] = useState({ good: 0, mid: 0, bad: 0 });
  const [exitOpen, setExitOpen] = useState(false);
  const [isExtraSession, setIsExtraSession] = useState(false);
  const [sessionVersion, setSessionVersion] = useState(0);
  const [autoToast, setAutoToast] = useState<string | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, ResolutionState>>({});
  const [resolutionRetryToken, setResolutionRetryToken] = useState(0);
  const ratingLock = useRef(false);
  const resolutionStartedRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  const dictionaryIndex = useMemo(
    () => (dictState.data ? indexDictionary(dictState.data) : null),
    [dictState.data],
  );
  const displayByKey = useMemo(
    () => customWordDisplayMap(state.customLists),
    [state.customLists],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!autoToast) return;
    const timer = window.setTimeout(() => setAutoToast(null), 2400);
    return () => window.clearTimeout(timer);
  }, [autoToast]);

  // Snapshot the queue once. State updates caused by rating must not mutate it.
  // Definitions for out-of-dictionary words are resolved lazily below, so this
  // effect never waits on the network.
  useEffect(() => {
    if (queue !== null || !dictionaryIndex) return;

    // Wait for the list metadata AND the exact list's keys. Without the id
    // check, the initial empty placeholder result can be mistaken for an
    // exhausted list ("已背完") before the real keys arrive.
    if (
      mode === 'learn' &&
      (!activeList || !keysState.data || keysState.data.listId !== activeList.id)
    ) {
      return;
    }

    const toQueueWord = (key: string): QueueWord => ({
      key,
      word: dictionaryIndex.get(key)?.w ?? displayByKey.get(key) ?? key,
    });

    if (isFavoriteScope) {
      let keys = getFavoriteKeys(state.favorites);
      if (state.settings.studyOrder === 'random') keys = shuffle(keys);
      setIsExtraSession(false);
      setReason(keys.length > 0 ? 'ok' : 'empty');
      setQueue(keys.map(toQueueWord));
      return;
    }

    if (mode === 'learn') {
      const remaining = getTodayNewRemaining(state, sessionDate);
      const extra = remaining <= 0;
      setIsExtraSession(extra);
      const batchSize = extra ? state.settings.dailyGoal : remaining;
      const keys = getNewKeys(
        keysState.data?.keys ?? [],
        state,
        batchSize,
        state.settings.studyOrder,
      );
      setReason(keys.length > 0 ? 'ok' : 'exhausted');
      setQueue(keys.map(toQueueWord));
      return;
    }

    setIsExtraSession(false);
    const keys = getDueWords(state, sessionDate, state.settings.studyOrder).map(
      ([key]) => key,
    );
    setReason(keys.length > 0 ? 'ok' : 'empty');
    setQueue(keys.map(toQueueWord));
  }, [
    queue,
    dictionaryIndex,
    keysState.data,
    activeList,
    mode,
    isFavoriteScope,
    sessionDate,
    state,
    displayByKey,
    sessionVersion,
  ]);

  // Resolve meanings for the current card and the next two, so a card is
  // usually ready by the time it is revealed. Results are keyed by word and
  // never touch the queue order.
  useEffect(() => {
    if (!queue || !dictionaryIndex) return;
    const targets = queue.slice(index, index + 3);

    for (const item of targets) {
      if (dictionaryIndex.has(item.key)) continue;
      if (resolutionStartedRef.current.has(item.key)) continue;
      resolutionStartedRef.current.add(item.key);
      setResolutions((previous) => ({
        ...previous,
        [item.key]: { status: 'loading' },
      }));

      resolveCustomWord(item.word)
        .then((result) => {
          if (!mountedRef.current) return;
          setResolutions((previous) => ({
            ...previous,
            [item.key]: {
              status: 'ready',
              entry: result.entry,
              phonetic: result.phonetic,
            },
          }));
        })
        .catch((error: unknown) => {
          if (!mountedRef.current) return;
          setResolutions((previous) => ({
            ...previous,
            [item.key]: {
              status: 'error',
              message: error instanceof Error ? error.message : '释义加载失败',
            },
          }));
        });
    }
  }, [queue, index, dictionaryIndex, sessionVersion, resolutionRetryToken]);

  const retryResolution = (key: string) => {
    resolutionStartedRef.current.delete(key);
    setResolutions((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setResolutionRetryToken((value) => value + 1);
  };

  const error = dictState.error ?? (mode === 'learn' ? metaState.error ?? keysState.error : null);
  const isLoading = !error && queue === null;

  const handleExit = () => {
    if (index > 0 && !finished) setExitOpen(true);
    else navigate(exitTarget);
  };

  const handleRate = (option: RatingOption) => {
    const current = queue?.[index];
    if (!current || ratingLock.current) return;
    ratingLock.current = true;
    window.setTimeout(() => {
      ratingLock.current = false;
    }, 260);
    const word = current.key;
    const hasProgress = Boolean(state.progress[word]);
    const priorStreak = state.progress[word]?.correctStreak ?? 0;
    const wasFavorite = Boolean(state.favorites[word]);
    const missed = option.rating === 'unknown' || option.rating === 'forgot';

    if (
      option.tone === 'good' &&
      wasFavorite &&
      priorStreak + 1 === AUTO_UNFAVORITE_STREAK
    ) {
      setAutoToast(`连续 ${AUTO_UNFAVORITE_STREAK} 次认识，已自动取消收藏`);
    } else if (missed && !wasFavorite) {
      setAutoToast(`标记为「${option.label}」，已自动加入收藏`);
    }

    if (isFavoriteScope) {
      if (hasProgress) {
        dispatch({
          type: 'review',
          word,
          rating: option.rating as ReviewRating,
          today: sessionDate,
        });
      } else {
        dispatch({
          type: 'learn',
          word,
          rating: option.rating as NewRating,
          today: sessionDate,
        });
      }
    } else if (mode === 'learn') {
      dispatch({
        type: 'learn',
        word,
        rating: option.rating as NewRating,
        today: sessionDate,
      });
    } else {
      dispatch({
        type: 'review',
        word,
        rating: option.rating as ReviewRating,
        today: sessionDate,
      });
    }

    setCounts((previous) => ({
      ...previous,
      [option.tone]: previous[option.tone] + 1,
    }));
    setRevealed(false);

    if (index + 1 >= (queue?.length ?? 0)) setFinished(true);
    else setIndex((value) => value + 1);
  };

  const startAnotherSession = () => {
    ratingLock.current = false;
    setQueue(null);
    setReason('ok');
    setIndex(0);
    setRevealed(false);
    setFinished(false);
    setCounts({ good: 0, mid: 0, bad: 0 });
    setIsExtraSession(false);
    setResolutions({});
    resolutionStartedRef.current.clear();
    setResolutionRetryToken(0);
    setSessionVersion((value) => value + 1);
  };

  if (error) {
    return (
      <SessionShell title={sessionTitle} onExit={handleExit}>
        <ErrorState message={error.message} onRetry={() => window.location.reload()} />
      </SessionShell>
    );
  }

  if (isLoading) {
    return (
      <SessionShell title={sessionTitle} onExit={handleExit}>
        <LoadingState label="正在准备单词…" />
      </SessionShell>
    );
  }

  if (finished) {
    const total = counts.good + counts.mid + counts.bad;
    const dailyCount = getDaily(state, sessionDate).newCount;
    return (
      <div className="session-page summary-page">
        <div className="summary-mark">
          <Icon name="check" size={34} />
        </div>
        <p className="eyebrow">{mode === 'learn' ? 'LEARNED' : 'REVIEWED'}</p>
        <h1>
          {isFavoriteScope
            ? '收藏复习完成'
            : mode === 'learn'
              ? isExtraSession
                ? '继续学习完成'
                : '今日新词完成'
              : '复习完成'}
        </h1>
        <p className="muted summary-lead">
          {isFavoriteScope
            ? `复习了 ${total} 个收藏单词；其中未学过的词已加入学习计划。`
            : mode === 'learn'
              ? `本组学习了 ${total} 个新词，今天累计 ${dailyCount} 个。明天会按艾宾浩斯曲线进入复习。`
              : `完成了 ${total} 个单词的复习，记得越牢，间隔越长。`}
        </p>
        <div className="summary-grid">
          <div className="summary-stat tone-good">
            <strong>{counts.good}</strong>
            <span>
              {isFavoriteScope ? '掌握' : mode === 'learn' ? '认识' : '记得'}
            </span>
          </div>
          <div className="summary-stat tone-mid">
            <strong>{counts.mid}</strong>
            <span>模糊</span>
          </div>
          <div className="summary-stat tone-bad">
            <strong>{counts.bad}</strong>
            <span>
              {isFavoriteScope ? '未记住' : mode === 'learn' ? '不认识' : '忘了'}
            </span>
          </div>
        </div>
        <div className="summary-actions">
          {!isFavoriteScope && mode === 'learn' ? (
            <button type="button" className="primary-button" onClick={startAnotherSession}>
              继续学习
            </button>
          ) : null}
          {isFavoriteScope ? (
            <>
              <Link className="primary-button" to="/favorites">
                回到收藏
              </Link>
              <Link className="ghost-button" to="/">
                回到今日
              </Link>
            </>
          ) : (
            <Link className={mode === 'learn' ? 'ghost-button' : 'primary-button'} to="/">
              回到今日
            </Link>
          )}
        </div>
      </div>
    );
  }

  if (!queue || queue.length === 0) {
    return (
      <SessionShell title={sessionTitle} onExit={handleExit}>
        {isFavoriteScope ? (
          <EmptyState
            icon="bookmark"
            title="收藏里还没有可复习的单词"
            description="先去学习或查词典，点击书签收藏单词。"
          >
            <Link className="primary-button" to="/favorites">
              去收藏页
            </Link>
            <Link className="ghost-button" to="/">
              回到今日
            </Link>
          </EmptyState>
        ) : reason === 'exhausted' ? (
          <EmptyState
            icon="cards"
            title="这个词库已经学完了"
            description="所有单词都学过一遍，可以切换词库，或者等待复习。"
          >
            <Link className="primary-button" to="/lists">
              切换词库
            </Link>
            <Link className="ghost-button" to="/">
              回到今日
            </Link>
          </EmptyState>
        ) : (
          <EmptyState
            icon="sparkle"
            title="今天没有要复习的单词"
            description="学过的单词会在次日自动进入复习队列。"
          >
            <Link className="primary-button" to="/">
              回到今日
            </Link>
            <Link className="ghost-button" to="/learn">
              学习新词
            </Link>
          </EmptyState>
        )}
      </SessionShell>
    );
  }

  const current = queue[index];
  const currentHasProgress = Boolean(state.progress[current.key]);
  const ratings = isFavoriteScope
    ? currentHasProgress
      ? REVIEW_RATINGS
      : LEARN_RATINGS
    : mode === 'learn'
      ? LEARN_RATINGS
      : REVIEW_RATINGS;
  const localEntry = dictionaryIndex?.get(current.key) ?? null;
  const currentResolution = resolutions[current.key];
  const resolvedEntry =
    currentResolution?.status === 'ready' ? currentResolution.entry : null;
  const currentEntry = localEntry ?? resolvedEntry;
  const displayWord = currentEntry?.w ?? current.word;
  const currentPhonetic =
    currentEntry?.us ??
    currentEntry?.uk ??
    (currentResolution?.status === 'ready' ? currentResolution.phonetic : null);
  const resolutionError =
    !currentEntry && currentResolution?.status === 'error'
      ? currentResolution.message
      : null;
  const resolutionLoading =
    !currentEntry &&
    (!currentResolution || currentResolution.status === 'loading');
  const wordLength = displayWord.length;
  const wordSizeClass =
    wordLength > 14
      ? ' is-very-long'
      : wordLength > 10
        ? ' is-long'
        : wordLength > 7
          ? ' is-medium'
          : '';

  return (
    <div className="session-page">
      <header className="session-header">
        <button type="button" className="icon-button" aria-label="退出" onClick={handleExit}>
          <Icon name="back" size={22} />
        </button>
        <div className="session-progress">
          <div className="session-progress-meta">
            <span>
              {sessionTitle}
              {state.settings.studyOrder === 'random' ? ' · 乱序' : ''}
            </span>
            <span>
              {index + 1} / {queue.length}
            </span>
          </div>
          <ProgressBar value={index} max={queue.length} label="本次进度" />
        </div>
        <div className="session-header-spacer" aria-hidden="true" />
      </header>

      <main className="study-main">
        {isExtraSession ? (
          <div className="extra-session-banner">
            <Icon name="flame" size={15} />
            今日目标已完成，继续向前
          </div>
        ) : null}

        <div className={`study-card${revealed ? ' is-revealed' : ''}`}>
          <div className="study-card-top">
            <span className="study-eyebrow">
              {isFavoriteScope
                ? currentHasProgress
                  ? '收藏 · 复习'
                  : '收藏 · 新词'
                : mode === 'learn'
                  ? isExtraSession
                    ? '加练 · 新词'
                    : '新词'
                  : `复习 · 第 ${index + 1} 个`}
            </span>
            <div className="study-card-actions">
              <FavoriteButton word={displayWord} />
              <PronunciationControls word={displayWord} />
            </div>
          </div>

          <button
            type="button"
            className="study-reveal"
            onClick={() => setRevealed((value) => !value)}
            aria-expanded={revealed}
          >
            <span className={`study-word${wordSizeClass}`}>{displayWord}</span>
            <span className="study-phonetics">
              {currentEntry?.us ? (
                <span>
                  <em>US</em> /{currentEntry.us}/
                </span>
              ) : null}
              {currentEntry?.uk ? (
                <span>
                  <em>UK</em> /{currentEntry.uk}/
                </span>
              ) : null}
              {!currentEntry?.us && !currentEntry?.uk && currentPhonetic ? (
                <span>
                  <em>IPA</em> /{currentPhonetic}/
                </span>
              ) : null}
              {!currentEntry?.us && !currentEntry?.uk && !currentPhonetic ? (
                <span className="muted">点击朗读</span>
              ) : null}
            </span>

            {revealed ? (
              currentEntry ? (
                <span className="study-meaning">
                  {currentEntry.t.map((line, lineIndex) => (
                    <span className="meaning-line" key={lineIndex}>
                      {line}
                    </span>
                  ))}
                </span>
              ) : resolutionError ? (
                <span className="study-meaning study-meaning-muted">
                  释义暂时无法获取
                </span>
              ) : (
                <span className="study-meaning study-meaning-muted">
                  <span className="spinner small" aria-hidden="true" />
                  正在加载释义…
                </span>
              )
            ) : (
              <span className="study-hint">
                <span className="hint-dot" aria-hidden="true" />
                轻点卡片显示释义
              </span>
            )}
          </button>

          {revealed && resolutionError ? (
            <div className="study-resolution-error">
              <span>{resolutionError}</span>
              <button
                type="button"
                className="ghost-button compact"
                onClick={() => retryResolution(current.key)}
              >
                重试
              </button>
            </div>
          ) : null}

          {revealed ? (
            <WordDetailsSection
              key={displayWord}
              word={displayWord}
              autoOpen
              className="study-word-details"
            />
          ) : null}

          <div className="study-card-footer">
            <span className="muted small">
              {resolutionLoading
                ? '正在加载释义…'
                : resolutionError
                  ? '释义加载失败，可先跳过或重试'
                  : revealed
                    ? '根据回忆程度选择'
                    : '先在心里回想，再查看释义'}
            </span>
          </div>
        </div>

        <div className={`rating-row${revealed ? '' : ' is-locked'}`}>
          {ratings.map((option) => (
            <button
              key={option.rating}
              type="button"
              className={`rating-button tone-${option.tone}`}
              disabled={!revealed}
              onClick={() => handleRate(option)}
            >
              <span className="rating-label">{option.label}</span>
              <span className="rating-hint">{option.hint}</span>
            </button>
          ))}
        </div>

        <p className="session-tip">
          {isFavoriteScope
            ? currentHasProgress
              ? `按艾宾浩斯曲线更新这个词的复习时间；连续 ${AUTO_UNFAVORITE_STREAK} 次认识/记得后自动取消收藏。`
              : `已加入学习计划，明天开始复习；连续 ${AUTO_UNFAVORITE_STREAK} 次认识/记得后自动取消收藏。`
            : mode === 'learn'
              ? '新词会按艾宾浩斯曲线进入复习。'
              : '艾宾浩斯复习：次日 → 2天 → 4天 → 7天 → 15天 → 30天 → 60天'}
        </p>
      </main>

      {autoToast ? (
        <div className="toast" role="status">
          {autoToast}
        </div>
      ) : null}

      <ConfirmDialog
        open={exitOpen}
        title="要退出本次学习吗？"
        description="已经评分的单词会保留进度。"
        confirmLabel="退出"
        cancelLabel="继续学习"
        onConfirm={() => navigate(exitTarget)}
        onCancel={() => setExitOpen(false)}
      />
    </div>
  );
}

function SessionShell({
  title,
  onExit,
  children,
}: {
  title: string;
  onExit: () => void;
  children: ReactNode;
}) {
  return (
    <div className="session-page">
      <header className="session-header simple">
        <button type="button" className="icon-button" aria-label="退出" onClick={onExit}>
          <Icon name="back" size={22} />
        </button>
        <span className="session-title">{title}</span>
        <div className="session-header-spacer" aria-hidden="true" />
      </header>
      <main className="session-shell-content">{children}</main>
    </div>
  );
}

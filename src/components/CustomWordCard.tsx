import { useEffect, useState } from 'react';
import { wordKey } from '../lib/customLists';
import {
  loadWordExamples,
  resolveCustomWord,
  type CustomWordResolution,
} from '../lib/customWordData';
import { isMastered } from '../lib/srs';
import type { WordExample } from '../lib/wordDetails';
import { useAppState } from '../state/AppState';
import { FavoriteButton } from './FavoriteButton';
import { PronunciationControls } from './PronunciationControls';
import { WordDetailsSection } from './WordDetailsSection';

type ResolutionView =
  | { status: 'loading' }
  | { status: 'ready'; resolution: CustomWordResolution }
  | { status: 'error'; message: string };

type ExampleView =
  | { status: 'loading' }
  | { status: 'ready'; examples: WordExample[] }
  | { status: 'error'; message: string };

export function CustomWordCard({ word }: { word: string }) {
  const { state } = useAppState();
  const [resolution, setResolution] = useState<ResolutionView>({ status: 'loading' });
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let active = true;
    setResolution({ status: 'loading' });
    resolveCustomWord(word)
      .then((result) => {
        if (active) setResolution({ status: 'ready', resolution: result });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setResolution({
          status: 'error',
          message: error instanceof Error ? error.message : '释义加载失败',
        });
      });
    return () => {
      active = false;
    };
  }, [word, retryToken]);

  const progress = state.progress[wordKey(word)];
  const statusLabel = !progress ? '未学' : isMastered(progress) ? '已掌握' : '已学';
  const statusClass = !progress
    ? 'is-new'
    : isMastered(progress)
      ? 'is-mastered'
      : 'is-learned';
  const phonetic = resolution.status === 'ready' ? resolution.resolution.phonetic : null;

  return (
    <article className="dict-entry-card custom-word-card">
      <div className="dict-entry-head">
        <div className="dict-word-block">
          <div className="custom-word-title-row">
            <h3>{word}</h3>
            <span className={`custom-word-status ${statusClass}`}>{statusLabel}</span>
          </div>
          {phonetic ? (
            <div className="dict-phonetics">
              <span>
                <em>IPA</em> /{phonetic}/
              </span>
            </div>
          ) : null}
        </div>
        <div className="dict-entry-actions">
          <FavoriteButton word={word} />
          <PronunciationControls word={word} />
        </div>
      </div>

      <div className="dict-meanings custom-word-meanings">
        {resolution.status === 'loading' ? (
          <p className="custom-word-loading" aria-live="polite">
            <span className="spinner small" aria-hidden="true" />
            正在获取释义…
          </p>
        ) : null}

        {resolution.status === 'error' ? (
          <div className="custom-word-error">
            <span>{resolution.message}</span>
            <button
              type="button"
              className="ghost-button compact"
              onClick={() => setRetryToken((value) => value + 1)}
            >
              重试
            </button>
          </div>
        ) : null}

        {resolution.status === 'ready'
          ? resolution.resolution.entry.t.map((line, index) => (
              <p key={`${line}-${index}`}>{line}</p>
            ))
          : null}
      </div>

      <WordExamples word={word} />
      <WordDetailsSection word={word} title="详细释义与双语例句" />
    </article>
  );
}

function WordExamples({ word }: { word: string }) {
  const [view, setView] = useState<ExampleView>({ status: 'loading' });
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let active = true;
    setView({ status: 'loading' });
    loadWordExamples(word)
      .then((examples) => {
        if (active) setView({ status: 'ready', examples });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setView({
          status: 'error',
          message: error instanceof Error ? error.message : '例句加载失败',
        });
      });
    return () => {
      active = false;
    };
  }, [word, retryToken]);

  if (view.status === 'loading') {
    return (
      <p className="custom-examples-loading" aria-live="polite">
        <span className="spinner small" aria-hidden="true" />
        正在加载例句…
      </p>
    );
  }

  if (view.status === 'error') {
    return (
      <div className="custom-examples-error">
        <span>{view.message}</span>
        <button
          type="button"
          className="ghost-button compact"
          onClick={() => setRetryToken((value) => value + 1)}
        >
          重试
        </button>
      </div>
    );
  }

  if (view.examples.length === 0) {
    return <p className="muted tiny custom-examples-empty">暂无例句</p>;
  }

  return (
    <div className="custom-examples">
      <h4>例句</h4>
      <ul>
        {view.examples.map((item, index) => (
          <li key={`${item.en}-${index}`}>
            <p className="example-en">{item.en}</p>
            {item.zh ? <p className="example-zh">{item.zh}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

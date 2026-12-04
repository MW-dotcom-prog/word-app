import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ConfirmDialog, EmptyState, ProgressBar } from '../components/Common';
import { CustomWordCard } from '../components/CustomWordCard';
import { Icon } from '../components/Icon';
import { customListKeys, findCustomList, wordKey } from '../lib/customLists';
import { getLearnedCount } from '../lib/selectors';
import { useAppState } from '../state/AppState';

const PAGE_SIZE = 20;

export default function CustomListPage() {
  const { listId = '' } = useParams<{ listId: string }>();
  const navigate = useNavigate();
  const { state, dispatch } = useAppState();
  const list = findCustomList(state.customLists, listId);

  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query, listId]);

  const filtered = useMemo(() => {
    if (!list) return [];
    const needle = query.trim().toLowerCase();
    if (!needle) return list.words;
    return list.words.filter((word) => word.toLowerCase().includes(needle));
  }, [list, query]);

  if (!list) {
    return (
      <div className="page">
        <header className="page-header">
          <Link to="/lists" className="back-link">
            <Icon name="back" size={15} />
            词库
          </Link>
          <p className="eyebrow">CUSTOM LIST</p>
          <h1 className="page-title">词库不存在</h1>
        </header>
        <EmptyState
          icon="book"
          title="这个自定义词库已经被删除"
          description="回到词库页可以新建或查看其他词库。"
        >
          <Link className="primary-button" to="/lists">
            返回词库
          </Link>
        </EmptyState>
      </div>
    );
  }

  const keys = customListKeys(list);
  const learned = getLearnedCount(keys, state.progress);
  const isActive = state.settings.activeListId === list.id;
  const importedDate = list.createdAt.slice(0, 10);
  const visibleWords = filtered.slice(0, visibleCount);
  const remaining = Math.max(0, filtered.length - visibleWords.length);

  const startLearning = () => {
    if (!isActive) dispatch({ type: 'setActiveList', listId: list.id });
    navigate('/learn');
  };

  const handleDelete = () => {
    dispatch({ type: 'removeCustomList', listId: list.id });
    setDeleteOpen(false);
    navigate('/lists');
  };

  return (
    <div className="page custom-list-page">
      <header className="page-header custom-list-page-header">
        <Link to="/lists" className="back-link">
          <Icon name="back" size={15} />
          词库
        </Link>
        <p className="eyebrow">CUSTOM LIST</p>
        <h1 className="page-title">{list.name}</h1>
        <p className="page-subtitle">
          自定义词库{importedDate ? ` · 导入于 ${importedDate}` : ''} · 已学 {learned} /{' '}
          {keys.length}
          {isActive ? ' · 当前词库' : ''}
        </p>
        <div className="custom-list-progress">
          <ProgressBar value={learned} max={keys.length} label={`${list.name}学习进度`} />
        </div>
        <div className="custom-list-header-actions">
          <button type="button" className="primary-button compact" onClick={startLearning}>
            <Icon name="book" size={15} />
            开始学习
          </button>
          <button
            type="button"
            className="danger-outline-button compact"
            onClick={() => setDeleteOpen(true)}
          >
            <Icon name="trash" size={15} />
            删除词库
          </button>
        </div>
      </header>

      <div className="search-box">
        <Icon name="search" size={20} />
        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="在本词库中搜索"
          aria-label="搜索词库中的单词"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
        {query ? (
          <button
            type="button"
            className="search-clear"
            aria-label="清空搜索"
            onClick={() => setQuery('')}
          >
            <Icon name="close" size={16} />
          </button>
        ) : null}
      </div>

      <p className="muted tiny custom-list-hint">
        释义优先从内置词库读取；词库外单词会自动联网查询。例句来自在线词典，成功获取的释义会缓存在本机。
      </p>

      {filtered.length === 0 ? (
        <EmptyState
          icon="search"
          title="没有匹配的单词"
          description="换一个关键词试试。"
        />
      ) : (
        <>
          <div className="custom-word-list">
            {visibleWords.map((word) => (
              <CustomWordCard key={wordKey(word)} word={word} />
            ))}
          </div>

          {remaining > 0 ? (
            <button
              type="button"
              className="ghost-button custom-load-more"
              onClick={() => setVisibleCount((value) => value + PAGE_SIZE)}
            >
              显示更多（还剩 {remaining} 个）
            </button>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={deleteOpen}
        title={`删除「${list.name}」？`}
        description="这个自定义词库会从词库列表中移除；已学单词的进度和收藏会保留，之后仍可能出现在复习队列中。"
        confirmLabel="删除词库"
        danger
        onConfirm={handleDelete}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  );
}

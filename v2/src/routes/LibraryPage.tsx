import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { CoverArt } from '@v2/components/CoverArt';
import { applyAmbientAura, SOURCE_META } from '@v2/lib/covers';
import { useInspectorActions } from '@v2/lib/inspector-store';
import {
  useDownloadedEpisodes,
  useLibraryIndex,
  useOfflineProfile,
  useOnline,
} from '@v2/lib/offline-db';
import { clamp } from '@v2/lib/prefs';
import type { V2LibraryIndexItem } from '@v2/types/api';

const filters = [
  { id: 'all', label: '전체' },
  { id: 'reading', label: '읽는 중' },
  { id: 'new', label: '신규 화' },
  { id: 'offline', label: '오프라인' },
  { id: 'completed', label: '완결' },
] as const;

const emptyLibrary: V2LibraryIndexItem[] = [];
const percentOf = (part: number, total: number) =>
  total > 0 ? clamp((part / total) * 100, 0, 100) : 0;
const dateFormatter = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' });

type Filter = (typeof filters)[number]['id'];
type Sort = 'recent' | 'episodes' | 'progress' | 'title';

export function LibraryPage() {
  const library = useLibraryIndex();
  const online = useOnline();
  const profileId = useOfflineProfile();
  const downloads = useDownloadedEpisodes(profileId);
  const { setOpenRegisterDialog, setNovelContext, openInspector } = useInspectorActions();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const items = library.data?.items ?? emptyLibrary;
  const current = library.data?.continueReading;
  const hero = current ?? items[0];
  const heroId = hero?.novelId;
  const heroSource = hero?.sourceType;
  const savedByNovel = useMemo(() => {
    const groups = new Map<string, Set<string>>();
    for (const row of downloads ?? []) {
      let episodes = groups.get(row.novelId);
      if (!episodes) groups.set(row.novelId, (episodes = new Set()));
      episodes.add(row.episodeId);
    }
    return groups;
  }, [downloads]);

  useEffect(() => {
    setNovelContext(heroId ?? null);
    if (heroId) applyAmbientAura(heroId, heroSource);
    return () => {
      setNovelContext(null);
      document.documentElement.style.removeProperty('--aura-1');
      document.documentElement.style.removeProperty('--aura-2');
    };
  }, [heroId, heroSource, setNovelContext]);

  function restoreAura() {
    if (heroId) applyAmbientAura(heroId, heroSource);
  }

  const counts = library.data?.filterCounts;
  const filterCounts: Record<Filter, number> = {
    all: counts?.all ?? 0,
    reading: counts?.reading ?? 0,
    new: counts?.new ?? 0,
    offline: savedByNovel.size,
    completed: counts?.completed ?? 0,
  };
  const searchIndex = useMemo(
    () =>
      items.map((item) => ({
        item,
        text: [
          item.titleKo,
          item.titleJa,
          item.authorName,
          item.sourceId,
          SOURCE_META[item.sourceType].label,
        ]
          .join(' ')
          .normalize('NFKC')
          .toLocaleLowerCase(),
      })),
    [items]
  );

  const terms = search.trim().normalize('NFKC').toLocaleLowerCase().split(/\s+/);
  const filtered = searchIndex
    .filter(({ item, text }) => {
      if (!terms.every((term) => text.includes(term))) return false;
      switch (filter) {
        case 'reading':
          return Boolean(item.currentEpisodeId);
        case 'new':
          return item.hasNewEpisodes;
        case 'offline':
          return savedByNovel.has(item.novelId);
        case 'completed':
          return item.isCompleted;
        default:
          return true;
      }
    })
    .map(({ item }) => item);
  const matches = filtered.sort((a, b) => {
    switch (sort) {
      case 'episodes':
        return b.totalEpisodes - a.totalEpisodes;
      case 'progress':
        return (
          percentOf(b.readEpisodes, b.totalEpisodes) - percentOf(a.readEpisodes, a.totalEpisodes)
        );
      case 'title':
        return (a.titleKo || a.titleJa).localeCompare(b.titleKo || b.titleJa, 'ko');
      default:
        return (b.lastReadAt ?? b.subscribedAt).localeCompare(a.lastReadAt ?? a.subscribedAt);
    }
  });
  const newEpisodeCount = items.reduce((total, item) => total + item.newEpisodeCount, 0);
  const offlineCount = Array.from(savedByNovel.values()).reduce(
    (total, episodes) => total + episodes.size,
    0
  );

  return (
    <div className="library-page">
      <header className="issue-head">
        <div>
          <h1 className="page-h1">공용 서재</h1>
        </div>
        <dl className="metrics-row">
          <div className="m-item">
            <dt className="m-lbl">소장 작품</dt>
            <dd className="m-val tnum">{items.length}</dd>
          </div>
          <div className="m-item">
            <dt className="m-lbl">신규 미열람</dt>
            <dd className="m-val metric-shu tnum">{newEpisodeCount}</dd>
          </div>
          <div className="m-item">
            <dt className="m-lbl">오프라인 보관</dt>
            <dd className="m-val metric-jade tnum">{offlineCount}</dd>
          </div>
        </dl>
      </header>
      {hero ? (
        <article className="fusion-hero">
          <div className="silk-ribbon" aria-hidden="true" />
          <Link to="/novels/$novelId" params={{ novelId: hero.novelId }} className="hero-cover">
            <CoverArt novel={hero} eager />
          </Link>
          <div className="hero-main">
            <div>
              <p className="v2-kicker">
                {current ? '지금 펼쳐둔 책' : '서재의 책'} · {SOURCE_META[hero.sourceType].label}
              </p>
              <h2 className="hero-title">{hero.titleKo || hero.titleJa}</h2>
              {hero.titleKo && hero.titleJa !== hero.titleKo ? (
                <p className="hero-ja" lang="ja">
                  {hero.titleJa}
                </p>
              ) : null}
              {hero.synopsisKo || hero.synopsisJa ? (
                <p className="hero-syn" lang={hero.synopsisKo ? 'ko' : 'ja'}>
                  {hero.synopsisKo || hero.synopsisJa}
                </p>
              ) : null}
            </div>
            <div>
              <div className="prog-row">
                <span className="prog-title">
                  {hero.currentEpisodeTitleKo ??
                    hero.currentEpisodeTitleJa ??
                    (hero.currentEpisodeNumber
                      ? `제${hero.currentEpisodeNumber}화`
                      : '독서 진행률')}
                </span>
                <span className="mono-muted tnum">
                  {hero.readEpisodes}/{hero.totalEpisodes}화
                  {hero.progressPercent != null ? ` · ${Math.round(hero.progressPercent)}%` : ''}
                </span>
              </div>
              <div className="prog-track" aria-hidden="true">
                <div
                  className="prog-fill"
                  style={{ width: `${percentOf(hero.readEpisodes, hero.totalEpisodes)}%` }}
                />
              </div>
              <div className="btn-row">
                {hero.currentEpisodeId ? (
                  <Link
                    className="v2-btn-primary"
                    to="/reader/$episodeId"
                    params={{ episodeId: hero.currentEpisodeId }}
                  >
                    계속 읽기 →
                  </Link>
                ) : (
                  <Link
                    className="v2-btn-primary"
                    to="/novels/$novelId"
                    params={{ novelId: hero.novelId }}
                  >
                    작품 열기 →
                  </Link>
                )}
                <button
                  className="v2-btn-soft"
                  onClick={() => openInspector('glossary', { novelId: hero.novelId })}
                >
                  용어집 · 대기열 인스펙터
                </button>
              </div>
            </div>
          </div>
          <dl className="hero-meta-col">
            <div className="kv">
              <dt className="kv-k">번역 완료</dt>
              <dd className="kv-v tnum">
                {hero.translatedEpisodes} / {hero.totalEpisodes}화
              </dd>
            </div>
            <div className="kv">
              <dt className="kv-k">기기 저장</dt>
              <dd className="kv-v tnum">{savedByNovel.get(hero.novelId)?.size ?? 0}화 보관</dd>
            </div>
            <div className="kv">
              <dt className="kv-k">연재 상태</dt>
              <dd className="kv-v">{hero.isCompleted ? '완결' : '연재 중'}</dd>
            </div>
            <div className="kv">
              <dt className="kv-k">최근 갱신</dt>
              <dd className="kv-v">{dateFormatter.format(new Date(hero.updatedAt))}</dd>
            </div>
            {hero.authorName ? <div className="hero-byline">{hero.authorName}</div> : null}
          </dl>
        </article>
      ) : null}
      <div className="shelf-bar">
        <div className="filter-rail" role="group" aria-label="서재 필터">
          {filters.map((option) => (
            <button
              className="f-chip"
              key={option.id}
              aria-pressed={filter === option.id}
              onClick={() => setFilter(option.id)}
            >
              {option.label}
              <span className="f-cnt">{filterCounts[option.id]}</span>
            </button>
          ))}
        </div>
        <div className="search-group">
          <input
            type="search"
            aria-label="서재 검색"
            placeholder="제목, 작가, 작품 코드…"
            className="search-input"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <select
            className="sort-sel"
            aria-label="작품 정렬"
            value={sort}
            onChange={(event) => setSort(event.target.value as Sort)}
          >
            <option value="recent">최근 활동</option>
            <option value="episodes">회차 많은 순</option>
            <option value="progress">진행률 순</option>
            <option value="title">제목순</option>
          </select>
          <button
            className="v2-btn-soft shelf-register"
            disabled={!online}
            onClick={() => setOpenRegisterDialog(true)}
          >
            + 작품 등록
          </button>
        </div>
      </div>
      {!online || library.data?.fromOffline ? (
        <p className="shelf-offline" role="status">
          오프라인 · 기기에 저장된 서재
        </p>
      ) : null}
      {library.isPending ? (
        <p className="empty-state" role="status">
          서재를 불러오는 중…
        </p>
      ) : library.isError && !library.data ? (
        <section className="empty-state">
          <h2>서재를 열 수 없습니다</h2>
          <p>{library.error.message}</p>
          <button className="v2-btn-soft" onClick={() => void library.refetch()}>
            다시 시도
          </button>
        </section>
      ) : matches.length ? (
        <section className="shelf-grid" aria-label="서재 작품">
          {matches.map((item) => (
            <BookCard
              key={item.novelId}
              item={item}
              offlineCount={savedByNovel.get(item.novelId)?.size ?? 0}
              activateAura={() => applyAmbientAura(item.novelId, item.sourceType)}
              restoreAura={restoreAura}
            />
          ))}
        </section>
      ) : (
        <section className="empty-state">
          <h2>{items.length ? '조건에 맞는 작품이 없습니다' : '아직 서재에 작품이 없습니다'}</h2>
          {items.length ? (
            <button
              className="v2-btn-soft"
              onClick={() => {
                setFilter('all');
                setSearch('');
              }}
            >
              검색 조건 초기화
            </button>
          ) : (
            <p>작품 URL을 등록하면 이곳에서 읽을 수 있습니다.</p>
          )}
        </section>
      )}
    </div>
  );
}

function BookCard({
  item,
  offlineCount,
  activateAura,
  restoreAura,
}: {
  item: V2LibraryIndexItem;
  offlineCount: number;
  activateAura: () => void;
  restoreAura: () => void;
}) {
  const source = SOURCE_META[item.sourceType];
  return (
    <Link
      to="/novels/$novelId"
      params={{ novelId: item.novelId }}
      className="shelf-card"
      onPointerEnter={activateAura}
      onPointerLeave={restoreAura}
      onFocus={activateAura}
      onBlur={restoreAura}
    >
      <div className="card-cover">
        <CoverArt novel={item} />
        {item.hasNewEpisodes ? (
          <span className="badge-new">+{item.newEpisodeCount} 신규</span>
        ) : null}
        {offlineCount ? <span className="badge-off">↓ {offlineCount}화 저장</span> : null}
      </div>
      <div className="card-meta">
        <span className="src-dot">
          <i style={{ background: source.color }} />
          {source.short}
        </span>
        <span>{item.isCompleted ? '완결' : '연재 중'}</span>
      </div>
      <h2 className="card-title">{item.titleKo || item.titleJa}</h2>
      {item.authorName ? <p className="card-author">{item.authorName}</p> : null}
      <div className="card-foot">
        <div className="card-nums tnum">
          <span>
            {item.readEpisodes}/{item.totalEpisodes}화
          </span>
          <span>번역 {item.translatedEpisodes}화</span>
        </div>
        <div className="prog-track" aria-hidden="true">
          <div
            className="prog-fill"
            style={{ width: `${percentOf(item.readEpisodes, item.totalEpisodes)}%` }}
          />
        </div>
      </div>
    </Link>
  );
}

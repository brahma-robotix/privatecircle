import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleIcon } from '../common/CircleIcon';
import {
  DEFAULT_NEWS_LANGUAGES,
  DEFAULT_NEWS_TOPICS,
  NEWS_AUTO_REFRESH_MS,
  NEWS_LANGUAGES,
  NEWS_MANUAL_COOLDOWN_MS,
  NEWS_TOPICS,
  NewsArticle,
  NewsLanguage,
  NewsTopic,
  fetchPublicNewsCatalog,
  formatRelativeTime,
  loadLocalBookmarks,
  loadLocalList,
  readCachedNewsCatalog,
  saveLocalJson,
  validateAndDeduplicateArticles,
} from '../../services/newsService';

// Keep named export compatible with existing tests verifying HTTPS validation & dedup.
export function headlines(data: unknown): NewsArticle[] {
  return validateAndDeduplicateArticles(data);
}

interface NewsStripProps {
  userId: string;
  demo?: boolean;
}

const PULL_TRIGGER_PX = 56;

export function NewsStrip({ userId, demo = false }: NewsStripProps) {
  const topicsKey = `pc.topics.${userId}`;
  const langsKey = `pc.news.langs.${userId}`;
  const bookmarksKey = `pc.news.bookmarks.${userId}`;

  const [selectedTopics, setSelectedTopics] = useState<NewsTopic[]>(() =>
    loadLocalList<NewsTopic>(topicsKey, NEWS_TOPICS, DEFAULT_NEWS_TOPICS)
  );
  const [selectedLanguages, setSelectedLanguages] = useState<NewsLanguage[]>(() =>
    loadLocalList<NewsLanguage>(
      langsKey,
      NEWS_LANGUAGES.map((l) => l.code),
      DEFAULT_NEWS_LANGUAGES
    )
  );
  const [bookmarks, setBookmarks] = useState<NewsArticle[]>(() =>
    loadLocalBookmarks(bookmarksKey)
  );
  const [articles, setArticles] = useState<NewsArticle[]>(() =>
    demo ? [] : readCachedNewsCatalog().articles
  );
  const [cachedAt, setCachedAt] = useState<number | null>(() =>
    demo ? null : readCachedNewsCatalog().cachedAt
  );
  const [loading, setLoading] = useState<boolean>(!demo && readCachedNewsCatalog().articles.length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [offline, setOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );
  const [feedError, setFeedError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [viewTab, setViewTab] = useState<'feed' | 'saved'>('feed');
  const [storageWarning, setStorageWarning] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Set<string>>(() => new Set());
  const [pullOffset, setPullOffset] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);

  const lastFetchRef = useRef<number>(0);
  const abortRef = useRef<AbortController | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);

  const runFetch = useCallback(
    async (isManual: boolean) => {
      if (demo) return;
      const now = Date.now();
      if (isManual && now < cooldownUntil) {
        return;
      }
      if (!isManual && lastFetchRef.current && now - lastFetchRef.current < NEWS_AUTO_REFRESH_MS) {
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (isManual) {
        setRefreshing(true);
        setCooldownUntil(now + NEWS_MANUAL_COOLDOWN_MS);
      } else if (articles.length === 0) {
        setLoading(true);
      }

      try {
        const result = await fetchPublicNewsCatalog(controller.signal);
        if (controller.signal.aborted) return;
        setArticles(result.articles);
        setCachedAt(result.cachedAt);
        setOffline(result.offline);
        setFeedError(result.error);
        if (!result.error) {
          lastFetchRef.current = Date.now();
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError' && !controller.signal.aborted) {
          setFeedError('Could not load news right now.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [articles.length, cooldownUntil, demo]
  );

  useEffect(() => {
    if (demo) return;
    void runFetch(false);

    const refreshIfVisible = () => {
      if (!document.hidden) {
        void runFetch(false);
      }
    };
    const timer = window.setInterval(refreshIfVisible, NEWS_AUTO_REFRESH_MS);
    const clock = window.setInterval(() => setNowMs(Date.now()), 60_000);
    const onOnline = () => {
      setOffline(false);
      void runFetch(false);
    };
    const onOffline = () => {
      setOffline(true);
      setFeedError('You are offline. Showing saved headlines.');
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', refreshIfVisible);

    return () => {
      abortRef.current?.abort();
      window.clearInterval(timer);
      window.clearInterval(clock);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [demo, runFetch]);

  const toggleTopic = (topic: NewsTopic) => {
    const next = selectedTopics.includes(topic)
      ? selectedTopics.filter((t) => t !== topic)
      : [...selectedTopics, topic];
    setSelectedTopics(next);
    if (!saveLocalJson(topicsKey, next)) {
      setStorageWarning(true);
    }
  };

  const toggleLanguage = (lang: NewsLanguage) => {
    const next = selectedLanguages.includes(lang)
      ? selectedLanguages.filter((l) => l !== lang)
      : [...selectedLanguages, lang];
    setSelectedLanguages(next);
    if (!saveLocalJson(langsKey, next)) {
      setStorageWarning(true);
    }
  };

  const toggleBookmark = (article: NewsArticle) => {
    setBookmarks((prev) => {
      const exists = prev.some((b) => b.url === article.url);
      const next = exists ? prev.filter((b) => b.url !== article.url) : [article, ...prev];
      if (!saveLocalJson(bookmarksKey, next)) {
        setStorageWarning(true);
      }
      return next;
    });
  };

  const bookmarkedUrls = useMemo(() => new Set(bookmarks.map((b) => b.url)), [bookmarks]);

  const filteredArticles = useMemo(() => {
    const sourceList = viewTab === 'saved' ? bookmarks : articles;
    if (viewTab === 'saved') return sourceList;
    if (!selectedTopics.length || !selectedLanguages.length) return [];
    const topicSet = new Set(selectedTopics);
    const langSet = new Set(selectedLanguages);
    return sourceList.filter((a) => topicSet.has(a.topic) && langSet.has(a.language));
  }, [articles, bookmarks, selectedLanguages, selectedTopics, viewTab]);

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const el = feedScrollRef.current;
    if (!el || el.scrollTop > 0 || refreshing) return;
    touchStartYRef.current = e.touches[0].clientY;
  };

  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null) return;
    const delta = e.touches[0].clientY - touchStartYRef.current;
    if (delta > 0) {
      setPullOffset(Math.min(72, delta * 0.55));
    } else {
      setPullOffset(0);
    }
  };

  const onTouchEnd = () => {
    if (pullOffset >= PULL_TRIGGER_PX && !refreshing) {
      void runFetch(true);
    }
    touchStartYRef.current = null;
    setPullOffset(0);
  };

  const cooldownRemainingSec = Math.max(0, Math.ceil((cooldownUntil - nowMs) / 1000));
  const langMetaByCode = useMemo(
    () => new Map(NEWS_LANGUAGES.map((l) => [l.code, l])),
    []
  );

  return (
    <section className="pc-news" aria-label="News for you">
      <div className="pc-section">
        <h3>News for you</h3>
        <div className="pc-news-header-actions">
          <button
            type="button"
            className="pc-news-refresh-btn"
            onClick={() => void runFetch(true)}
            disabled={demo || refreshing || offline || cooldownRemainingSec > 0}
            aria-label={cooldownRemainingSec > 0 ? `Refresh available in ${cooldownRemainingSec}s` : 'Refresh news'}
            title={cooldownRemainingSec > 0 ? `Wait ${cooldownRemainingSec}s (rate limit protection)` : 'Refresh news'}
          >
            {refreshing ? 'Refreshing…' : cooldownRemainingSec > 0 ? `${cooldownRemainingSec}s` : '↻ Refresh'}
          </button>
          <button
            type="button"
            aria-expanded={editing}
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? 'Done' : 'Interests'} <CircleIcon name="interests" size={17} />
          </button>
        </div>
      </div>

      <div className="pc-news-tabs" role="tablist" aria-label="News view">
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === 'feed'}
          className={viewTab === 'feed' ? 'active' : ''}
          onClick={() => setViewTab('feed')}
        >
          Feed ({viewTab === 'feed' ? filteredArticles.length : articles.filter((a) => selectedTopics.includes(a.topic) && selectedLanguages.includes(a.language)).length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === 'saved'}
          className={viewTab === 'saved' ? 'active' : ''}
          onClick={() => setViewTab('saved')}
        >
          Saved ({bookmarks.length})
        </button>
        {cachedAt && !loading && (
          <span className="pc-news-updated">
            Updated {formatRelativeTime(new Date(cachedAt).toISOString(), nowMs)}
          </span>
        )}
      </div>

      {editing && (
        <div className="pc-news-prefs" aria-label="News preferences">
          <p className="pc-news-privacy-note">
            Your interests and bookmarks stay only on this device and are never sent to news providers.
          </p>
          <span className="pc-news-pref-label">Languages</span>
          <div className="pc-topics">
            {NEWS_LANGUAGES.map((lang) => (
              <button
                key={lang.code}
                type="button"
                className="pc-lang-chip"
                aria-pressed={selectedLanguages.includes(lang.code)}
                onClick={() => toggleLanguage(lang.code)}
              >
                {lang.label}
              </button>
            ))}
          </div>
          <span className="pc-news-pref-label">Topics</span>
          <div className="pc-topics">
            {NEWS_TOPICS.map((topic) => (
              <button
                key={topic}
                type="button"
                aria-pressed={selectedTopics.includes(topic)}
                onClick={() => toggleTopic(topic)}
              >
                {topic}
              </button>
            ))}
          </div>
          {storageWarning && (
            <p role="status" className="pc-news-pref-note">
              Your preferences will reset when you leave this screen.
            </p>
          )}
        </div>
      )}

      {(offline || feedError) && (
        <div className="pc-offline-banner" role="status">
          <span>{offline ? 'Offline mode · ' : ''}{feedError || 'Showing cached headlines.'}</span>
          {!demo && !offline && (
            <button
              type="button"
              className="btn-link btn-sm"
              onClick={() => {
                setCooldownUntil(0);
                void runFetch(true);
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      <div
        ref={feedScrollRef}
        className="pc-news-feed"
        aria-busy={loading || refreshing}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        {pullOffset > 6 && (
          <div className="pc-pull-indicator" role="status" style={{ height: `${Math.min(44, pullOffset)}px` }}>
            {pullOffset >= PULL_TRIGGER_PX ? 'Release to refresh' : 'Pull to refresh'}
          </div>
        )}

        {loading ? (
          <div className="pc-news-skeleton-list" aria-label="Loading news">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="pc-news-skeleton" />
            ))}
          </div>
        ) : filteredArticles.length === 0 ? (
          <div className="pc-card pc-news-empty">
            {viewTab === 'saved' ? (
              <p>No saved articles yet. Bookmark any story to read it later offline.</p>
            ) : !selectedTopics.length || !selectedLanguages.length ? (
              <p>Choose at least one topic and language in Interests to see headlines here.</p>
            ) : (
              <>
                <p>No matching headlines for your current topics and languages yet.</p>
                <button
                  type="button"
                  className="pc-link"
                  onClick={() => {
                    setSelectedTopics([...NEWS_TOPICS]);
                    setSelectedLanguages([...DEFAULT_NEWS_LANGUAGES]);
                    saveLocalJson(topicsKey, [...NEWS_TOPICS]);
                    saveLocalJson(langsKey, [...DEFAULT_NEWS_LANGUAGES]);
                  }}
                >
                  Show all topics &amp; languages
                </button>
              </>
            )}
          </div>
        ) : (
          filteredArticles.map((card) => {
            const isSaved = bookmarkedUrls.has(card.url);
            const showThumb = Boolean(card.imageUrl) && !brokenImages.has(card.url);
            const langMeta = langMetaByCode.get(card.language);
            const timeLabel = formatRelativeTime(card.publishedAt, nowMs);

            return (
              <article key={card.url} className="pc-news-card">
                <a
                  href={card.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pc-news-card-link"
                >
                  {showThumb ? (
                    <img
                      src={card.imageUrl}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="pc-news-thumb"
                      onError={() =>
                        setBrokenImages((prev) => {
                          const next = new Set(prev);
                          next.add(card.url);
                          return next;
                        })
                      }
                    />
                  ) : (
                    <span
                      className={`pc-news-thumb pc-news-thumb-fallback tile-${NEWS_TOPICS.indexOf(card.topic) % 6}`}
                      aria-hidden="true"
                    >
                      <CircleIcon
                        name={card.topic === 'Travel' ? 'location' : card.topic === 'Robotics' ? 'settings' : 'external'}
                        size={26}
                      />
                    </span>
                  )}

                  <div className="pc-news-body">
                    <div className="pc-news-meta">
                      <span className="pc-news-topic">{card.topic}</span>
                      <span className="pc-news-lang">{langMeta?.short || card.language.toUpperCase()}</span>
                      {timeLabel && <span className="pc-news-time">{timeLabel}</span>}
                    </div>
                    <h4 className="pc-news-headline">{card.title}</h4>
                    {card.summary && <p className="pc-news-summary">{card.summary}</p>}
                    <span className="pc-news-source">
                      {card.source} <CircleIcon name="external" size={12} />
                    </span>
                  </div>
                </a>

                <button
                  type="button"
                  className={`pc-bookmark-btn ${isSaved ? 'saved' : ''}`}
                  aria-pressed={isSaved}
                  aria-label={isSaved ? `Remove bookmark for ${card.title}` : `Bookmark ${card.title}`}
                  title={isSaved ? 'Saved' : 'Save for later'}
                  onClick={() => toggleBookmark(card)}
                >
                  {isSaved ? '★' : '☆'}
                </button>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}

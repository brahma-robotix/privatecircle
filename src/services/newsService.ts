export const NEWS_TOPICS = [
  'Technology',
  'AI',
  'Robotics',
  'Science',
  'Space',
  'Sports',
  'Gaming',
  'Movies',
  'Travel',
  'India',
  'World',
  'Education',
] as const;

export type NewsTopic = (typeof NEWS_TOPICS)[number];

export const NEWS_LANGUAGES = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'te', label: 'తెలుగు', short: 'తె' },
  { code: 'tr', label: 'Türkçe', short: 'TR' },
] as const;

export type NewsLanguage = (typeof NEWS_LANGUAGES)[number]['code'];

export interface NewsArticle {
  id: string;
  title: string;
  summary: string;
  topic: NewsTopic;
  language: NewsLanguage;
  source: string;
  url: string;
  imageUrl?: string;
  publishedAt: string;
}

export interface NewsCatalogResult {
  articles: NewsArticle[];
  offline: boolean;
  cachedAt: number | null;
  error: string | null;
}

export const NEWS_AUTO_REFRESH_MS = 15 * 60 * 1000;
export const NEWS_MANUAL_COOLDOWN_MS = 60 * 1000;

const CACHE_KEY = 'pc.news.cache.v1';
const VALID_LANG_SET = new Set<string>(NEWS_LANGUAGES.map((l) => l.code));
const VALID_TOPIC_SET = new Set<string>(NEWS_TOPICS);

export const DEFAULT_NEWS_TOPICS: NewsTopic[] = [
  'Technology',
  'AI',
  'Robotics',
  'Science',
  'Space',
  'India',
  'World',
];

export const DEFAULT_NEWS_LANGUAGES: NewsLanguage[] = ['en', 'te', 'tr'];

function sanitizeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' || !parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function canonicalizeArticleUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_|at_medium|at_campaign|ocid|ref$)/i.test(key)) {
        u.searchParams.delete(key);
      }
    }
    return u.toString().replace(/\/+$/, '');
  } catch {
    return raw;
  }
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Validates HTTPS-only URLs, enforces schema & licensing attribution fields,
 * removes duplicate URLs/titles, and sorts newest-first.
 */
export function validateAndDeduplicateArticles(data: unknown): NewsArticle[] {
  if (!Array.isArray(data)) return [];
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const out: NewsArticle[] = [];

  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const source = typeof item.source === 'string' ? item.source.trim() : '';
    const topic = typeof item.topic === 'string' && VALID_TOPIC_SET.has(item.topic)
      ? (item.topic as NewsTopic)
      : null;
    const language: NewsLanguage =
      typeof item.language === 'string' && VALID_LANG_SET.has(item.language)
        ? (item.language as NewsLanguage)
        : 'en';
    const safeUrl = sanitizeHttpsUrl(item.url);

    if (!title || !source || !topic || !safeUrl) continue;

    const canonUrl = canonicalizeArticleUrl(safeUrl);
    const titleKey = normalizeTitleKey(title);
    if (seenUrls.has(canonUrl) || (titleKey && seenTitles.has(titleKey))) continue;
    seenUrls.add(canonUrl);
    if (titleKey) seenTitles.add(titleKey);

    const imageUrl = sanitizeHttpsUrl(item.imageUrl) || undefined;
    const summary = typeof item.summary === 'string' ? item.summary.trim() : '';
    const rawDate = typeof item.publishedAt === 'string' ? Date.parse(item.publishedAt) : NaN;
    const publishedAt = Number.isFinite(rawDate)
      ? new Date(rawDate).toISOString()
      : new Date(0).toISOString();
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : `${language}-${topic.toLowerCase()}-${out.length}`;

    out.push({
      id,
      title,
      summary,
      topic,
      language,
      source,
      url: canonUrl,
      ...(imageUrl ? { imageUrl } : {}),
      publishedAt,
    });
    if (out.length >= 150) break;
  }

  return out.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

export function readCachedNewsCatalog(): { articles: NewsArticle[]; cachedAt: number | null } {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return { articles: [], cachedAt: null };
    const parsed = JSON.parse(raw) as { articles?: unknown; cachedAt?: unknown };
    const articles = validateAndDeduplicateArticles(parsed?.articles);
    const cachedAt = typeof parsed?.cachedAt === 'number' ? parsed.cachedAt : null;
    return { articles, cachedAt };
  } catch {
    return { articles: [], cachedAt: null };
  }
}

function writeCachedNewsCatalog(articles: NewsArticle[], cachedAt: number): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ articles, cachedAt }));
  } catch {
    // Ignore storage quota or private-browsing failures.
  }
}

/**
 * Fetches the single generic, unauthenticated public news catalog.
 * NEVER sends user IDs, cookies, auth headers, topics, languages, or contacts.
 */
export async function fetchPublicNewsCatalog(signal?: AbortSignal): Promise<NewsCatalogResult> {
  const cached = readCachedNewsCatalog();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      articles: cached.articles,
      offline: true,
      cachedAt: cached.cachedAt,
      error: cached.articles.length
        ? 'You are offline. Showing saved headlines.'
        : 'You are offline. Connect to load the latest news.',
    };
  }

  try {
    const res = await fetch(`${import.meta.env.BASE_URL}circle-news.json`, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-cache',
      signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error('Unexpected news feed format');
    }
    const raw = await res.json();
    const articles = validateAndDeduplicateArticles(raw);
    const cachedAt = Date.now();
    if (articles.length > 0) {
      writeCachedNewsCatalog(articles, cachedAt);
      return { articles, offline: false, cachedAt, error: null };
    }
    return {
      articles: cached.articles,
      offline: false,
      cachedAt: cached.cachedAt,
      error: cached.articles.length ? null : 'No news articles are available right now.',
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    return {
      articles: cached.articles,
      offline: typeof navigator !== 'undefined' && navigator.onLine === false,
      cachedAt: cached.cachedAt,
      error: cached.articles.length
        ? 'Could not refresh live news. Showing previously saved headlines.'
        : 'Could not reach the news feed. Check your connection and retry.',
    };
  }
}

export function formatRelativeTime(isoDate: string, nowMs = Date.now()): string {
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed) || parsed <= 0) return '';
  const diffSec = Math.floor((nowMs - parsed) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(parsed).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function loadLocalList<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T[]
): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;
    const set = new Set<string>(allowed);
    return parsed.filter((x): x is T => typeof x === 'string' && set.has(x));
  } catch {
    return fallback;
  }
}

export function loadLocalBookmarks(key: string): NewsArticle[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    return validateAndDeduplicateArticles(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveLocalJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

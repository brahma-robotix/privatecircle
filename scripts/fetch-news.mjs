import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const OUTPUT_PATH = resolve(__dirname, '../public/circle-news.json');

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
];

export const NEWS_LANGUAGES = ['en', 'te', 'tr'];

const FEED_TIMEOUT_MS = 8000;
const PER_FEED_LIMIT = 8;
const MAX_TOTAL_ARTICLES = 120;

// Strictly free, official, unauthenticated public RSS feeds and open APIs.
// No API keys, no user identifiers, no cookies, no private data sent upstream.
const FEEDS = [
  { topic: 'Technology', language: 'en', source: 'BBC News', kind: 'xml', url: 'https://feeds.bbci.co.uk/news/technology/rss.xml' },
  { topic: 'AI', language: 'en', source: 'TechCrunch', kind: 'xml', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { topic: 'Robotics', language: 'en', source: 'IEEE Spectrum', kind: 'xml', url: 'https://spectrum.ieee.org/feeds/topic/robotics.rss' },
  { topic: 'Science', language: 'en', source: 'BBC Science', kind: 'xml', url: 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml' },
  { topic: 'Space', language: 'en', source: 'Spaceflight News API', kind: 'snapi', url: 'https://api.spaceflightnewsapi.net/v4/articles/?limit=10' },
  { topic: 'Space', language: 'en', source: 'NASA', kind: 'xml', url: 'https://www.nasa.gov/rss/dyn/breaking_news.rss' },
  { topic: 'Sports', language: 'en', source: 'BBC Sport', kind: 'xml', url: 'https://feeds.bbci.co.uk/sport/rss.xml' },
  { topic: 'Gaming', language: 'en', source: 'Eurogamer', kind: 'xml', url: 'https://www.eurogamer.net/feed' },
  { topic: 'Gaming', language: 'en', source: 'IGN', kind: 'xml', url: 'https://www.ign.com/rss/articles/feed' },
  { topic: 'Movies', language: 'en', source: 'Variety', kind: 'xml', url: 'https://variety.com/v/film/feed/' },
  { topic: 'Travel', language: 'en', source: 'The Guardian Travel', kind: 'xml', url: 'https://www.theguardian.com/travel/rss' },
  { topic: 'India', language: 'en', source: 'BBC India', kind: 'xml', url: 'https://feeds.bbci.co.uk/news/world/asia/india/rss.xml' },
  { topic: 'India', language: 'en', source: 'The Hindu', kind: 'xml', url: 'https://www.thehindu.com/news/national/feeder/default.rss' },
  { topic: 'World', language: 'en', source: 'BBC World', kind: 'xml', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { topic: 'Education', language: 'en', source: 'BBC Education', kind: 'xml', url: 'https://feeds.bbci.co.uk/news/education/rss.xml' },
  { topic: 'India', language: 'te', source: 'BBC తెలుగు', kind: 'xml', url: 'https://feeds.bbci.co.uk/telugu/rss.xml', inferTopic: true },
  { topic: 'World', language: 'tr', source: 'BBC Türkçe', kind: 'xml', url: 'https://feeds.bbci.co.uk/turkce/rss.xml', inferTopic: true },
  { topic: 'World', language: 'tr', source: 'TRT Haber', kind: 'xml', url: 'https://www.trthaber.com/sondakika.rss', inferTopic: true },
];

const TOPIC_KEYWORDS = [
  ['AI', /\b(ai|artificial intelligence|yapay zeka|openai|chatgpt|gemini|llm)\b|ఏఐ|కృత్రిమ మేధస్సు/i],
  ['Robotics', /\b(robot|robotics|drone|autonomous|humanoid|robotik)\b|రోబో/i],
  ['Space', /\b(space|nasa|rocket|orbit|mars|moon|satellite|isro|uzay|roket)\b|అంతరిక్షం|ఇస్రో|రాకెట్/i],
  ['Technology', /\b(tech|technology|software|apple|google|microsoft|cyber|chip|teknoloji|yazılım|siber)\b|టెక్నాలజీ|సాఫ్ట్‌వేర్|ఫోన్/i],
  ['Science', /\b(science|research|climate|biology|physics|bilim|araştırma|iklim)\b|సైన్స్|శాస్త్ర|వాతావరణ/i],
  ['Sports', /\b(sport|cricket|football|soccer|match|fifa|ipl|tennis|olympic|spor|futbol|maç)\b|క్రికెట్|క్రీడ|మ్యాచ్/i],
  ['Gaming', /\b(game|gaming|playstation|xbox|nintendo|steam|oyun|oyuncu)\b|గేమ్|గేమింగ్/i],
  ['Movies', /\b(movie|film|cinema|actor|trailer|netflix|sinema|dizi|oyuncu)\b|సినిమా|చిత్రం|హీరో/i],
  ['Travel', /\b(travel|tourism|airline|airport|flight|hotel|seyahat|turizm|uçuş)\b|ప్రయాణం|విమాన|పర్యాటక/i],
  ['Education', /\b(education|school|university|student|exam|eğitim|okul|üniversite|öğrenci)\b|విద్య|పాఠశాల|విశ్వవిద్యాలయం|పరీక్ష/i],
  ['India', /\b(india|indian|delhi|mumbai|hyderabad|telangana|andhra|hindistan)\b|భారత్|ఇండియా|తెలంగాణ|ఆంధ్ర|హైదరాబాద్|మోదీ/i],
];

function inferTopic(title, summary, fallback) {
  const haystack = `${title} ${summary}`;
  for (const [topic, regex] of TOPIC_KEYWORDS) {
    if (regex.test(haystack)) return topic;
  }
  return fallback;
}

function decodeEntities(input) {
  if (!input) return '';
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#039;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function stripHtml(raw) {
  const decoded = decodeEntities(raw || '');
  return decoded
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*-->\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateSummary(text, maxLen = 210) {
  if (!text) return '';
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(' ');
  return `${(lastSpace > 80 ? slice.slice(0, lastSpace) : slice).trim()}…`;
}

function safeHttpsUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = decodeEntities(raw).trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.hostname.includes(' ')) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function canonicalArticleUrl(raw) {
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

function normalizeTitleKey(title) {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function getTagValue(block, tagName) {
  const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = block.match(regex);
  return match ? match[1] : '';
}

function extractImageUrl(block, rawDescription) {
  const attrPatterns = [
    /<media:thumbnail[^>]*\burl=["']([^"']+)["'][^>]*>/i,
    /<media:content[^>]*\burl=["']([^"']+)["'][^>]*>/i,
    /<enclosure[^>]*\btype=["']image\/[^"']*["'][^>]*\burl=["']([^"']+)["'][^>]*>/i,
    /<enclosure[^>]*\burl=["']([^"']+)["'][^>]*\btype=["']image\/[^"']*["'][^>]*>/i,
  ];
  for (const pattern of attrPatterns) {
    const m = block.match(pattern);
    if (m?.[1]) {
      const safe = safeHttpsUrl(m[1]);
      if (safe && !/1x1|pixel|tracking|feedburner|avatar/i.test(safe)) {
        return safe;
      }
    }
  }
  const imgMatch = decodeEntities(rawDescription || '').match(/<img[^>]*\bsrc=["']([^"']+)["']/i);
  if (imgMatch?.[1]) {
    const safe = safeHttpsUrl(imgMatch[1]);
    if (safe && !/1x1|pixel|tracking|feedburner/i.test(safe)) {
      return safe;
    }
  }
  return null;
}

function parseXmlFeed(xmlText, feed) {
  const blocks = [
    ...(xmlText.match(/<item\b[\s\S]*?<\/item>/gi) || []),
    ...(xmlText.match(/<entry\b[\s\S]*?<\/entry>/gi) || []),
  ];

  const items = [];
  for (const block of blocks) {
    if (items.length >= PER_FEED_LIMIT) break;

    const title = stripHtml(getTagValue(block, 'title'));
    if (!title || title.length < 4) continue;

    let rawLink = getTagValue(block, 'link').trim();
    if (!rawLink) {
      const atomAlt =
        block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i) ||
        block.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["']/i) ||
        block.match(/<link[^>]*href=["']([^"']+)["']/i);
      rawLink = atomAlt?.[1] || '';
    }
    const url = safeHttpsUrl(rawLink);
    if (!url) continue;

    const rawDesc =
      getTagValue(block, 'description') ||
      getTagValue(block, 'summary') ||
      getTagValue(block, 'content:encoded') ||
      getTagValue(block, 'content');
    const summary = truncateSummary(stripHtml(rawDesc));

    const rawDate =
      getTagValue(block, 'pubDate') ||
      getTagValue(block, 'published') ||
      getTagValue(block, 'updated') ||
      getTagValue(block, 'dc:date');
    const parsedDate = rawDate ? Date.parse(stripHtml(rawDate)) : NaN;
    const publishedAt = Number.isFinite(parsedDate)
      ? new Date(parsedDate).toISOString()
      : new Date().toISOString();

    const imageUrl = extractImageUrl(block, `${rawDesc} ${getTagValue(block, 'content:encoded')}`);
    const topic = feed.inferTopic ? inferTopic(title, summary, feed.topic) : feed.topic;

    items.push({
      id: `${feed.language}-${topic.toLowerCase()}-${Buffer.from(canonicalArticleUrl(url)).toString('base64url').slice(0, 18)}`,
      title,
      summary,
      topic,
      language: feed.language,
      source: feed.source,
      url: canonicalArticleUrl(url),
      ...(imageUrl ? { imageUrl } : {}),
      publishedAt,
    });
  }
  return items;
}

function parseSnapiFeed(json, feed) {
  const results = Array.isArray(json?.results) ? json.results : [];
  const items = [];
  for (const row of results) {
    if (items.length >= PER_FEED_LIMIT) break;
    const title = typeof row?.title === 'string' ? row.title.trim() : '';
    const url = safeHttpsUrl(row?.url);
    if (!title || !url) continue;
    const summary = truncateSummary(stripHtml(row?.summary || ''));
    const imageUrl = safeHttpsUrl(row?.image_url);
    const parsedDate = row?.published_at ? Date.parse(row.published_at) : NaN;
    const publishedAt = Number.isFinite(parsedDate)
      ? new Date(parsedDate).toISOString()
      : new Date().toISOString();
    const source = typeof row?.news_site === 'string' && row.news_site.trim()
      ? row.news_site.trim()
      : feed.source;

    items.push({
      id: `en-space-${Buffer.from(canonicalArticleUrl(url)).toString('base64url').slice(0, 18)}`,
      title,
      summary,
      topic: feed.topic,
      language: feed.language,
      source,
      url: canonicalArticleUrl(url),
      ...(imageUrl ? { imageUrl } : {}),
      publishedAt,
    });
  }
  return items;
}

export function deduplicateArticles(articles) {
  const seenUrls = new Set();
  const seenTitles = new Set();
  const out = [];
  for (const article of articles) {
    const canonUrl = canonicalArticleUrl(article.url);
    const titleKey = normalizeTitleKey(article.title);
    if (seenUrls.has(canonUrl) || (titleKey && seenTitles.has(titleKey))) continue;
    seenUrls.add(canonUrl);
    if (titleKey) seenTitles.add(titleKey);
    out.push({ ...article, url: canonUrl });
  }
  return out;
}

async function fetchSingleFeed(feed) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  try {
    const res = await fetch(feed.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'PrivateCircleNewsReader/1.0 (+rss)',
        Accept: feed.kind === 'snapi'
          ? 'application/json'
          : 'application/rss+xml, application/atom+xml, application/xml, text/xml',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (feed.kind === 'snapi') {
      return { ok: true, source: feed.source, items: parseSnapiFeed(await res.json(), feed) };
    }
    const xml = await res.text();
    return { ok: true, source: feed.source, items: parseXmlFeed(xml, feed) };
  } catch (err) {
    return { ok: false, source: feed.source, url: feed.url, error: err?.message || String(err), items: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNewsCatalog() {
  const results = await Promise.all(FEEDS.map((feed) => fetchSingleFeed(feed)));
  const combined = results.flatMap((r) => r.items);
  const deduped = deduplicateArticles(combined)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  // Keep balanced coverage across all topics and languages inside MAX_TOTAL_ARTICLES.
  const picked = [];
  const usedUrls = new Set();
  const buckets = new Map();
  for (const item of deduped) {
    const key = `${item.language}:${item.topic}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  // Round 1: guarantee top 4 newest articles from every language:topic bucket.
  for (const list of buckets.values()) {
    for (const item of list.slice(0, 4)) {
      if (!usedUrls.has(item.url) && picked.length < MAX_TOTAL_ARTICLES) {
        usedUrls.add(item.url);
        picked.push(item);
      }
    }
  }
  // Round 2: fill remaining capacity newest-first.
  for (const item of deduped) {
    if (picked.length >= MAX_TOTAL_ARTICLES) break;
    if (!usedUrls.has(item.url)) {
      usedUrls.add(item.url);
      picked.push(item);
    }
  }
  picked.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  const failedFeeds = results.filter((r) => !r.ok).map((r) => `${r.source}: ${r.error}`);
  return {
    articles: picked,
    meta: {
      generatedAt: new Date().toISOString(),
      feedCount: FEEDS.length,
      succeededCount: results.filter((r) => r.ok).length,
      failedFeeds,
    },
  };
}

const isCliRun = process.argv[1] && resolve(process.argv[1]) === __filename;
if (isCliRun) {
  fetchNewsCatalog()
    .then(async ({ articles, meta }) => {
      await mkdir(dirname(OUTPUT_PATH), { recursive: true });
      await writeFile(OUTPUT_PATH, JSON.stringify(articles, null, 2) + '\n', 'utf8');
      const byLang = articles.reduce((acc, a) => {
        acc[a.language] = (acc[a.language] || 0) + 1;
        return acc;
      }, {});
      const byTopic = articles.reduce((acc, a) => {
        acc[a.topic] = (acc[a.topic] || 0) + 1;
        return acc;
      }, {});
      console.log(
        `Saved ${articles.length} articles (${meta.succeededCount}/${meta.feedCount} feeds ok) -> public/circle-news.json`
      );
      console.log('By language:', JSON.stringify(byLang));
      console.log('By topic:', JSON.stringify(byTopic));
      if (meta.failedFeeds.length > 0) {
        console.warn('Partial feed warnings:', meta.failedFeeds.join(' | '));
      }
      if (articles.length === 0) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Failed to fetch news catalog:', err);
      process.exit(1);
    });
}

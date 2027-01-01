import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NewsStrip } from './components/views/NewsStrip';
import {
  NEWS_AUTO_REFRESH_MS,
  NEWS_LANGUAGES,
  NEWS_TOPICS,
  fetchPublicNewsCatalog,
  validateAndDeduplicateArticles,
} from './services/newsService';
import { INITIAL_MEMORIES } from './data/mockData';

const SAMPLE_FEED = [
  {
    id: 'en-ai-1',
    title: 'Open source AI model milestone',
    summary: 'Researchers publish reproducible benchmarks.',
    topic: 'AI',
    language: 'en',
    source: 'TechCrunch',
    url: 'https://techcrunch.com/2027/ai-milestone?utm_source=rss',
    imageUrl: 'https://images.example.test/ai.jpg',
    publishedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
  },
  {
    id: 'en-ai-dup',
    title: 'Open source AI model milestone',
    summary: 'Duplicate story with tracking params.',
    topic: 'AI',
    language: 'en',
    source: 'TechCrunch',
    url: 'https://techcrunch.com/2027/ai-milestone?utm_campaign=feed',
    publishedAt: new Date(Date.now() - 29 * 60 * 1000).toISOString(),
  },
  {
    id: 'te-india-1',
    title: 'హైదరాబాద్‌లో కొత్త అంతరిక్ష పరిశోధన కేంద్రం',
    summary: 'శాస్త్రవేత్తలు కొత్త ప్రాజెక్టును ప్రారంభించారు.',
    topic: 'India',
    language: 'te',
    source: 'BBC తెలుగు',
    url: 'https://www.bbc.com/telugu/articles/sample-1',
    imageUrl: 'https://images.example.test/te.jpg',
    publishedAt: new Date(Date.now() - 90 * 60 * 1000).toISOString(),
  },
  {
    id: 'tr-world-1',
    title: 'Yeni uzay görevi başarıyla başladı',
    summary: 'Uluslararası ekip yörüngeye ulaştı.',
    topic: 'World',
    language: 'tr',
    source: 'BBC Türkçe',
    url: 'https://www.bbc.com/turkce/articles/sample-1',
    imageUrl: 'https://images.example.test/tr.jpg',
    publishedAt: new Date(Date.now() - 120 * 60 * 1000).toISOString(),
  },
  {
    id: 'unsafe-1',
    title: 'Bad link',
    summary: 'Should be dropped.',
    topic: 'Technology',
    language: 'en',
    source: 'Evil',
    url: 'javascript:alert(1)',
    publishedAt: new Date().toISOString(),
  },
  {
    id: 'unsafe-2',
    title: 'Insecure http link',
    summary: 'Should be dropped.',
    topic: 'Technology',
    language: 'en',
    source: 'HttpOnly',
    url: 'http://example.test/insecure',
    publishedAt: new Date().toISOString(),
  },
];

describe('Step 3: Personalized Live News (Privacy-Safe, Multilingual, Offline & Bookmarks)', () => {
  const originalOnLine = navigator.onLine;

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine });
    vi.useRealTimers();
  });

  it('supports all 12 requested topics, all 3 languages, and removes broken Mixkit demo video', () => {
    expect([...NEWS_TOPICS]).toEqual([
      'Technology', 'AI', 'Robotics', 'Science', 'Space', 'Sports',
      'Gaming', 'Movies', 'Travel', 'India', 'World', 'Education',
    ]);
    expect(NEWS_LANGUAGES.map((l) => l.code)).toEqual(['en', 'te', 'tr']);
    expect(NEWS_AUTO_REFRESH_MS).toBe(15 * 60 * 1000);
    expect(JSON.stringify(INITIAL_MEMORIES)).not.toContain('mixkit.co');
  });

  it('validates HTTPS-only URLs, strips tracking params, and deduplicates stories', () => {
    const clean = validateAndDeduplicateArticles(SAMPLE_FEED);
    expect(clean).toHaveLength(3);
    expect(clean[0].url).toBe('https://techcrunch.com/2027/ai-milestone');
    expect(clean.map((a) => a.language).sort()).toEqual(['en', 'te', 'tr']);
  });

  it('never sends user identity, topics, languages, or cookies to news endpoint', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_FEED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const res = await fetchPublicNewsCatalog();
    expect(res.error).toBeNull();
    expect(res.articles).toHaveLength(3);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0];
    expect(String(calledUrl)).toMatch(/circle-news\.json$/);
    expect(String(calledUrl)).not.toContain('?');
    expect(calledInit?.credentials).toBe('omit');
    expect(calledInit?.referrerPolicy).toBe('no-referrer');
  });

  it('renders loading skeletons, then multilingual cards, language/topic filters, bookmarks, and cooldown', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    render(<NewsStrip userId="user-news-1" />);
    expect(screen.getByLabelText('Loading news')).toBeDefined();

    await act(async () => {
      resolveFetch(
        new Response(JSON.stringify(SAMPLE_FEED), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    });

    await waitFor(() => expect(screen.getByText('Open source AI model milestone')).toBeDefined());
    expect(screen.getByText('హైదరాబాద్‌లో కొత్త అంతరిక్ష పరిశోధన కేంద్రం')).toBeDefined();
    expect(screen.getByText('Yeni uzay görevi başarıyla başladı')).toBeDefined();
    expect(screen.queryByText(/Open Google News/i)).toBeNull();

    // Bookmark an article and verify it appears under Saved tab
    fireEvent.click(screen.getByRole('button', { name: /Bookmark Open source AI model milestone/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Saved \(1\)/i }));
    expect(screen.getByText('Open source AI model milestone')).toBeDefined();
    expect(screen.queryByText('Yeni uzay görevi başarıyla başladı')).toBeNull();

    // Back to feed, toggle Telugu off via Interests
    fireEvent.click(screen.getByRole('tab', { name: /Feed/i }));
    fireEvent.click(screen.getByRole('button', { name: /Interests/i }));
    fireEvent.click(screen.getByRole('button', { name: 'తెలుగు' }));
    expect(screen.queryByText('హైదరాబాద్‌లో కొత్త అంతరిక్ష పరిశోధన కేంద్రం')).toBeNull();
    expect(screen.getByText('Yeni uzay görevi başarıyla başladı')).toBeDefined();

    // Manual refresh triggers cooldown (disabled to protect rate limits)
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(SAMPLE_FEED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const refreshBtn = screen.getByRole('button', { name: /Refresh news/i });
    fireEvent.click(refreshBtn);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect((screen.getByRole('button', { name: /Refresh available in/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('gracefully serves cached headlines when offline or when network fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(SAMPLE_FEED), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const okRes = await fetchPublicNewsCatalog();
    expect(okRes.articles).toHaveLength(3);

    // Go offline -> cached headlines remain available with offline status
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    render(<NewsStrip userId="user-offline" />);
    expect(screen.getByText(/Offline mode/i)).toBeDefined();
    expect(screen.getByText('Open source AI model milestone')).toBeDefined();
  });
});

import { useEffect, useState } from 'react';
import { CircleIcon } from '../common/CircleIcon';

const topics = ['Robotics', 'Travel', 'Technology', 'Science', 'Sports', 'Space', 'India', 'Music'];
const initial = topics.slice(0, 3);
type Headline = { title: string; topic: string; url: string; source: string };

export function headlines(data: unknown): Headline[] {
  if (!Array.isArray(data)) return [];
  return data.filter((item): item is Headline => {
    if (!item || !topics.includes(item.topic) || typeof item.title !== 'string' || !item.title.trim()
      || typeof item.source !== 'string' || typeof item.url !== 'string') return false;
    try { return new URL(item.url).protocol === 'https:'; } catch { return false; }
  }).slice(0, 100);
}

export function NewsStrip({userId, demo}: {userId: string; demo: boolean}) {
  const key = 'pc.topics.' + userId;
  const [choices, choose] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) || 'null');
      if (Array.isArray(saved)) return topics.filter(t => saved.includes(t));
    } catch { /* In-memory preferences are enough in private browsing. */ }
    return initial;
  });
  const [editing, edit] = useState(false);
  const [stories, populate] = useState<Headline[]>([]);
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    if (demo || !choices.length) return;
    // Fetch the same public feed for everyone. Never send topic selections or account IDs.
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const res = await fetch(import.meta.env.BASE_URL + 'circle-news.json', {
          credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal, cache: 'no-cache',
        });
        if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return;
        const rows = headlines(await res.json());
        if (!controller.signal.aborted) populate(rows);
      } catch { /* Topic links below remain available. */ }
    }
    void refresh();
    const timer = window.setInterval(refresh, 15 * 60 * 1000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [demo, choices.length > 0]);
  function select(topic: string) {
    const next = choices.includes(topic) ? choices.filter(t => t !== topic) : [...choices, topic];
    choose(next);
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch { setTemporary(true); }
  }
  const filtered = stories.filter(h => choices.includes(h.topic));
  const cards = filtered.length ? filtered : choices.map(topic => ({
    topic, title: topic + ' headlines', source: 'Open Google News',
    url: 'https://news.google.com/search?q=' + encodeURIComponent(topic),
  }));
  return (
    <section className="pc-news" aria-label="News for you">
      <div className="pc-section">
        <h3>News for you</h3>
        <button aria-expanded={editing} onClick={() => edit(!editing)}>
          {editing ? 'Done' : 'Interests'} <CircleIcon name="interests" size={17}/>
        </button>
      </div>
      {editing && <div className="pc-topics">
        {topics.map(t => <button key={t} aria-pressed={choices.includes(t)} onClick={() => select(t)}>{t}</button>)}
        {temporary && <p role="status">Your preferences will reset when you leave this screen.</p>}
      </div>}
      {!choices.length && <p>Choose interests to see news here.</p>}
      <div className="pc-rail">
        {cards.map((card,i) => (
          <a href={card.url} target="_blank" rel="noopener noreferrer" key={card.url + i}>
            <span className={'pc-tile tile-' + topics.indexOf(card.topic)} aria-hidden="true">
              <CircleIcon name={card.topic === 'Travel' ? 'location' : card.topic === 'Robotics' ? 'settings' : 'external'} size={33}/>
            </span>
            <span><small>{card.topic}</small><strong>{card.title}</strong>
              <span>{card.source} <CircleIcon name="external" size={13}/></span></span>
          </a>
        ))}
      </div>
    </section>
  );
}

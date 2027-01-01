import { useEffect, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { DistanceService, resolvePartnerContext } from '../../services/distanceService';
import { Avatar } from '../common/Avatar';
import { CircleIcon } from '../common/CircleIcon';
import { NewChatModal } from '../chat/NewChatModal';
import { NewsStrip } from './NewsStrip';

export function HomeView() {
  const { currentUser: me, users, conversationPeers, conversations, setCurrentView,
    setActiveConversationId, setIsMobileSidebarOpen, startAdminConversation,
    startDirectConversation, startCall, memories, milestones, loveNotes, authMode } = useApp();
  const [composing, compose] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!me) return null;

  const active = me.status === 'active';
  const admin = active && me.role === 'admin';
  const { partner, directConversationId } = resolvePartnerContext(me, users, conversations);
  const recent = active ? conversations.filter(c => c.participantIds.includes(me.id)).slice(0, 3) : [];
  const memory = memories[0];
  const partnerCity = partner?.locationSettings?.enabled && partner.locationSettings.audience !== 'off'
    ? partner.locationSettings.coordinates?.city : undefined;
  const clock = partnerCity ? DistanceService.getCityTime(partnerCity) : null;
  const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  function openChat(id: string | null) {
    if (id) setActiveConversationId(id);
    setIsMobileSidebarOpen(!id);
    setCurrentView('chat');
  }
  async function openDirect(peer?: string) {
    if (pending || !active) return;
    setPending(true);
    setError('');
    try {
      const res = await (peer ? startDirectConversation?.(peer) : startAdminConversation?.());
      if (!res?.conversationId || res.error) setError(res?.error || 'Unable to open this conversation.');
    } catch {
      setError('Check your connection and try again.');
    } finally {
      setPending(false);
    }
  }
  return (
    <main className="pc-home" aria-label="Home">
      <div className="pc-sky">
        <div className="pc-width">
          <p>{date}</p>
          <h2>Hey, {me.name.trim().split(/\s+/)[0] || 'there'}</h2>
          <div className="pc-actions">
            <button disabled={!active || pending} onClick={() => compose(true)}>
              <CircleIcon name="compose" size={18}/> New chat
            </button>
            {admin ? (
              <button onClick={() => setCurrentView('admin')}><CircleIcon name="admin" size={18}/> Manage circle</button>
            ) : (
              <button disabled={!active || pending} onClick={() => openDirect()}>
                <CircleIcon name="admin" size={18}/> {pending ? 'Opening…' : 'Message admin'}
              </button>
            )}
          </div>
          {error && <p className="pc-warning" role="alert">{error}</p>}
        </div>
      </div>
      <div className="pc-width pc-grid">
        <section className="pc-recent">
          <div className="pc-section">
            <h3>Recent chats</h3>
            <button onClick={() => openChat(null)}>See all <CircleIcon name="arrow" size={15}/></button>
          </div>
          {recent.map(c => {
            const peerId = c.type === 'direct' ? c.participantIds.find(id => id !== me.id) : undefined;
            const peer = users.find(u => u.id === peerId) || conversationPeers?.find(u => u.id === peerId);
            const label = peer?.name || c.name || 'Conversation';
            return (
              <button key={c.id} className="pc-chat-row" onClick={() => openChat(c.id)}>
                {c.type === 'direct' && peer?.role !== 'admin'
                  ? <Avatar className="pc-avatar" name={label} avatarBg={peer?.avatarBg} avatarUrl={peer?.avatarUrl}/>
                  : <span className="pc-avatar"><CircleIcon name={peer ? 'admin' : 'groups'} size={23}/></span>}
                <span className="pc-person"><strong>{label}</strong><span>{c.lastMessage || 'Start the conversation'}</span></span>
                <small>{c.lastMessageTimestamp}</small>
              </button>
            );
          })}
          {!recent.length && <div className="pc-card">
            <p>{active ? 'Your conversations will appear here.' : 'Messaging is unavailable for this account.'}</p>
            {active && <button className="pc-link" onClick={() => setCurrentView('groups')}>Find trusted friends</button>}
          </div>}
        </section>
        <NewsStrip key={me.id} userId={me.id} demo={authMode === 'mock'}/>
        {active && partner && (
          <section className="pc-card pc-couple">
            <div className="pc-section">
              <h3>Connected with {partner.name}</h3>
              <button onClick={() => setCurrentView('relationship')}>Couple <CircleIcon name="arrow" size={15}/></button>
            </div>
            <div className="pc-clocks">
              {me.relationshipStartDate && <div>Days together<strong>{DistanceService.calculateDaysTogether(me.relationshipStartDate).days}</strong></div>}
              <div>Local time<strong>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong></div>
              {partnerCity && clock && <div>{partnerCity.split(',')[0]}<strong>{clock.time} {clock.period}</strong></div>}
            </div>
            {loveNotes[0] && <p className="pc-excerpt">{loveNotes[0].content}</p>}
            {milestones[0] && <p>{milestones[0].title} · {milestones[0].date}</p>}
            <div className="pc-actions">
              <button disabled={pending} onClick={() => directConversationId ? openChat(directConversationId) : openDirect(partner.id)}>Chat</button>
              {directConversationId && <button onClick={() => startCall(directConversationId, partner.id, partner.name, 'video')}>Video call</button>}
              <button onClick={() => setCurrentView('relationship')}>Love Touch</button>
            </div>
          </section>
        )}
        <section className="pc-card">
          <div className="pc-section">
            <h3>Memories</h3><button onClick={() => setCurrentView('memories')}>Open gallery <CircleIcon name="arrow" size={15}/></button>
          </div>
          {active && memory ? <button className="pc-memory" onClick={() => setCurrentView('memories')}>
            {memory.type === 'image' && <img src={memory.url} alt="" />}
            <span>{memory.title || memory.caption || 'View memory'}</span>
          </button> : <p>Photos and videos you choose to save will appear here.</p>}
        </section>
      </div>
      {composing && <NewChatModal onClose={() => compose(false)} />}
    </main>
  );
}

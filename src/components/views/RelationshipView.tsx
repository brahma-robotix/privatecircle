import { getSupabaseClient } from '../../services/supabaseClient';
import { LOVE_TOUCH } from '../../services/loveTouch';
import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { DistanceService, resolvePartnerContext } from '../../services/distanceService';
import { RelationshipMilestone } from '../../types';

export const RelationshipView: React.FC = () => {
  const {
    currentUser,
    users,
    conversations,
    setActiveConversationId, setCurrentView, setIsMobileSidebarOpen,
    startDirectConversation, sendMessage,
    authMode,
    milestones,
    addMilestone,
    loveNotes,
    addLoveNote,
    toggleFavoriteNote,
  } = useApp();

  const [newNoteContent, setNewNoteContent] = useState('');
  const [showMilestoneForm, setShowMilestoneForm] = useState(false);
  const [milestoneTitle, setMilestoneTitle] = useState('');
  const [milestoneDate, setMilestoneDate] = useState('');
  const [milestoneCategory, setMilestoneCategory] =
    useState<RelationshipMilestone['category']>('special');
  const [milestoneDesc, setMilestoneDesc] = useState('');
  const [touchError, setTouchError] = useState('');
  const [opening, setOpening] = useState(false);

  if (!currentUser) return null;

  const { partner, directConversationId } = resolvePartnerContext(currentUser, users, conversations);
  if (!partner) {
    return <main className="view-container relationship-view">
      <h2>Couple</h2>
      <p>Connect with a partner to use Love Touch and shared milestones.</p>
      <button className="pc-link" onClick={() => setCurrentView('groups')}>View trusted contacts</button>
    </main>;
  }
  const partnerLabel = partner.name;

  const effectiveStartDate =
    currentUser.relationshipStartDate || (authMode === 'mock' ? '2024-02-14' : undefined);
  const daysInfo = DistanceService.calculateDaysTogether(effectiveStartDate);
  const formattedStartDate = DistanceService.formatStartDate(effectiveStartDate);

  const myCity =
    currentUser.locationSettings?.coordinates?.city?.replace(' (Demo)', '') || 'Local Time';
  const partnerCity =
    partner?.locationSettings?.coordinates?.city?.replace(' (Demo)', '') || 'Partner Time';

  const myTime = DistanceService.getCityTime(myCity);
  const partnerTime = DistanceService.getCityTime(partnerCity);
  const timeDiffLabel = DistanceService.getTimezoneOffsetDiffLabel(myCity, partnerCity);

  const myFirstName = currentUser.name.split(' ')[0].toUpperCase();
  const partnerFirstName = partner ? partner.name.split(' ')[0].toUpperCase() : 'PARTNER';

  const handleCreateNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNoteContent.trim()) return;
    addLoveNote(newNoteContent);
    setNewNoteContent('');
  };

  const handleCreateMilestone = (e: React.FormEvent) => {
    e.preventDefault();
    if (!milestoneTitle.trim()) return;

    let icon = '✨';
    if (milestoneCategory === 'trips') icon = '✈️';
    if (milestoneCategory === 'firsts') icon = '💖';
    if (milestoneCategory === 'anniversary') icon = '🥂';

    addMilestone(milestoneTitle, milestoneDate, milestoneCategory, milestoneDesc, icon);
    setMilestoneTitle('');
    setMilestoneDate('');
    setMilestoneDesc('');
    setShowMilestoneForm(false);
  };

  const handleSendHeartbeat = async () => {
    if (opening) return;
    setTouchError('');
    if (!directConversationId) {
      // Start a direct chat first. Never send into a guessed or group conversation.
      setOpening(true);
      try {
        const res = await startDirectConversation?.(partner.id);
        if (!res?.conversationId || res.error) setTouchError(res?.error || 'Could not open partner chat.');
      } catch {
        setTouchError('Could not open partner chat.');
      } finally {
        setOpening(false);
      }
      return;
    }
    if (authMode === 'supabase') {
      setOpening(true);
      try {
        const check = await getSupabaseClient()?.rpc('is_couple_partner', { p_other_user_id: partner.id });
        if (check?.data !== true || check.error) {
          setTouchError('Partner connection could not be confirmed. Nothing sent.');
          return;
        }
      } catch {
        setTouchError('Partner connection could not be confirmed. Nothing sent.');
        return;
      } finally {
        setOpening(false);
      }
    }
    setActiveConversationId(directConversationId);
    setIsMobileSidebarOpen(false);
    setCurrentView('chat');
    sendMessage(directConversationId, LOVE_TOUCH);
  };

  return (
    <div className="view-container relationship-view">
      <div className="view-header-block">
        <div className="view-title-group">
          <h2>Relationship & Couple Hub</h2>
          <p className="view-description">
            Your private space dedicated to celebrating every milestone, anniversary, and shared memory with {partnerLabel}.
          </p>
        </div>
      </div>

      {/* Hero Days Together & Dual Timezones */}
      <div className="relationship-hero-grid">
        {/* Days Together Counter Card */}
        <div className="rel-card days-counter-card">
          <div className="days-counter-header">
            <span className="heart-halo">❤️</span>
            <h3>Our Journey Together</h3>
          </div>
          <div className="days-number-display">
            <span className="big-number">{daysInfo.days}</span>
            <span className="big-label">Days</span>
          </div>
          <p className="days-breakdown">
            {daysInfo.hours} hours across {daysInfo.days} days of long-distance love.
          </p>
          <div className="anniversary-tag">
            <span>{effectiveStartDate ? `Started: ${formattedStartDate}` : formattedStartDate}</span>
          </div>
        </div>

        {/* Dual Timezone Clocks */}
        <div className="rel-card dual-clock-card">
          <div className="clock-card-header">
            <span>🕰️</span>
            <h3>Time Difference</h3>
          </div>

          <div className="clocks-split-row">
            <div className="city-clock-box">
              <span className="city-clock-label">
                {myCity.split(',')[0].toUpperCase()} ({myFirstName})
              </span>
              <div className="city-clock-time">
                <span className="clock-digits">{myTime.time}</span>
                <span className="clock-period">{myTime.period}</span>
              </div>
              <span className="city-clock-status">
                {myTime.isDaytime ? '☀️ Daytime' : '🌙 Night'}
              </span>
            </div>

            <div className="clock-vs-divider">
              <span>⇄</span>
              <span className="clock-diff-pill">{timeDiffLabel}</span>
            </div>

            <div className="city-clock-box">
              <span className="city-clock-label">
                {partnerCity.split(',')[0].toUpperCase()} ({partnerFirstName})
              </span>
              <div className="city-clock-time">
                <span className="clock-digits">{partnerTime.time}</span>
                <span className="clock-period">{partnerTime.period}</span>
              </div>
              <span className="city-clock-status">
                {partnerTime.isDaytime ? '☀️ Daytime' : '🌙 Night'}
              </span>
            </div>
          </div>
        </div>

        <div className="rel-card heartbeat-card">
          <h3>Love Touch</h3>
          <p className="heartbeat-sub">
            {directConversationId
              ? `Send a heart in your chat with ${partnerLabel}. Only their heart reaction confirms it.`
              : 'Open your partner chat first. You can then send a Love Touch from here.'}
          </p>
          <div className="heartbeat-action-center">
            <button className="heartbeat-btn" onClick={handleSendHeartbeat} disabled={opening}>
              <span className="heartbeat-symbol" aria-hidden="true">💓</span>
              <span className="heartbeat-btn-text">
                {opening ? 'Checking…' : directConversationId ? 'Send Love Touch' : 'Open partner chat'}
              </span>
            </button>
          </div>
          {touchError && <p role="alert">{touchError}</p>}
        </div>
      </div>

      {/* Milestones & Love Notes Section */}
      <div className="rel-dual-section-grid">
        {/* Milestone Scrapbook */}
        <div className="rel-panel milestones-panel">
          <div className="panel-header-row">
            <div className="panel-title-group">
              <span>✨</span>
              <h3>Milestone Scrapbook ({milestones.length})</h3>
            </div>
            <button
              className="btn-secondary btn-sm"
              onClick={() => setShowMilestoneForm(!showMilestoneForm)}
            >
              {showMilestoneForm ? 'Cancel' : '+ New Milestone'}
            </button>
          </div>

          {showMilestoneForm && (
            <form onSubmit={handleCreateMilestone} className="milestone-add-form">
              <input
                type="text"
                placeholder="Milestone title (e.g. First trip together)"
                value={milestoneTitle}
                onChange={(e) => setMilestoneTitle(e.target.value)}
                className="rel-input"
                required
              />
              <div className="form-row-2">
                <input
                  type="text"
                  placeholder="Date (e.g. July 20, 2026)"
                  value={milestoneDate}
                  onChange={(e) => setMilestoneDate(e.target.value)}
                  className="rel-input"
                />
                <select
                  value={milestoneCategory}
                  onChange={(e) =>
                    setMilestoneCategory(e.target.value as RelationshipMilestone['category'])
                  }
                  className="rel-input"
                >
                  <option value="special">Special Moment</option>
                  <option value="trips">Trip / Travel</option>
                  <option value="firsts">First Time</option>
                  <option value="anniversary">Anniversary</option>
                </select>
              </div>
              <textarea
                placeholder="A few words about this memory..."
                value={milestoneDesc}
                onChange={(e) => setMilestoneDesc(e.target.value)}
                className="rel-textarea"
                rows={2}
              />
              <button type="submit" className="btn-primary btn-sm">
                Add Milestone
              </button>
            </form>
          )}

          <div className="milestones-timeline">
            {milestones.map((item) => (
              <div key={item.id} className="timeline-item">
                <div className="timeline-icon-box">{item.icon}</div>
                <div className="timeline-content">
                  <div className="timeline-header">
                    <span className="timeline-title">{item.title}</span>
                    <span className="timeline-date">{item.date}</span>
                  </div>
                  <p className="timeline-desc">{item.description}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Private Love Notes */}
        <div className="rel-panel notes-panel">
          <div className="panel-header-row">
            <div className="panel-title-group">
              <span>💌</span>
              <h3>Private Love Notes ({loveNotes.length})</h3>
            </div>
          </div>

          {/* Write Note Form */}
          <form onSubmit={handleCreateNote} className="love-note-compose-form">
            <textarea
              placeholder={`Write a sweet private note for ${partnerLabel}...`}
              value={newNoteContent}
              onChange={(e) => setNewNoteContent(e.target.value)}
              className="rel-textarea"
              rows={2}
            />
            <div className="note-compose-footer">
              <span className="note-privacy-hint">🔒 Only visible to you and {partnerLabel}</span>
              <button
                type="submit"
                className="btn-primary btn-sm"
                disabled={!newNoteContent.trim()}
              >
                Post Note
              </button>
            </div>
          </form>

          {/* Notes List */}
          <div className="love-notes-list">
            {loveNotes.map((note) => (
              <div key={note.id} className="love-note-bubble">
                <div className="love-note-top">
                  <span className="note-sender">
                    {note.authorName} {note.pinned && '📌'}
                  </span>
                  <div className="note-actions">
                    <button
                      className="note-fav-btn"
                      onClick={() => toggleFavoriteNote(note.id)}
                      title="Bookmark note"
                    >
                      {note.isFavorite ? '⭐' : '☆'}
                    </button>
                    <span className="note-timestamp">{note.createdAt}</span>
                  </div>
                </div>
                <p className="note-body">{note.content}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

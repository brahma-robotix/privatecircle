import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { DistanceService, resolvePartnerContext } from '../../services/distanceService';
import { Avatar } from '../common/Avatar';

export const HomeView: React.FC = () => {
  const {
    currentUser,
    users,
    conversations,
    authMode,
    setCurrentView,
    setActiveConversationId,
    startCall,
    milestones,
    memories,
    loveNotes,
  } = useApp();

  const [touchSent, setTouchSent] = useState(false);

  if (!currentUser) return null;

  const { partner, directConversationId, circleConversation } = resolvePartnerContext(
    currentUser,
    users,
    conversations
  );

  const myCityRaw = currentUser.locationSettings?.coordinates?.city;
  const partnerCityRaw = partner?.locationSettings?.coordinates?.city;

  const myCity = myCityRaw ? myCityRaw.replace(' (Demo)', '') : 'Your Local Time';
  const partnerCity = partnerCityRaw ? partnerCityRaw.replace(' (Demo)', '') : 'Location hidden';
  const myCityShort = myCity.split(',')[0];
  const partnerCityShort = partnerCity.split(',')[0];

  const myTime = DistanceService.getCityTime(myCity);
  const partnerTime = DistanceService.getCityTime(partnerCityRaw || '');

  const bothEnabled =
    Boolean(currentUser.locationSettings?.enabled) && Boolean(partner?.locationSettings?.enabled);
  const distanceInfo =
    bothEnabled &&
    currentUser.locationSettings?.coordinates &&
    partner?.locationSettings?.coordinates
      ? DistanceService.calculateDistance(
          currentUser.locationSettings.coordinates,
          partner.locationSettings.coordinates
        )
      : null;

  const effectiveStartDate =
    currentUser.relationshipStartDate || (authMode === 'mock' ? '2024-02-14' : undefined);
  const daysInfo = DistanceService.calculateDaysTogether(effectiveStartDate);
  const formattedStartDate = DistanceService.formatStartDate(effectiveStartDate);

  const handleSendTouch = () => {
    setTouchSent(true);
    setTimeout(() => setTouchSent(false), 2500);
  };

  const handleOpenPartnerChat = () => {
    const targetConvId = directConversationId || circleConversation?.id || null;
    if (targetConvId) {
      setActiveConversationId(targetConvId);
      setCurrentView('chat');
    } else {
      setCurrentView('groups');
    }
  };

  const handleOpenCircleChat = () => {
    if (circleConversation) {
      setActiveConversationId(circleConversation.id);
      setCurrentView('chat');
    } else {
      setCurrentView('groups');
    }
  };

  const latestMemory = memories[0];

  return (
    <div className="view-container home-view">
      {/* Welcome Banner */}
      <section className="home-hero-card">
        <div className="hero-couple-badge">
          <span className="heart-icon">❤️</span>
          <span>Private Long-Distance Sanctuary</span>
        </div>

        <div className="hero-main-row">
          <div className="hero-partner-info">
            <div className="hero-avatar-pair">
              <Avatar
                name={currentUser.name}
                avatarBg={currentUser.avatarBg}
                avatarUrl={currentUser.avatarUrl}
                className="hero-avatar my-avatar"
              />
              {partner && (
                <>
                  <div className="hero-avatar-connector">
                    <span>⇄</span>
                  </div>
                  <Avatar
                    name={partner.name}
                    avatarBg={partner.avatarBg || '#ec4899'}
                    avatarUrl={partner.avatarUrl}
                    className="hero-avatar partner-avatar"
                  />
                </>
              )}
            </div>

            <div className="hero-text-block">
              <h2 className="hero-title">
                {partner ? `Connected with ${partner.name}` : `Welcome, ${currentUser.name}`}
              </h2>
              <p className="hero-subtitle">
                {bothEnabled && distanceInfo
                  ? `${distanceInfo.formattedKm} km apart (${myCityShort} ⇄ ${partnerCityShort})`
                  : partner
                    ? 'Private circle connection active'
                    : 'Invite your partner or friends to start connecting'}
              </p>
            </div>
          </div>

          <div className="hero-quick-actions">
            <button
              className="btn-hero btn-chat"
              onClick={handleOpenPartnerChat}
              title="Open Chat"
            >
              💬 Open Chat
            </button>
            {partner && (
              <button
                className="btn-hero btn-call"
                onClick={() =>
                  startCall(
                    directConversationId || circleConversation?.id || 'direct-call',
                    partner.id,
                    partner.name,
                    'video'
                  )
                }
                title="Start Video Call"
              >
                📹 Video Call
              </button>
            )}
          </div>
        </div>

        {/* Live Status Bar */}
        <div className="hero-stats-grid">
          <div className="hero-stat-card">
            <span className="stat-label">DAYS TOGETHER</span>
            <div className="stat-value-group">
              <span className="stat-value">{daysInfo.days}</span>
              <span className="stat-unit">Days</span>
            </div>
            <span className="stat-sub">
              {effectiveStartDate ? `Since ${formattedStartDate}` : formattedStartDate}
            </span>
          </div>

          <div className="hero-stat-card">
            <span className="stat-label">
              {partner ? `${partner.name.toUpperCase()}'S TIME` : 'PARTNER TIME'}
            </span>
            <div className="stat-value-group">
              <span className="stat-value">{partnerTime.time}</span>
              <span className="stat-unit">{partnerTime.period}</span>
            </div>
            <span className="stat-sub">
              {partnerCityRaw
                ? `${partnerTime.isDaytime ? '☀️ Daytime' : '🌙 Night'} in ${partnerCityShort}`
                : partner
                  ? 'Share location to display city timezone'
                  : 'Waiting for partner to join'}
            </span>
          </div>

          <div className="hero-stat-card">
            <span className="stat-label">YOUR LOCAL TIME</span>
            <div className="stat-value-group">
              <span className="stat-value">{myTime.time}</span>
              <span className="stat-unit">{myTime.period}</span>
            </div>
            <span className="stat-sub">{myCityShort}</span>
          </div>

          <div className="hero-stat-card touch-card">
            <span className="stat-label">VIRTUAL TOUCH</span>
            <button
              className={`btn-touch-pulse ${touchSent ? 'sent' : ''}`}
              onClick={handleSendTouch}
            >
              {touchSent ? '❤️ Touch Sent!' : '💓 Send Heartbeat'}
            </button>
            <span className="stat-sub">Instant gentle pulse</span>
          </div>
        </div>
      </section>

      {/* Grid: Latest Note & Recent Memory */}
      <div className="home-dashboard-grid">
        {/* Latest Love Note */}
        <div className="dashboard-widget love-note-widget">
          <div className="widget-header">
            <div className="widget-title-row">
              <span className="widget-icon">💌</span>
              <h3>Latest Private Note</h3>
            </div>
            <button
              className="btn-link"
              onClick={() => setCurrentView('relationship')}
            >
              View all notes →
            </button>
          </div>

          {loveNotes.length > 0 ? (
            <div className="note-card-preview">
              <p className="note-text">"{loveNotes[0].content}"</p>
              <div className="note-meta">
                <span className="note-author">— {loveNotes[0].authorName}</span>
                <span className="note-time">{loveNotes[0].createdAt}</span>
              </div>
            </div>
          ) : (
            <p className="empty-text">No notes yet. Leave a sweet message in Relationship Hub!</p>
          )}
        </div>

        {/* Latest Shared Memory */}
        <div className="dashboard-widget memory-widget">
          <div className="widget-header">
            <div className="widget-title-row">
              <span className="widget-icon">📸</span>
              <h3>Recent Memory Vault</h3>
            </div>
            <button
              className="btn-link"
              onClick={() => setCurrentView('memories')}
            >
              Open Gallery →
            </button>
          </div>

          {latestMemory ? (
            <div
              className="memory-card-preview"
              onClick={() => setCurrentView('memories')}
            >
              <img
                src={latestMemory.url}
                alt={latestMemory.caption}
                className="memory-preview-img"
              />
              <div className="memory-overlay-info">
                <span className="memory-caption">{latestMemory.caption}</span>
                <span className="memory-date">{latestMemory.date}</span>
              </div>
            </div>
          ) : (
            <p className="empty-text">Share photos and short videos in your chat to build your vault.</p>
          )}
        </div>

        {/* Relationship Milestone Highlight */}
        <div className="dashboard-widget milestone-widget">
          <div className="widget-header">
            <div className="widget-title-row">
              <span className="widget-icon">✨</span>
              <h3>Special Milestones</h3>
            </div>
            <button
              className="btn-link"
              onClick={() => setCurrentView('relationship')}
            >
              Scrapbook →
            </button>
          </div>

          {milestones.length > 0 ? (
            <div className="milestones-mini-list">
              {milestones.slice(0, 2).map((m) => (
                <div key={m.id} className="milestone-mini-item">
                  <span className="milestone-mini-icon">{m.icon}</span>
                  <div className="milestone-mini-body">
                    <span className="milestone-mini-title">{m.title}</span>
                    <span className="milestone-mini-date">{m.date}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="empty-text">Capture your meaningful dates and firsts in Relationship Hub.</p>
          )}
        </div>

        {/* Inner Circle Status */}
        <div className="dashboard-widget circle-widget">
          <div className="widget-header">
            <div className="widget-title-row">
              <span className="widget-icon">👥</span>
              <h3>Our Inner Circle</h3>
            </div>
            <button
              className="btn-link"
              onClick={handleOpenCircleChat}
            >
              Open Circle →
            </button>
          </div>

          <div className="circle-members-avatars">
            {users.map((u) => (
              <div
                key={u.id}
                className="circle-user-pill"
                title={`${u.name} (${u.role})`}
              >
                <Avatar
                  name={u.name}
                  avatarBg={u.avatarBg}
                  avatarUrl={u.avatarUrl}
                  className="circle-pill-avatar"
                />
                <span className="circle-pill-name">{u.name}</span>
                {partner && u.id === partner.id && <span className="partner-heart-dot">❤️</span>}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

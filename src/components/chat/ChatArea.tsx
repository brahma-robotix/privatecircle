import React, { useState, useRef, useEffect } from 'react';
import { useApp } from '../../context/AppContext';
import { MessageBubble } from './MessageBubble';
import { GroupChatModal } from './GroupChatModal';
import { MediaAttachmentModal } from './MediaAttachmentModal';
import { VoiceNoteRecorder } from './VoiceNoteRecorder';
import { LocationSettingsModal } from '../location/LocationSettingsModal';
import { RelationshipDistancePanel } from './RelationshipDistancePanel';
import { NewChatModal } from './NewChatModal';
import { Badge } from '../common/Badge';
import { Avatar } from '../common/Avatar';
import { Attachment } from '../../types';

export const ChatArea: React.FC = () => {
  const {
    currentUser,
    users,
    adminUsers,
    conversationPeers,
    conversations,
    messages,
    activeConversationId,
    authMode,
    chatError,
    clearChatError,
    setActiveConversationId,
    startAdminConversation,
    sendMessage,
    startCall,
    setIsMobileSidebarOpen,
    replyingToMessage,
    setReplyingToMessage,
  } = useApp();

  const [inputMessage, setInputMessage] = useState('');
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [openingAdminChat, setOpeningAdminChat] = useState(false);
  const [showMediaModal, setShowMediaModal] = useState(false);
  const [showLocationModal, setShowLocationModal] = useState(false);
  const [isRecordingVoiceNote, setIsRecordingVoiceNote] = useState(false);
  const [isSearchingChat, setIsSearchingChat] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const lookupParticipant = (userId?: string) => {
    if (!userId) return undefined;
    return (
      users.find((u) => u.id === userId) ||
      adminUsers?.find((u) => u.id === userId) ||
      conversationPeers?.find((u) => u.id === userId)
    );
  };

  const activeConversation = conversations.find(
    (c) => c.id === activeConversationId
  );

  const currentChatMessages = activeConversationId
    ? messages[activeConversationId] || []
    : [];

  const otherParticipant =
    activeConversation?.type === 'direct' && currentUser
      ? lookupParticipant(
          activeConversation.participantIds.find((id) => id !== currentUser.id)
        ) || null
      : null;

  // Auto-scroll to bottom of messages
  useEffect(() => {
    if (!chatSearchQuery.trim()) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [currentChatMessages, chatSearchQuery]);

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversationId || !inputMessage.trim() || !currentUser) return;
    if (currentUser.status === 'suspended') return;

    sendMessage(activeConversationId, inputMessage);
    setInputMessage('');
  };

  const handleSendMediaAttachment = (caption: string, attachment: Attachment) => {
    if (!activeConversationId || !currentUser) return;
    sendMessage(activeConversationId, caption, [attachment]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage(e);
    }
  };

  const handleMessageAdminFromEmpty = async () => {
    if (!startAdminConversation || openingAdminChat) return;
    setOpeningAdminChat(true);
    try {
      await startAdminConversation();
    } finally {
      setOpeningAdminChat(false);
    }
  };

  if (!activeConversation) {
    const isAdmin = currentUser?.role === 'admin' && currentUser?.status === 'active';
    const isActive = currentUser?.status === 'active';

    return (
      <main className="chat-area empty-chat-state">
        <div className="empty-content">
          <div className="empty-icon">💬</div>
          <h3>Select a Conversation</h3>
          <p>
            Start a private chat with an approved trusted contact, message the circle administrator, or select an existing conversation.
          </p>
          {chatError && (
            <div className="error-alert" role="alert" style={{ marginBottom: '1rem' }}>
              <span>⚠️ {chatError}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              type="button"
              className="btn-primary"
              onClick={() => setShowNewChatModal(true)}
              disabled={!isActive}
            >
              + Start a Chat
            </button>
            {!isAdmin && (
              <button
                type="button"
                className="btn-secondary"
                onClick={handleMessageAdminFromEmpty}
                disabled={openingAdminChat || !isActive}
              >
                🛡️ {openingAdminChat ? 'Opening...' : 'Message Admin'}
              </button>
            )}
            <button
              className="btn-secondary mobile-open-sidebar-btn"
              onClick={() => setIsMobileSidebarOpen(true)}
            >
              Open Conversations
            </button>
          </div>
        </div>
        {showNewChatModal && (
          <NewChatModal onClose={() => setShowNewChatModal(false)} />
        )}
      </main>
    );
  }

  const isGroup = activeConversation.type === 'group';
  const isCurrentUserSuspended = currentUser?.status === 'suspended';

  // Filter messages if search query is entered
  const displayedMessages = chatSearchQuery.trim()
    ? currentChatMessages.filter((m) =>
        m.text.toLowerCase().includes(chatSearchQuery.toLowerCase().trim())
      )
    : currentChatMessages;

  return (
    <main className="chat-area">
      {/* Chat Area Header */}
      <header className="chat-header">
        <div className="chat-header-left">
          <button
            className="mobile-back-btn"
            onClick={() => {
              setActiveConversationId(null);
              setIsMobileSidebarOpen(true);
            }}
            aria-label="Back to conversations"
          >
            ← Back
          </button>

          {isGroup ? (
            <div
              className="chat-header-avatar"
              style={{ backgroundColor: '#4f46e5' }}
            >
              👥
            </div>
          ) : (
            <Avatar
              name={otherParticipant?.name || '?'}
              avatarBg={otherParticipant?.avatarBg || '#6b7280'}
              avatarUrl={otherParticipant?.avatarUrl}
              className="chat-header-avatar"
            />
          )}

          <div className="chat-header-info">
            <div className="chat-title-row">
              <h2 className="chat-title">
                {isGroup ? activeConversation.name : otherParticipant?.name || activeConversation.name}
              </h2>
              {isGroup ? (
                <Badge label="Group Preview" variant="primary" />
              ) : (
                <Badge
                  label={otherParticipant?.role === 'admin' ? 'Admin' : 'Member'}
                  variant={otherParticipant?.role === 'admin' ? 'primary' : 'neutral'}
                />
              )}
            </div>
            <span className="chat-subtitle">
              {isGroup
                ? `${activeConversation.participantIds.length} circle members`
                : otherParticipant?.email ||
                  (otherParticipant?.role === 'admin'
                    ? 'Circle Administrator'
                    : 'Private Direct Chat')}
            </span>
          </div>
        </div>

        <div className="chat-header-actions">
          {/* Chat Search Button */}
          <button
            className="btn-header-icon search-toggle-btn"
            onClick={() => {
              setIsSearchingChat(!isSearchingChat);
              if (isSearchingChat) setChatSearchQuery('');
            }}
            title="Search in this conversation"
            aria-label="Search conversation messages"
          >
            🔍
          </button>

          {!isGroup && otherParticipant && (
            <div className="direct-call-actions">
              <button
                className="btn-header-icon"
                onClick={() =>
                  startCall(activeConversation.id, otherParticipant.id, otherParticipant.name, 'voice')
                }
                title={authMode === 'supabase' ? 'Start WebRTC Voice Call' : 'Mock Voice Call (Prototype)'}
                aria-label="Start Voice Call"
              >
                📞 Voice Call
              </button>
              <button
                className="btn-header-icon"
                onClick={() =>
                  startCall(activeConversation.id, otherParticipant.id, otherParticipant.name, 'video')
                }
                title={authMode === 'supabase' ? 'Start WebRTC Video Call' : 'Mock Video Call (Prototype)'}
                aria-label="Start Video Call"
              >
                📹 Video Call
              </button>
              <button
                className="btn-header-icon"
                onClick={() => setShowLocationModal(true)}
                title="Location Sharing Settings"
                aria-label="Open Location Settings"
              >
                📍 Location
              </button>
            </div>
          )}

          {isGroup && (
            <div className="group-header-actions">
              <button
                className="btn-header-icon"
                onClick={() => setShowGroupModal(true)}
                title="Add people to this group circle"
                aria-label="Add people to group"
              >
                ➕ Add People
              </button>
              <button
                className="btn-secondary btn-sm"
                onClick={() => setShowGroupModal(true)}
              >
                Circle Members ({activeConversation.participantIds.length})
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Inline Chat Search Box */}
      {isSearchingChat && (
        <div className="chat-search-bar-row">
          <span className="search-symbol">🔍</span>
          <input
            type="text"
            placeholder="Search messages in this chat..."
            value={chatSearchQuery}
            onChange={(e) => setChatSearchQuery(e.target.value)}
            className="chat-search-input"
            autoFocus
          />
          {chatSearchQuery && (
            <button
              className="clear-chat-search-btn"
              onClick={() => setChatSearchQuery('')}
            >
              ✕
            </button>
          )}
        </div>
      )}

      {/* Relationship Distance Panel for 1-to-1 Long Distance Messaging */}
      {!isGroup && otherParticipant && currentUser && (
        <RelationshipDistancePanel
          currentUser={currentUser}
          partner={otherParticipant}
          isCloudMode={authMode === 'supabase'}
          onOpenLocationSettings={() => setShowLocationModal(true)}
        />
      )}

      {/* Message Stream */}
      <div className="messages-stream">
        {chatError && (
          <div
            className="error-alert"
            role="alert"
            style={{
              margin: '0 0 0.75rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
            }}
          >
            <span>⚠️ {chatError}</span>
            {clearChatError && (
              <button type="button" className="btn-secondary btn-sm" onClick={clearChatError}>
                Dismiss
              </button>
            )}
          </div>
        )}
        <div className="stream-notice">
          <span>
            {authMode === 'supabase'
              ? '🔒 Invite-only private circle • Real-time sync & private storage active'
              : '🔒 End-to-end invite circle • Messages & attachments stay in your local browser'}
          </span>
        </div>

        {displayedMessages.length === 0 ? (
          <div className="empty-messages-placeholder">
            <p>
              {chatSearchQuery
                ? `No messages matching "${chatSearchQuery}"`
                : 'No messages yet. Send the first hello!'}
            </p>
          </div>
        ) : (
          displayedMessages.map((msg) => {
            const sender = lookupParticipant(msg.senderId);
            const isMine = msg.senderId === currentUser?.id;

            return (
              <MessageBubble
                key={msg.id}
                message={msg}
                isMine={isMine}
                sender={sender}
              />
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Message Input Bar */}
      <footer className="chat-input-container">
        {isCurrentUserSuspended ? (
          <div className="suspended-warning-bar">
            <span>⚠️ Your account is currently suspended. You cannot send messages.</span>
          </div>
        ) : (
          <div>
            {/* Replying Banner */}
            {replyingToMessage && (
              <div className="replying-banner">
                <div className="replying-info">
                  <span className="replying-label">Replying to {lookupParticipant(replyingToMessage.senderId)?.name || 'User'}:</span>
                  <span className="replying-snippet">"{replyingToMessage.text.substring(0, 45)}"</span>
                </div>
                <button
                  type="button"
                  className="replying-close-btn"
                  onClick={() => setReplyingToMessage(null)}
                  title="Cancel reply"
                >
                  ✕
                </button>
              </div>
            )}

            {isRecordingVoiceNote ? (
              <VoiceNoteRecorder
                onSend={(att) => {
                  if (activeConversationId) {
                    sendMessage(activeConversationId, '', [att]);
                  }
                  setIsRecordingVoiceNote(false);
                }}
                onCancel={() => setIsRecordingVoiceNote(false)}
              />
            ) : (
              <form onSubmit={handleSendMessage} className="chat-input-form">
                {!isGroup && (
                  <button
                    type="button"
                    className="btn-attach"
                    onClick={() => setShowMediaModal(true)}
                    title="Attach photo or short video (<60s)"
                    aria-label="Attach photo or video"
                  >
                    📎
                  </button>
                )}

                <input
                  type="text"
                  className="chat-text-input"
                  placeholder={`Message ${isGroup ? 'Our Inner Circle' : otherParticipant?.name || 'chat'}...`}
                  value={inputMessage}
                  onChange={(e) => setInputMessage(e.target.value)}
                  onKeyDown={handleKeyDown}
                />

                <button
                  type="button"
                  className="btn-attach btn-mic"
                  onClick={() => setIsRecordingVoiceNote(true)}
                  title="Record voice note"
                  aria-label="Record voice note"
                >
                  🎙️
                </button>

                <button
                  type="submit"
                  className="btn-primary btn-send"
                  disabled={!inputMessage.trim()}
                >
                  Send
                </button>
              </form>
            )}
          </div>
        )}
      </footer>

      {/* Group Preview Details Modal */}
      {showGroupModal && (
        <GroupChatModal
          conversation={activeConversation}
          users={users}
          onClose={() => setShowGroupModal(false)}
        />
      )}

      {/* Media Attachment Modal */}
      {showMediaModal && (
        <MediaAttachmentModal
          onClose={() => setShowMediaModal(false)}
          onSend={handleSendMediaAttachment}
        />
      )}

      {/* Location Settings Modal */}
      {showLocationModal && (
        <LocationSettingsModal onClose={() => setShowLocationModal(false)} />
      )}
    </main>
  );
};

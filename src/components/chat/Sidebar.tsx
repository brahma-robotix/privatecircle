import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { Badge } from '../common/Badge';
import { Avatar } from '../common/Avatar';
import { NewChatModal } from './NewChatModal';

export const Sidebar: React.FC = () => {
  const {
    currentUser,
    users,
    adminUsers,
    conversationPeers,
    conversations,
    activeConversationId,
    setActiveConversationId,
    currentView,
    setCurrentView,
    isMobileSidebarOpen,
    setIsMobileSidebarOpen,
    startAdminConversation,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [openingAdminChat, setOpeningAdminChat] = useState(false);
  const [sidebarError, setSidebarError] = useState<string | null>(null);

  if (!currentUser) return null;

  const isAdmin = currentUser.role === 'admin' && currentUser.status === 'active';
  const isActive = currentUser.status === 'active';

  const lookupUserById = (userId?: string) => {
    if (!userId) return undefined;
    return (
      users.find((u) => u.id === userId) ||
      adminUsers?.find((u) => u.id === userId) ||
      conversationPeers?.find((u) => u.id === userId)
    );
  };

  // Filter conversations
  const filteredConversations = conversations.filter((c) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    if (c.name.toLowerCase().includes(q)) return true;
    if (c.type === 'direct') {
      const targetId = c.participantIds.find((id) => id !== currentUser.id) || c.participantIds[0];
      const peer = lookupUserById(targetId);
      if (peer?.name.toLowerCase().includes(q)) return true;
    }
    return false;
  });

  const groupConversations = filteredConversations.filter((c) => c.type === 'group');
  const directConversations = filteredConversations.filter((c) => c.type === 'direct');

  const handleSelectConversation = (id: string) => {
    setActiveConversationId(id);
    setCurrentView('chat');
    setIsMobileSidebarOpen(false);
  };

  const handleMessageAdmin = async () => {
    if (!startAdminConversation || openingAdminChat || !isActive) return;
    setSidebarError(null);
    setOpeningAdminChat(true);
    try {
      const res = await startAdminConversation();
      if (res.error) {
        setSidebarError(res.error);
      }
    } finally {
      setOpeningAdminChat(false);
    }
  };

  const getDirectChatTargetUser = (participantIds: string[]) => {
    const targetId = participantIds.find((id) => id !== currentUser.id) || participantIds[0];
    return lookupUserById(targetId);
  };

  return (
    <aside className={`sidebar ${isMobileSidebarOpen ? 'mobile-open' : ''}`}>
      <div className="sidebar-header">
        <div className="sidebar-title-row">
          <h3>Private Conversations</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => {
                setSidebarError(null);
                setShowNewChatModal(true);
              }}
              disabled={!isActive}
              title="Start a private conversation"
              aria-label="New Chat"
            >
              + New Chat
            </button>
            <button
              className="mobile-close-sidebar-btn"
              onClick={() => setIsMobileSidebarOpen(false)}
              aria-label="Close sidebar"
            >
              ✕
            </button>
          </div>
        </div>

        {sidebarError && (
          <div className="error-alert" role="alert" style={{ marginTop: '0.5rem', fontSize: '0.78rem', padding: '6px 10px' }}>
            <span>⚠️ {sidebarError}</span>
          </div>
        )}

        <div className="search-bar">
          <span className="search-icon">🔍</span>
          <input
            type="text"
            placeholder="Search conversations..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="search-input"
          />
          {searchQuery && (
            <button
              className="clear-search-btn"
              onClick={() => setSearchQuery('')}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      <div className="conversations-scroll-list">
        {/* Group Circles Section */}
        <div className="section-label">
          <span>GROUP CIRCLES</span>
        </div>

        {groupConversations.length === 0 ? (
          <div className="empty-category">No group conversations found</div>
        ) : (
          groupConversations.map((conv) => {
            const isActive =
              currentView === 'chat' && activeConversationId === conv.id;

            return (
              <button
                key={conv.id}
                className={`conv-item ${isActive ? 'active' : ''}`}
                onClick={() => handleSelectConversation(conv.id)}
              >
                <div className="conv-avatar group-avatar">👥</div>
                <div className="conv-body">
                  <div className="conv-top-row">
                    <span className="conv-name">{conv.name}</span>
                    <span className="conv-time">{conv.lastMessageTimestamp}</span>
                  </div>
                  <div className="conv-bottom-row">
                    <span className="conv-last-msg">
                      {conv.lastMessage || 'No messages yet'}
                    </span>
                    <Badge label="Circle" variant="primary" />
                  </div>
                </div>
              </button>
            );
          })
        )}

        {/* Direct Messages Section */}
        <div className="section-label">
          <span>DIRECT MESSAGES</span>
        </div>

        {directConversations.length === 0 ? (
          <div className="empty-category">No direct chats found</div>
        ) : (
          directConversations.map((conv) => {
            const targetUser = getDirectChatTargetUser(conv.participantIds);
            const isActive =
              currentView === 'chat' && activeConversationId === conv.id;

            return (
              <button
                key={conv.id}
                className={`conv-item ${isActive ? 'active' : ''}`}
                onClick={() => handleSelectConversation(conv.id)}
              >
                <Avatar
                  name={targetUser?.name || conv.name}
                  avatarBg={targetUser?.avatarBg || '#6366f1'}
                  avatarUrl={targetUser?.avatarUrl}
                  className="conv-avatar"
                />
                <div className="conv-body">
                  <div className="conv-top-row">
                    <span className="conv-name">
                      {targetUser ? targetUser.name : conv.name}
                    </span>
                    <span className="conv-time">{conv.lastMessageTimestamp}</span>
                  </div>
                  <div className="conv-bottom-row">
                    <span className="conv-last-msg">
                      {conv.lastMessage || 'No messages yet'}
                    </span>
                    {targetUser?.status === 'suspended' && (
                      <Badge label="Suspended" variant="danger" />
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Admin Quick Action in Sidebar OR Member "Message Admin" Shortcut */}
      {isAdmin ? (
        <div className="sidebar-footer">
          <button
            className={`admin-shortcut-btn ${currentView === 'admin' ? 'active' : ''}`}
            onClick={() => {
              setCurrentView('admin');
              setIsMobileSidebarOpen(false);
            }}
          >
            <span className="shortcut-icon">🛡️</span>
            <span>Open Admin Dashboard</span>
          </button>
        </div>
      ) : (
        <div className="sidebar-footer">
          <button
            type="button"
            className="admin-shortcut-btn"
            onClick={handleMessageAdmin}
            disabled={openingAdminChat || !isActive}
          >
            <span className="shortcut-icon">🛡️</span>
            <span>{openingAdminChat ? 'Opening Admin Chat...' : 'Message Admin'}</span>
          </button>
        </div>
      )}

      {showNewChatModal && (
        <NewChatModal onClose={() => setShowNewChatModal(false)} />
      )}
    </aside>
  );
};

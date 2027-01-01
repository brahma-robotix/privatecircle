import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { Avatar } from '../common/Avatar';
import { Badge } from '../common/Badge';
import { User } from '../../types';

interface NewChatModalProps {
  onClose: () => void;
}

export const NewChatModal: React.FC<NewChatModalProps> = ({ onClose }) => {
  const {
    currentUser,
    users,
    adminUsers,
    conversations,
    authMode,
    startDirectConversation,
    startAdminConversation,
    adminStartConversation,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!currentUser) return null;

  const isAdmin = currentUser.role === 'admin' && currentUser.status === 'active';
  const isSuspended = currentUser.status !== 'active';

  // Admins see the managed member list; members see only approved circle_directory peers.
  const sourceContacts: User[] = isAdmin
    ? (authMode === 'supabase' ? adminUsers || [] : users)
    : users;

  const availableContacts = sourceContacts
    .filter((u) => u.id !== currentUser.id && u.status === 'active')
    .filter((u) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        u.name.toLowerCase().includes(q) ||
        (isAdmin && (u.email || '').toLowerCase().includes(q))
      );
    });

  const hasExistingDirectChat = (peerId: string) =>
    conversations.some(
      (c) =>
        c.type === 'direct' &&
        c.participantIds.length === 2 &&
        c.participantIds.includes(currentUser.id) &&
        c.participantIds.includes(peerId)
    );

  const handleMessageAdmin = async () => {
    if (!startAdminConversation || isSuspended) return;
    setErrorMessage(null);
    setPendingKey('admin');
    try {
      const res = await startAdminConversation();
      if (res.error) {
        setErrorMessage(res.error);
      } else {
        onClose();
      }
    } finally {
      setPendingKey(null);
    }
  };

  const handleStartDirect = async (targetUser: User) => {
    if (isSuspended) return;
    setErrorMessage(null);
    setPendingKey(targetUser.id);
    try {
      const res = isAdmin
        ? await adminStartConversation?.(targetUser.id)
        : await startDirectConversation?.(targetUser.id);
      if (res?.error) {
        setErrorMessage(res.error);
      } else {
        onClose();
      }
    } finally {
      setPendingKey(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Start a Private Conversation"
      >
        <div className="modal-header">
          <div>
            <h3>💬 Start Private Chat</h3>
            <span className="modal-subtitle">
              {isAdmin
                ? 'Choose an active circle member to message privately'
                : 'Message your approved trusted contacts or the administrator'}
            </span>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close new chat dialog"
          >
            ✕
          </button>
        </div>

        <div className="modal-body">
          {errorMessage && (
            <div className="error-alert" role="alert" style={{ marginBottom: '0.9rem' }}>
              <span>⚠️ {errorMessage}</span>
            </div>
          )}

          {isSuspended && (
            <div className="error-alert" role="alert" style={{ marginBottom: '0.9rem' }}>
              <span>⚠️ Your account is currently suspended and cannot start new conversations.</span>
            </div>
          )}

          {/* Member -> Admin Quick Action */}
          {!isAdmin && (
            <div
              className="group-info-card"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                flexWrap: 'wrap',
              }}
            >
              <div>
                <h4 style={{ marginBottom: '0.2rem' }}>🛡️ Circle Administrator</h4>
                <p style={{ margin: 0, fontSize: '0.82rem' }}>
                  Start a private 1-on-1 chat with the admin. Other members cannot see it.
                </p>
              </div>
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={handleMessageAdmin}
                disabled={pendingKey !== null || isSuspended}
              >
                {pendingKey === 'admin' ? 'Opening...' : 'Message Admin'}
              </button>
            </div>
          )}

          {/* Search approved contacts / members */}
          <div className="search-bar" style={{ margin: '0.9rem 0' }}>
            <span className="search-icon">🔍</span>
            <input
              type="text"
              placeholder={
                isAdmin ? 'Search members by name or email...' : 'Search trusted contacts...'
              }
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="search-input"
              aria-label="Search contacts to message"
            />
            {searchQuery && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>

          <div className="add-members-section">
            <div className="section-title-row">
              <h4>
                {isAdmin
                  ? `Active Circle Members (${availableContacts.length})`
                  : `Approved Contacts (${availableContacts.length})`}
              </h4>
              <span className="prototype-tag">
                {isAdmin ? 'Admin Direct Message' : 'Trusted Circle Only'}
              </span>
            </div>

            {availableContacts.length === 0 ? (
              <div className="empty-table-placeholder" style={{ padding: '1rem' }}>
                <p style={{ margin: 0, fontSize: '0.85rem' }}>
                  {isAdmin
                    ? 'No other active circle members match your search.'
                    : 'No approved trusted contacts are available yet. You can still message the Circle Administrator above.'}
                </p>
              </div>
            ) : (
              <div className="available-members-list">
                {availableContacts.map((contact) => {
                  const alreadyOpen = hasExistingDirectChat(contact.id);
                  const isPending = pendingKey === contact.id;
                  return (
                    <div key={contact.id} className="available-member-row">
                      <div className="member-meta">
                        <Avatar
                          name={contact.name}
                          avatarBg={contact.avatarBg}
                          avatarUrl={contact.avatarUrl}
                          className="member-mini-avatar"
                        />
                        <div>
                          <span className="member-row-name" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {contact.name}
                            <Badge
                              label={contact.role === 'admin' ? 'Admin' : 'Member'}
                              variant={contact.role === 'admin' ? 'primary' : 'neutral'}
                              size="sm"
                            />
                          </span>
                          <span className="member-row-email">
                            {isAdmin
                              ? contact.email || 'Active member'
                              : contact.bio || 'Approved trusted contact'}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-action btn-primary"
                        onClick={() => handleStartDirect(contact)}
                        disabled={pendingKey !== null || isSuspended}
                        aria-label={`Message ${contact.name}`}
                      >
                        {isPending ? 'Opening...' : alreadyOpen ? 'Open Chat' : 'Message'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

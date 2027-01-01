import React, { useState, useEffect, useCallback } from 'react';
import { useApp } from '../../context/AppContext';
import {
  ContactsService,
  TrustedContactItem,
  BlockedUserItem,
} from '../../services/contactsService';
import { Avatar } from '../common/Avatar';
import { Badge } from '../common/Badge';

export const TrustedContactsPanel: React.FC = () => {
  const {
    currentUser,
    users,
    authMode,
    refreshCircleDirectory,
    refreshConversations,
    startDirectConversation,
  } = useApp();

  const [emailInput, setEmailInput] = useState('');
  const [contacts, setContacts] = useState<TrustedContactItem[]>([]);
  const [blockedUsers, setBlockedUsers] = useState<BlockedUserItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!currentUser || authMode !== 'supabase') return;
    setLoading(true);
    try {
      const [cRes, bRes] = await Promise.all([
        ContactsService.listTrustedContacts(),
        ContactsService.listBlockedUsers(),
      ]);
      if (cRes.error) {
        setErrorMsg(cRes.error);
      } else {
        setContacts(cRes.contacts);
      }
      if (bRes.error && !cRes.error) {
        setErrorMsg(bRes.error);
      } else if (!bRes.error) {
        setBlockedUsers(bRes.blocked);
      }
    } finally {
      setLoading(false);
    }
  }, [authMode, currentUser]);

  useEffect(() => {
    if (authMode === 'supabase') {
      void loadData();
    } else if (currentUser) {
      // Prototype simulation: show other active demo accounts as accepted trusted contacts
      setContacts(
        users
          .filter((u) => u.id !== currentUser.id && u.status === 'active')
          .map((u) => ({
            id: `mock-tc-${u.id}`,
            peerId: u.id,
            peerName: u.name,
            peerAvatarBg: u.avatarBg,
            peerAvatarUrl: u.avatarUrl,
            status: 'accepted',
            direction: 'incoming',
            createdAt: 'Local simulation',
          }))
      );
      setBlockedUsers([]);
    }
  }, [authMode, currentUser, loadData, users]);

  if (!currentUser) return null;

  const isActive = currentUser.status === 'active';
  const incomingPending = contacts.filter((c) => c.status === 'pending' && c.direction === 'incoming');
  const outgoingPending = contacts.filter((c) => c.status === 'pending' && c.direction === 'outgoing');
  const acceptedContacts = contacts.filter((c) => c.status === 'accepted');

  const handleSendRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    const cleanEmail = emailInput.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }

    setBusyKey('send');
    try {
      if (authMode === 'supabase') {
        const res = await ContactsService.sendRequestByEmail(cleanEmail);
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        setEmailInput('');
        setStatusMsg(res.message || 'Trusted-contact request submitted.');
        await loadData();
      } else {
        setEmailInput('');
        setStatusMsg(
          'If that email belongs to an active PrivateCircle member, a trusted-contact request is now pending.'
        );
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleAccept = async (item: TrustedContactItem) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyKey(`accept:${item.id}`);
    try {
      if (authMode === 'supabase') {
        const res = await ContactsService.acceptRequest(item.id);
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        await Promise.all([loadData(), refreshCircleDirectory()]);
      } else {
        setContacts((prev) =>
          prev.map((c) => (c.id === item.id ? { ...c, status: 'accepted' } : c))
        );
      }
      setStatusMsg(`${item.peerName} is now an accepted trusted contact. You can message privately.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleReject = async (item: TrustedContactItem) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyKey(`reject:${item.id}`);
    try {
      if (authMode === 'supabase') {
        const res = await ContactsService.rejectRequest(item.id);
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        await loadData();
      } else {
        setContacts((prev) => prev.filter((c) => c.id !== item.id));
      }
      setStatusMsg(`Declined request from ${item.peerName}.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemove = async (item: TrustedContactItem) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyKey(`remove:${item.id}`);
    try {
      if (authMode === 'supabase') {
        const res = await ContactsService.removeContact(item.id);
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        await Promise.all([loadData(), refreshCircleDirectory()]);
      } else {
        setContacts((prev) => prev.filter((c) => c.id !== item.id));
      }
      setStatusMsg(`Removed ${item.peerName} from your trusted contacts.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleBlock = async (peerId: string, peerName: string) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyKey(`block:${peerId}`);
    try {
      if (authMode === 'supabase') {
        const res = await ContactsService.blockUser(currentUser.id, peerId);
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        await Promise.all([
          loadData(),
          refreshCircleDirectory(),
          refreshConversations?.() || Promise.resolve(),
        ]);
      } else {
        setContacts((prev) => prev.filter((c) => c.peerId !== peerId));
        setBlockedUsers((prev) => [
          {
            blockedId: peerId,
            name: peerName,
            avatarBg: '#64748b',
            createdAt: 'Just now',
          },
          ...prev,
        ]);
      }
      setStatusMsg(`Blocked ${peerName}. Shared directory access and direct messaging are now revoked.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnblock = async (entry: BlockedUserItem) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setBusyKey(`unblock:${entry.blockedId}`);
    try {
      if (authMode === 'supabase') {
        const res = await ContactsService.unblockUser(currentUser.id, entry.blockedId);
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        await loadData();
      } else {
        setBlockedUsers((prev) => prev.filter((b) => b.blockedId !== entry.blockedId));
      }
      setStatusMsg(`Unblocked ${entry.name}.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleMessagePeer = async (peerId: string) => {
    if (!startDirectConversation) return;
    setErrorMsg(null);
    setBusyKey(`msg:${peerId}`);
    try {
      const res = await startDirectConversation(peerId);
      if (res.error) {
        setErrorMsg(res.error);
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="group-detail-card" style={{ marginTop: '1.25rem' }}>
      <div className="members-section-header" style={{ marginBottom: '0.5rem' }}>
        <div>
          <h3>🤝 Trusted Contacts & Blocking</h3>
          <p className="group-card-desc" style={{ marginTop: '0.25rem' }}>
            Connect with friends privately by email without exposing the full member directory. Blocking immediately revokes visibility and stops messaging both ways.
          </p>
        </div>
        {authMode === 'supabase' && (
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => loadData()}
            disabled={loading || busyKey !== null}
          >
            {loading ? 'Refreshing...' : '🔄 Refresh'}
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="error-alert" role="alert" style={{ marginBottom: '0.75rem' }}>
          <span>⚠️ {errorMsg}</span>
        </div>
      )}
      {statusMsg && (
        <div className="auth-success-alert" role="status" style={{ marginBottom: '0.75rem' }}>
          <span>✓ {statusMsg}</span>
        </div>
      )}

      {/* Send Request by Email */}
      <form
        onSubmit={handleSendRequest}
        style={{
          display: 'flex',
          gap: '0.6rem',
          flexWrap: 'wrap',
          alignItems: 'center',
          marginBottom: '1.25rem',
        }}
      >
        <input
          type="email"
          className="text-input"
          placeholder="Friend's registered email address"
          aria-label="Trusted contact email address"
          value={emailInput}
          onChange={(e) => setEmailInput(e.target.value)}
          disabled={!isActive || busyKey !== null}
          required
          style={{ flex: '1 1 240px', minWidth: '200px' }}
        />
        <button
          type="submit"
          className="btn-primary btn-sm"
          disabled={!isActive || busyKey !== null}
        >
          {busyKey === 'send' ? 'Sending...' : 'Send Trusted Contact Request'}
        </button>
      </form>

      {/* Incoming Pending Requests */}
      <div className="group-members-section" style={{ marginBottom: '1rem' }}>
        <h4>Incoming Requests ({incomingPending.length})</h4>
        {incomingPending.length === 0 ? (
          <p className="section-note" style={{ marginTop: '0.25rem' }}>No incoming requests right now.</p>
        ) : (
          <div className="available-members-list">
            {incomingPending.map((item) => (
              <div key={item.id} className="available-member-row">
                <div className="member-meta">
                  <Avatar
                    name={item.peerName}
                    avatarBg={item.peerAvatarBg}
                    avatarUrl={item.peerAvatarUrl}
                    className="member-mini-avatar"
                  />
                  <div>
                    <span className="member-row-name">{item.peerName}</span>
                    <span className="member-row-email">Pending your approval</span>
                  </div>
                </div>
                <div className="action-buttons-group">
                  <button
                    type="button"
                    className="btn-action btn-success"
                    onClick={() => handleAccept(item)}
                    disabled={busyKey !== null}
                    aria-label={`Accept request from ${item.peerName}`}
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    className="btn-action btn-secondary"
                    onClick={() => handleReject(item)}
                    disabled={busyKey !== null}
                    aria-label={`Reject request from ${item.peerName}`}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className="btn-action btn-danger"
                    onClick={() => handleBlock(item.peerId, item.peerName)}
                    disabled={busyKey !== null}
                    aria-label={`Block ${item.peerName}`}
                  >
                    Block
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Outgoing Pending Requests */}
      {outgoingPending.length > 0 && (
        <div className="group-members-section" style={{ marginBottom: '1rem' }}>
          <h4>Sent Requests ({outgoingPending.length})</h4>
          <div className="available-members-list">
            {outgoingPending.map((item) => (
              <div key={item.id} className="available-member-row">
                <div className="member-meta">
                  <Avatar
                    name={item.peerName}
                    avatarBg={item.peerAvatarBg}
                    avatarUrl={item.peerAvatarUrl}
                    className="member-mini-avatar"
                  />
                  <div>
                    <span className="member-row-name">{item.peerName}</span>
                    <span className="member-row-email">Awaiting acceptance</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-action btn-secondary"
                  onClick={() => handleRemove(item)}
                  disabled={busyKey !== null}
                  aria-label={`Cancel request to ${item.peerName}`}
                >
                  Cancel
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Accepted Trusted Contacts */}
      <div className="group-members-section" style={{ marginBottom: '1rem' }}>
        <h4>Accepted Trusted Contacts ({acceptedContacts.length})</h4>
        {acceptedContacts.length === 0 ? (
          <p className="section-note" style={{ marginTop: '0.25rem' }}>
            No accepted trusted contacts yet. Send a request by email above or accept an incoming request to start friend-to-friend messaging.
          </p>
        ) : (
          <div className="available-members-list">
            {acceptedContacts.map((item) => (
              <div key={item.id} className="available-member-row">
                <div className="member-meta">
                  <Avatar
                    name={item.peerName}
                    avatarBg={item.peerAvatarBg}
                    avatarUrl={item.peerAvatarUrl}
                    className="member-mini-avatar"
                  />
                  <div>
                    <span className="member-row-name" style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                      {item.peerName}
                      <Badge label="Trusted" variant="success" size="sm" />
                    </span>
                    <span className="member-row-email">
                      Approved for direct chat & circle sharing
                    </span>
                  </div>
                </div>
                <div className="action-buttons-group">
                  <button
                    type="button"
                    className="btn-action btn-primary"
                    onClick={() => handleMessagePeer(item.peerId)}
                    disabled={busyKey !== null}
                    aria-label={`Message trusted contact ${item.peerName}`}
                  >
                    Message
                  </button>
                  <button
                    type="button"
                    className="btn-action btn-secondary"
                    onClick={() => handleRemove(item)}
                    disabled={busyKey !== null}
                    aria-label={`Remove trusted contact ${item.peerName}`}
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    className="btn-action btn-danger"
                    onClick={() => handleBlock(item.peerId, item.peerName)}
                    disabled={busyKey !== null}
                    aria-label={`Block ${item.peerName}`}
                  >
                    Block
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Blocked Users */}
      <div className="group-members-section">
        <h4>Blocked Users ({blockedUsers.length})</h4>
        {blockedUsers.length === 0 ? (
          <p className="section-note" style={{ marginTop: '0.25rem' }}>You have not blocked anyone.</p>
        ) : (
          <div className="available-members-list">
            {blockedUsers.map((entry) => (
              <div key={entry.blockedId} className="available-member-row">
                <div className="member-meta">
                  <Avatar
                    name={entry.name}
                    avatarBg={entry.avatarBg}
                    avatarUrl={entry.avatarUrl}
                    className="member-mini-avatar"
                  />
                  <div>
                    <span className="member-row-name">{entry.name}</span>
                    <span className="member-row-email">Blocked • Cannot view directory or message</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-action btn-secondary"
                  onClick={() => handleUnblock(entry)}
                  disabled={busyKey !== null}
                  aria-label={`Unblock ${entry.name}`}
                >
                  Unblock
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

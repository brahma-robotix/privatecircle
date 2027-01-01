import React, { useState, useEffect } from 'react';
import { useApp } from '../../context/AppContext';
import {
  buildInvitationLink,
  buildInvitationShareUrls,
  resolveInvitationStatus,
} from '../../services/adminService';
import { Badge } from '../common/Badge';
import { Avatar } from '../common/Avatar';
import { Invitation, User } from '../../types';

export const AdminDashboard: React.FC = () => {
  const {
    currentUser,
    users,
    adminUsers,
    invitations,
    locationAuditLog,
    recordLocationAudit,
    revokeInvitation,
    createInvitationCode,
    toggleSuspendMember,
    removeMember,
    adminStartConversation,
    authMode,
    refreshAdminData,
  } = useApp();

  const [notification, setNotification] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [messagingUserId, setMessagingUserId] = useState<string | null>(null);
  const [oneTimeInvite, setOneTimeInvite] = useState<{ id?: string; token: string; expiresAt?: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [viewedLocations, setViewedLocations] = useState<Record<string, boolean>>({});

  // Clear one-time plaintext invitation token from memory whenever leaving the dashboard
  useEffect(() => {
    return () => {
      setOneTimeInvite(null);
    };
  }, []);

  // Access check: visible only to authenticated, active administrators
  if (!currentUser || currentUser.role !== 'admin' || currentUser.status !== 'active') {
    return (
      <div className="admin-access-denied">
        <div className="denied-card">
          <span className="denied-icon">🚫</span>
          <h3>Access Restricted</h3>
          <p>
            The Admin Dashboard is only visible to active circle administrators. Your account does not have administrator privileges.
          </p>
        </div>
      </div>
    );
  }

  const showFeedback = (msg: string) => {
    setNotification(msg);
    setTimeout(() => {
      setNotification(null);
    }, 4000);
  };

  const publicAppUrl =
    import.meta.env.VITE_PUBLIC_APP_URL?.trim() ||
    (typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'https://privatecircle.app');

  const copyToClipboard = async (value: string, successText = '📋 Copied to clipboard!') => {
    try {
      await navigator.clipboard?.writeText(value);
      showFeedback(successText);
    } catch {
      showFeedback('⚠️ Could not access clipboard automatically. Please copy the token manually.');
    }
  };

  const handleCopyOneTimeToken = async (token: string) => {
    try {
      await navigator.clipboard?.writeText(token);
      setCopiedToken(true);
      showFeedback('📋 Copied one-time invitation token to clipboard!');
    } catch {
      showFeedback('⚠️ Could not access clipboard automatically. Please copy the token manually.');
    }
  };

  const buildOneTimeInviteLink = (token: string) =>
    buildInvitationLink(publicAppUrl, token);

  const handleCopyOneTimeLink = async (token: string) => {
    const link = buildOneTimeInviteLink(token);
    try {
      await navigator.clipboard?.writeText(link);
      setCopiedLink(true);
      showFeedback('🔗 Copied one-time invitation link to clipboard!');
    } catch {
      showFeedback('⚠️ Could not access clipboard automatically. Please copy the link manually.');
    }
  };

  const handleNativeShare = async (link: string) => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'PrivateCircle Invitation',
          text: 'Join our PrivateCircle using this single-use link (expires in 48 hours):',
          url: link,
        });
        return;
      } catch {
        // User cancelled share or browser blocked Web Share API; fallback below.
      }
    }
    await copyToClipboard(link, '🔗 Copied invitation link to clipboard!');
  };

  const handleRevoke = async (inv: Invitation) => {
    if (!revokeInvitation) {
      showFeedback('⚠️ Revoke action is unavailable.');
      return;
    }
    setInviteError(null);
    setRevokingId(inv.id);
    try {
      const res = await revokeInvitation(inv.id);
      if (res.error) {
        setInviteError(res.error);
        showFeedback(`⚠️ Failed to revoke: ${res.error}`);
      } else {
        if (oneTimeInvite?.id === inv.id) {
          setOneTimeInvite(null);
          setCopiedToken(false);
          setCopiedLink(false);
        }
        showFeedback(
          authMode === 'supabase'
            ? 'Invitation revoked. It can no longer be used to register.'
            : '[Prototype Action] Invitation revoked.'
        );
      }
    } finally {
      setRevokingId(null);
    }
  };

  const handleMessageMember = async (member: User) => {
    if (!adminStartConversation || member.status !== 'active' || messagingUserId) return;
    setMessagingUserId(member.id);
    try {
      const res = await adminStartConversation(member.id);
      if (res.error) {
        showFeedback(`⚠️ Failed to open chat: ${res.error}`);
      }
    } finally {
      setMessagingUserId(null);
    }
  };

  const handleToggleSuspend = async (id: string, name: string, currentStatus: string) => {
    if (authMode === 'mock') {
      toggleSuspendMember(id);
      const newStatus = currentStatus === 'active' ? 'suspended' : 'reactivated';
      showFeedback(`[Prototype Action] ${name} has been ${newStatus}.`);
      return;
    }

    const res = await toggleSuspendMember(id);
    if (res.error) {
      showFeedback(`⚠️ Failed: ${res.error}`);
    } else {
      const newStatus = currentStatus === 'active' ? 'suspended' : 'reactivated';
      showFeedback(`${name} has been ${newStatus}.`);
    }
  };

  const handleRemove = (id: string, name: string) => {
    const confirmed = window.confirm(
      authMode === 'supabase'
        ? `Are you sure you want to remove ${name} from this private circle?`
        : `[Prototype Action] Are you sure you want to simulate removing ${name} from this private circle?`
    );
    if (confirmed) {
      removeMember(id);
      showFeedback(
        authMode === 'supabase'
          ? `Removed ${name} from circle.`
          : `[Prototype Action] Simulated removal of ${name}.`
      );
    }
  };

  const handleCreateNewInvite = async () => {
    setInviteError(null);
    setCopiedToken(false);
    setCopiedLink(false);
    setOneTimeInvite(null);

    setIsSubmitting(true);
    try {
      const res = await createInvitationCode();
      const issuedToken = res.token || null;

      if (res.error) {
        setInviteError(res.error);
        showFeedback(`⚠️ ${res.error}`);
      } else if (issuedToken) {
        setOneTimeInvite({
          id: res.invitation?.id,
          token: issuedToken,
          expiresAt: res.invitation?.expiresAt,
        });
        showFeedback('Unique invitation link generated (single-use, expires in 48 hours).');
      } else {
        setInviteError('No invitation link was returned by the server.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleViewLocation = (member: User) => {
    setViewedLocations((prev) => ({ ...prev, [member.id]: true }));
    recordLocationAudit(
      'viewed_by_admin',
      `${currentUser.name} viewed coordinates for ${member.name}.`,
      member.id,
      member.name
    );
    showFeedback(
      `[Audit Logged] Viewed exact location for ${member.name}. An audit record has been created.`
    );
  };

  const adminMembers = authMode === 'supabase' ? (adminUsers ?? users) : users;
  const normalizedInvitations = invitations.map((inv) => ({
    inv,
    effectiveStatus: resolveInvitationStatus(inv),
  }));
  const activePendingCount = normalizedInvitations.filter(
    (entry) => entry.effectiveStatus === 'pending'
  ).length;
  const statusBadgeVariant = (status: 'pending' | 'used' | 'expired' | 'revoked') => {
    switch (status) {
      case 'pending':
        return 'warning';
      case 'used':
        return 'success';
      case 'revoked':
        return 'danger';
      case 'expired':
      default:
        return 'neutral';
    }
  };
  const statusLabel = (status: 'pending' | 'used' | 'expired' | 'revoked') =>
    status.charAt(0).toUpperCase() + status.slice(1);

  return (
    <div className="admin-container">
      <div className="admin-header">
        <div className="admin-header-title">
          <h2>🛡️ Circle Administration & Privacy Audit</h2>
          <span className="admin-header-badge">
            {authMode === 'supabase' ? '🟢 Live Supabase Connected' : '🧪 Local Simulation'}
          </span>
        </div>
        <p className="admin-description">
          Manage membership, review pending access requests, and audit member location privacy.
        </p>
      </div>

      {notification && (
        <div className="admin-notification" role="status">
          <span>ℹ️ {notification}</span>
        </div>
      )}

      {/* Admin Invitation Management Section */}
      <div className="admin-card invite-simulation-card">
        <div className="card-title-row">
          <h3>Create New Circle Invitation</h3>
          {authMode === 'supabase' && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => refreshAdminData()}
              title="Refresh invitations and member lists"
            >
              🔄 Refresh Data
            </button>
          )}
        </div>
        <p className="section-note">
          Generate one unique, single-use invitation link per friend. No email is required — each link expires automatically after 48 hours and can be revoked anytime before it is used.
        </p>

        {inviteError && (
          <div className="error-alert" role="alert" style={{ marginBottom: '0.75rem' }}>
            <span>⚠️ {inviteError}</span>
          </div>
        )}

        <div className="invite-form" style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-primary"
            onClick={handleCreateNewInvite}
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Generating...' : 'Generate Invitation'}
          </button>
          <span style={{ fontSize: '0.8rem', color: '#a1a1aa' }}>
            Single-use • Valid for 48 hours • {activePendingCount} active link{activePendingCount === 1 ? '' : 's'}
          </span>
        </div>

        {oneTimeInvite && (() => {
          const inviteLink = buildOneTimeInviteLink(oneTimeInvite.token);
          const shareUrls = buildInvitationShareUrls(inviteLink);
          return (
            <div
              className="latest-invite-alert"
              role="region"
              aria-label="Generated invitation link"
              style={{
                marginTop: '1rem',
                padding: '0.85rem 1.25rem',
                backgroundColor: '#09090b',
                border: '1px solid #27272a',
                borderRadius: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.75rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
                <div>
                  <span style={{ fontSize: '0.8rem', color: '#a1a1aa', display: 'block' }}>
                    One-Time Invitation Link — shown once only {oneTimeInvite.expiresAt ? `(expires ${oneTimeInvite.expiresAt})` : '(valid for 48 hours)'}:
                  </span>
                  <span style={{ fontSize: '0.75rem', color: '#fbbf24', display: 'block', marginTop: '2px' }}>
                    Copy or share this link now. After you dismiss or leave this page, the full link cannot be recovered — only the masked token stays visible.
                  </span>
                  <code
                    data-testid="one-time-invite-link"
                    style={{
                      fontFamily: 'monospace',
                      fontSize: '0.88rem',
                      color: '#93c5fd',
                      wordBreak: 'break-all',
                    }}
                  >
                    {inviteLink}
                  </code>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-action btn-secondary"
                    onClick={() => handleCopyOneTimeLink(oneTimeInvite.token)}
                    title="Copy invitation link"
                  >
                    {copiedLink ? '✓ Copied Link' : '🔗 Copy Link'}
                  </button>
                  <a
                    href={shareUrls.whatsapp}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-action btn-success"
                    style={{ textDecoration: 'none' }}
                    title="Share on WhatsApp"
                  >
                    WhatsApp
                  </a>
                  <a
                    href={shareUrls.telegram}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-action btn-secondary"
                    style={{ textDecoration: 'none' }}
                    title="Share on Telegram"
                  >
                    Telegram
                  </a>
                  <button
                    type="button"
                    className="btn-action btn-secondary"
                    onClick={() => handleNativeShare(inviteLink)}
                    title="Share via device share menu"
                  >
                    Share
                  </button>
                  <button
                    type="button"
                    className="btn-action"
                    onClick={() => {
                      setOneTimeInvite(null);
                      setCopiedToken(false);
                      setCopiedLink(false);
                    }}
                    title="Dismiss banner"
                  >
                    ✕ Done
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.76rem', color: '#a1a1aa' }}>Token:</span>
                <code
                  data-testid="one-time-invite-token"
                  style={{
                    fontFamily: 'monospace',
                    fontSize: '0.85rem',
                    color: '#e11d48',
                    fontWeight: 'bold',
                    wordBreak: 'break-all',
                  }}
                >
                  {oneTimeInvite.token}
                </code>
                <button
                  type="button"
                  className="btn-action btn-secondary"
                  onClick={() => handleCopyOneTimeToken(oneTimeInvite.token)}
                  title="Copy invitation token"
                  style={{ padding: '2px 8px', fontSize: '0.75rem' }}
                >
                  {copiedToken ? '✓ Copied Token' : '📋 Copy Token'}
                </button>
              </div>
            </div>
          );
        })()}

        <div style={{ marginTop: '0.75rem', padding: '0.75rem 1rem', background: '#18181b', borderRadius: '6px', fontSize: '0.8rem', color: '#a1a1aa', border: '1px solid #27272a' }}>
          📱 <strong style={{ color: '#f4f4f5' }}>Share Securely:</strong> Send each link privately to one friend via WhatsApp, Telegram, or any platform. Base URL: <code style={{ color: '#e11d48' }}>{publicAppUrl}</code>.
          {/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(publicAppUrl) && (
            <span style={{ display: 'block', marginTop: '0.35rem', color: '#fbbf24' }}>
              ⚠️ You are on localhost — open Admin Dashboard from your public HTTPS URL before generating links to share on mobile.
            </span>
          )}
        </div>
      </div>

      {/* Approved Members Table */}
      <div className="admin-card">
        <div className="card-title-row">
          <h3>Approved Circle Members ({adminMembers.length})</h3>
          <span className="prototype-tag">
            {authMode === 'supabase' ? 'Cloud Directory' : 'Local Simulation'}
          </span>
        </div>
        <p className="section-note">
          These people have access to direct messaging and group circles.
        </p>

        <div className="table-responsive">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Role</th>
                <th>Status</th>
                <th>Bio / Note</th>
                <th>{authMode === 'supabase' ? 'Member Actions' : 'Prototype Actions'}</th>
              </tr>
            </thead>
            <tbody>
              {adminMembers.map((user) => {
                const isSelf = user.id === currentUser.id;

                return (
                  <tr key={user.id}>
                    <td>
                      <div className="member-cell">
                        <Avatar
                          name={user.name}
                          avatarBg={user.avatarBg}
                          avatarUrl={user.avatarUrl}
                          className="member-mini-avatar"
                        />
                        <div>
                          <div className="member-cell-name">
                            {user.name} {isSelf && '(You)'}
                          </div>
                          <div className="member-cell-email">{user.email}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <Badge
                        label={user.role === 'admin' ? 'Admin' : 'Member'}
                        variant={user.role === 'admin' ? 'primary' : 'neutral'}
                      />
                    </td>
                    <td>
                      <Badge
                        label={user.status === 'active' ? 'Active' : 'Suspended'}
                        variant={user.status === 'active' ? 'success' : 'danger'}
                      />
                    </td>
                    <td className="bio-cell">{user.bio || '—'}</td>
                    <td>
                      {isSelf ? (
                        <span className="self-action-note">Current Session</span>
                      ) : (
                        <div className="action-buttons-group">
                          <button
                            type="button"
                            className="btn-action btn-primary"
                            onClick={() => handleMessageMember(user)}
                            disabled={user.status !== 'active' || messagingUserId !== null}
                            title={
                              user.status === 'active'
                                ? `Start private conversation with ${user.name}`
                                : 'Suspended members cannot receive new messages'
                            }
                            aria-label={`Message ${user.name}`}
                          >
                            {messagingUserId === user.id ? 'Opening...' : 'Message'}
                          </button>
                          <button
                            className={`btn-action ${user.status === 'active' ? 'btn-warn' : 'btn-success'}`}
                            onClick={() =>
                              handleToggleSuspend(user.id, user.name, user.status)
                            }
                            title="Suspend or activate member"
                          >
                            {user.status === 'active' ? 'Suspend' : 'Reactivate'}
                          </button>
                          <button
                            className="btn-action btn-danger"
                            onClick={() => handleRemove(user.id, user.name)}
                            title="Simulate removing member"
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* NEW: Member Location Privacy & Admin Access Control */}
      <div className="admin-card">
        <div className="card-title-row">
          <h3>Member Location Privacy & Admin Access</h3>
          <span className="prototype-tag">Explicit Consent Only</span>
        </div>
        <p className="section-note">
          Admins do NOT have automatic access to members' exact locations. Members must explicitly opt in.
        </p>

        <div className="table-responsive">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Member</th>
                <th>Location Sharing</th>
                <th>Admin Access Consent</th>
                <th>Exact Location (Strict Consent)</th>
              </tr>
            </thead>
            <tbody>
              {adminMembers.map((member) => {
                const loc = member.locationSettings;
                const isLocEnabled = loc?.enabled;
                const hasAdminConsent = loc?.audience === 'partner_and_admin';
                const hasRevealed = viewedLocations[member.id];

                return (
                  <tr key={`loc-perm-${member.id}`}>
                    <td>
                      <strong>{member.name}</strong>
                    </td>
                    <td>
                      <Badge
                        label={isLocEnabled ? 'Enabled' : 'Disabled'}
                        variant={isLocEnabled ? 'success' : 'neutral'}
                      />
                    </td>
                    <td>
                      <Badge
                        label={hasAdminConsent ? 'Consent Granted' : 'Restricted (Partner Only)'}
                        variant={hasAdminConsent ? 'primary' : 'warning'}
                      />
                    </td>
                    <td>
                      {!hasAdminConsent ? (
                        <span className="text-restricted">
                          🔒 Location Hidden (No admin consent)
                        </span>
                      ) : hasRevealed ? (
                        <div className="revealed-location-box">
                          <span>
                            📍 {loc?.coordinates?.city} ({loc?.coordinates?.latitude},{' '}
                            {loc?.coordinates?.longitude})
                          </span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn-action btn-warn"
                          onClick={() => handleViewLocation(member)}
                        >
                          👁️ View Location (Audit Logged)
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* NEW: Location Access Audit Records Table */}
      <div className="admin-card">
        <div className="card-title-row">
          <h3>Location Access Audit Log ({locationAuditLog.length})</h3>
          <span className="prototype-tag">Audit Trail</span>
        </div>
        <p className="section-note">
          Audit trail tracking whenever location consent is granted, revoked, or viewed.
        </p>

        {locationAuditLog.length === 0 ? (
          <div className="empty-table-placeholder">
            <p>No audit records yet.</p>
          </div>
        ) : (
          <div className="table-responsive">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Action</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {locationAuditLog.map((log) => (
                  <tr key={log.id}>
                    <td className="font-mono text-xs">{log.timestamp}</td>
                    <td>
                      <Badge
                        label={log.action.replace('_', ' ').toUpperCase()}
                        variant={
                          log.action === 'granted_admin'
                            ? 'success'
                            : log.action === 'revoked_admin'
                              ? 'danger'
                              : 'neutral'
                        }
                      />
                    </td>
                    <td>{log.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Invitation Links Table */}
      <div className="admin-card">
        <div className="card-title-row">
          <h3>Invitation Links ({normalizedInvitations.length})</h3>
          <span className="prototype-tag">
            {authMode === 'supabase' ? 'Single-Use • 48h Expiry' : 'Local Simulation'}
          </span>
        </div>
        <p className="section-note">
          Each invitation works for exactly one registration within 48 hours. Only masked tokens are stored and displayed here after generation.
        </p>

        {normalizedInvitations.length === 0 ? (
          <div className="empty-table-placeholder">
            <p>No invitations generated yet. Click &ldquo;Generate Invitation&rdquo; above to create one.</p>
          </div>
        ) : (
          <div className="table-responsive">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Masked Token</th>
                  <th>Created Date</th>
                  <th>Expiry Date</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {normalizedInvitations.map(({ inv, effectiveStatus }) => {
                  const canManage = effectiveStatus === 'pending';

                  return (
                    <tr key={inv.id}>
                      <td>
                        <code
                          data-testid={`masked-token-${inv.id}`}
                          style={{
                            fontFamily: 'monospace',
                            color: canManage ? '#f4f4f5' : '#71717a',
                            fontSize: '0.85rem',
                          }}
                        >
                          {inv.maskedToken || '••••'}
                        </code>
                      </td>
                      <td className="font-mono text-xs">{inv.createdAt}</td>
                      <td className="font-mono text-xs">{inv.expiresAt || '—'}</td>
                      <td>
                        <Badge
                          label={statusLabel(effectiveStatus)}
                          variant={statusBadgeVariant(effectiveStatus)}
                        />
                      </td>
                      <td>
                        {canManage ? (
                          <button
                            type="button"
                            className="btn-action btn-danger"
                            onClick={() => handleRevoke(inv)}
                            disabled={revokingId === inv.id}
                          >
                            {revokingId === inv.id ? 'Revoking...' : 'Revoke'}
                          </button>
                        ) : (
                          <span className="self-action-note">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

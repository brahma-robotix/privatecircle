import React, { useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { Avatar } from '../common/Avatar';
import { ALLOWED_AVATAR_MIME_TYPES } from '../../services/avatarService';

interface ProfileAvatarEditorProps {
  previewClassName: string;
  previewName?: string;
  previewBg?: string;
  compact?: boolean;
}

/**
 * Reusable profile-picture uploader/remover shared across ProfileModal and SettingsView.
 */
export const ProfileAvatarEditor: React.FC<ProfileAvatarEditorProps> = ({
  previewClassName,
  previewName,
  previewBg,
  compact = false,
}) => {
  const { currentUser, uploadProfileAvatar, removeProfileAvatar } = useApp();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!currentUser) return null;

  const hasPhoto = Boolean(currentUser.avatarUrl || currentUser.avatarPath);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !uploadProfileAvatar) return;

    setError(null);
    setSuccess(null);
    setBusy(true);
    const res = await uploadProfileAvatar(file);
    setBusy(false);

    if (res.error) {
      setError(res.error);
    } else {
      setSuccess('Profile picture updated!');
    }
  };

  const handleRemove = async () => {
    if (!removeProfileAvatar) return;
    setError(null);
    setSuccess(null);
    setBusy(true);
    const res = await removeProfileAvatar();
    setBusy(false);

    if (res.error) {
      setError(res.error);
    } else {
      setSuccess('Profile picture removed.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? '0.4rem' : '0.5rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
        <Avatar
          name={previewName ?? currentUser.name}
          avatarBg={previewBg ?? currentUser.avatarBg}
          avatarUrl={currentUser.avatarUrl}
          className={previewClassName}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <input
              ref={fileInputRef}
              type="file"
              accept={ALLOWED_AVATAR_MIME_TYPES.join(',')}
              onChange={handleFileChange}
              aria-label="Upload profile picture"
              style={{ display: 'none' }}
              disabled={busy}
            />
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy || !uploadProfileAvatar}
            >
              {busy ? 'Uploading...' : hasPhoto ? '📷 Change Photo' : '📷 Upload Photo'}
            </button>
            {hasPhoto && (
              <button
                type="button"
                className="btn-danger btn-sm"
                onClick={handleRemove}
                disabled={busy || !removeProfileAvatar}
              >
                Remove
              </button>
            )}
          </div>
          {!compact && (
            <span className="form-hint">JPEG, PNG, WebP, or GIF (max 5 MB, private to your circle).</span>
          )}
        </div>
      </div>

      {error && (
        <div className="error-alert" role="alert" style={{ padding: '0.45rem 0.7rem', fontSize: '0.8rem' }}>
          <span>⚠️ {error}</span>
        </div>
      )}
      {success && (
        <span className="save-success-msg" role="status" style={{ fontSize: '0.8rem' }}>
          ✓ {success}
        </span>
      )}
    </div>
  );
};

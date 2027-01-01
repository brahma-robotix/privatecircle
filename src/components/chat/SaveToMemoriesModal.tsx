import React, { useState } from 'react';
import { Attachment, MemoryItem } from '../../types';
import { useApp } from '../../context/AppContext';

interface SaveToMemoriesModalProps {
  attachment: Attachment;
  defaultCaption?: string;
  onClose: () => void;
  onSaved?: (visibility: NonNullable<MemoryItem['visibility']>) => void;
}

export const SaveToMemoriesModal: React.FC<SaveToMemoriesModalProps> = ({
  attachment,
  defaultCaption = '',
  onClose,
  onSaved,
}) => {
  const { currentUser, conversations, addMemory } = useApp();

  // Always default to Private (Only Me) and album All — explicit opt-in required to share.
  const [title, setTitle] = useState(attachment.name || 'Saved Memory');
  const [caption, setCaption] = useState(defaultCaption);
  const [album, setAlbum] = useState<MemoryItem['album']>('All');
  const [visibility, setVisibility] = useState<NonNullable<MemoryItem['visibility']>>('private');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  if (!currentUser || (attachment.type !== 'image' && attachment.type !== 'video')) {
    return null;
  }

  const groupConversations = conversations.filter((c) => c.type === 'group');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setError(null);

    if (visibility === 'group' && !selectedGroupId) {
      setError('Please select a specific group conversation before sharing with a group.');
      return;
    }

    setIsSaving(true);
    try {
      const result = await addMemory({
        type: attachment.type as 'image' | 'video',
        url: attachment.url,
        filePath: attachment.filePath,
        title: title.trim() || undefined,
        caption: caption.trim() || attachment.name || 'Saved memory',
        album,
        visibility,
        sharedConversationId: visibility === 'group' ? selectedGroupId : undefined,
        uploadedBy: currentUser.id,
        uploaderName: currentUser.name,
        durationSeconds: attachment.durationSeconds,
        reactions: {},
        comments: [],
      } as Omit<MemoryItem, 'id' | 'date'> & { filePath?: string });

      if (result.error || !result.memory) {
        setHasFailed(true);
        setError(
          `Could not save memory: ${result.error || 'Database did not confirm the save.'} Please try again.`
        );
        return;
      }

      setHasFailed(false);
      onSaved?.(visibility);
      onClose();
    } catch (err: any) {
      setHasFailed(true);
      setError(`Could not save memory: ${err?.message || 'Unexpected error.'} Please try again.`);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={isSaving ? undefined : onClose}>
      <div
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Save to Memories"
      >
        <div className="modal-header">
          <div>
            <h3>📸 Save to Memories</h3>
            <span className="modal-subtitle">
              Choose who can view this memory. Chat attachments are never saved automatically.
            </span>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            disabled={isSaving}
            aria-label="Close save to memories dialog"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="modal-body">
          {error && (
            <div className="error-alert" role="alert" style={{ marginBottom: '0.75rem' }}>
              <span>⚠️ {error}</span>
            </div>
          )}

          <div className="form-group">
            <label htmlFor="save-mem-title">Title</label>
            <input
              id="save-mem-title"
              type="text"
              className="text-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label htmlFor="save-mem-caption">Caption / Notes</label>
            <textarea
              id="save-mem-caption"
              className="rel-textarea"
              rows={2}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label htmlFor="save-mem-album">Album</label>
            <select
              id="save-mem-album"
              className="text-input"
              value={album}
              onChange={(e) => setAlbum(e.target.value as MemoryItem['album'])}
            >
              <option value="All">All</option>
              <option value="Trips & Dates">Trips &amp; Dates</option>
              <option value="Favorites">Favorites</option>
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="save-mem-visibility">Who can see this memory?</label>
            <select
              id="save-mem-visibility"
              className="text-input"
              value={visibility}
              onChange={(e) => {
                const next = e.target.value as NonNullable<MemoryItem['visibility']>;
                setVisibility(next);
                if (next !== 'group') setSelectedGroupId('');
                setError(null);
              }}
            >
              <option value="private">🔒 Private (Only Me)</option>
              <option value="partner">❤️ Partner Only (Connected Couple)</option>
              <option value="circle">👥 Trusted Contacts (All Accepted)</option>
              <option value="group">👪 Specific Group Conversation</option>
            </select>
          </div>

          {visibility === 'group' && (
            <div className="form-group">
              <label htmlFor="save-mem-group">Select Group Conversation *</label>
              <select
                id="save-mem-group"
                className="text-input"
                value={selectedGroupId}
                onChange={(e) => {
                  setSelectedGroupId(e.target.value);
                  setError(null);
                }}
                required
              >
                <option value="">Choose a group...</option>
                {groupConversations.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              {groupConversations.length === 0 && (
                <span className="field-hint">
                  You are not currently in any group conversations. Choose Private instead.
                </span>
              )}
            </div>
          )}

          <div className="modal-footer" style={{ paddingLeft: 0, paddingRight: 0, paddingBottom: 0 }}>
            <button type="button" className="btn-secondary" onClick={onClose} disabled={isSaving}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={isSaving || (visibility === 'group' && !selectedGroupId)}
            >
              {isSaving ? 'Saving...' : hasFailed ? 'Retry Save' : 'Save to Memories'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

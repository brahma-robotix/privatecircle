import { ACKNOWLEDGEMENT, touchStatus } from '../../services/loveTouch';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Attachment, Message, User } from '../../types';
import { useApp } from '../../context/AppContext';
import { MediaStorageService, ATTACHMENT_SIGNED_URL_TTL_SECONDS } from '../../services/mediaStorageService';
import { VoiceNotePlayer } from './VoiceNotePlayer';
import { SaveToMemoriesModal } from './SaveToMemoriesModal';
import { Avatar } from '../common/Avatar';

const RENEW_BEFORE_EXPIRY_MS = 30_000;

const AttachmentMedia: React.FC<{ att: Attachment; isMine: boolean }> = ({ att, isMine }) => {
  const [resolvedUrl, setResolvedUrl] = useState(att.url);
  const [expiresAt, setExpiresAt] = useState<number | undefined>(att.signedUrlExpiresAt);
  const [unavailable, setUnavailable] = useState(false);
  const retriedRef = useRef(false);

  useEffect(() => {
    setResolvedUrl(att.url);
    setExpiresAt(att.signedUrlExpiresAt);
    setUnavailable(!att.url && !att.filePath);
    retriedRef.current = false;
  }, [att.url, att.signedUrlExpiresAt, att.filePath]);

  const renewSignedUrl = useCallback(async () => {
    if (!att.filePath) {
      setUnavailable(true);
      return;
    }
    const freshUrl = await MediaStorageService.getSignedUrl(
      att.filePath,
      ATTACHMENT_SIGNED_URL_TTL_SECONDS
    );
    if (!freshUrl) {
      setUnavailable(true);
      return;
    }
    setUnavailable(false);
    setResolvedUrl(freshUrl);
    setExpiresAt(Date.now() + ATTACHMENT_SIGNED_URL_TTL_SECONDS * 1000);
  }, [att.filePath]);

  useEffect(() => {
    if (!att.filePath || !expiresAt) return;
    const delayMs = Math.max(5_000, expiresAt - Date.now() - RENEW_BEFORE_EXPIRY_MS);
    const timer = window.setTimeout(() => {
      void renewSignedUrl();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [att.filePath, expiresAt, renewSignedUrl]);

  const handleMediaError = () => {
    if (att.filePath && !retriedRef.current) {
      retriedRef.current = true;
      void renewSignedUrl();
      return;
    }
    setUnavailable(true);
  };

  if (unavailable || !resolvedUrl) {
    return (
      <div className="bubble-attachment-unavailable" role="status">
        <span>🔒 Attachment unavailable or expired</span>
      </div>
    );
  }

  if (att.type === 'audio') {
    return (
      <VoiceNotePlayer
        url={resolvedUrl}
        durationSeconds={att.durationSeconds}
        waveform={att.waveform}
        isMine={isMine}
      />
    );
  }

  if (att.type === 'image') {
    return (
      <>
        <img
          src={resolvedUrl}
          alt={att.name}
          className="bubble-attachment-img"
          loading="lazy"
          onError={handleMediaError}
        />
        <span className="bubble-attachment-label">📸 Photo</span>
      </>
    );
  }

  return (
    <>
      <video
        src={resolvedUrl}
        controls
        className="bubble-attachment-video"
        onError={handleMediaError}
      />
      <span className="bubble-attachment-label">🎬 Short Video (&lt;60s)</span>
    </>
  );
};

interface MessageBubbleProps {
  message: Message;
  isMine: boolean;
  sender?: User;
  partnerId?: string;
}

const COMMON_EMOJIS = ['❤️', '👍', '😂', '🔥', '🥰', '✨'];

export const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  isMine,
  sender,
  partnerId,
}) => {
  const {
    currentUser,
    toggleReaction,
    editMessage,
    deleteMessage,
    translateMessage,
    setReplyingToMessage,
    activeConversationId,
  } = useApp();

  const touch = currentUser && message.conversationId === activeConversationId
    ? touchStatus(message, currentUser.id, partnerId) : null;
  const [showActions, setShowActions] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(message.text);
  const [savingAttachment, setSavingAttachment] = useState<Attachment | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const senderColor = sender ? sender.avatarBg : '#6b7280';
  const senderDisplayName = sender ? sender.name : 'Unknown User';

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversationId || !editText.trim()) return;
    editMessage(activeConversationId, message.id, editText);
    setIsEditing(false);
  };

  const handleToggleReaction = (emoji: string) => {
    if (!activeConversationId) return;
    toggleReaction(activeConversationId, message.id, emoji);
    setShowPicker(false);
  };

  const handleTranslate = () => {
    if (!activeConversationId) return;
    translateMessage(activeConversationId, message.id);
  };

  return (
    <div className={`message-row ${isMine ? 'mine' : 'theirs'}`}>
      {!isMine && (
        <div title={senderDisplayName}>
          <Avatar
            name={senderDisplayName}
            avatarBg={senderColor}
            avatarUrl={sender?.avatarUrl}
            className="message-avatar"
          />
        </div>
      )}

      <div className="message-content-wrapper">
        {!isMine && (
          <span className="message-sender-name">{senderDisplayName}</span>
        )}

        <div className={`message-bubble ${isMine ? 'bubble-mine' : 'bubble-theirs'}`}>
          {/* Quoted Reply Preview */}
          {message.replyTo && (
            <div className="bubble-reply-quote">
              <span className="reply-quote-sender">Replying to {message.replyTo.senderName}:</span>
              <p className="reply-quote-text">"{message.replyTo.textSnippet}"</p>
            </div>
          )}

          {/* Attachments */}
          {message.attachments && message.attachments.length > 0 && (
            <div className="bubble-attachments-container">
              {message.attachments.map((att) => (
                <div key={att.id} className="bubble-attachment-item">
                  <AttachmentMedia att={att} isMine={isMine} />
                  {isMine && (att.type === 'image' || att.type === 'video') && (
                    <button
                      type="button"
                      className="btn-link btn-sm"
                      onClick={() => setSavingAttachment(att)}
                      aria-label={`Save ${att.name} to Memories`}
                      style={{ marginTop: '4px', display: 'inline-block' }}
                    >
                      Save to Memories
                    </button>
                  )}
                </div>
              ))}
              {savedNotice && (
                <span className="save-success-msg" role="status" style={{ fontSize: '0.75rem' }}>
                  {savedNotice}
                </span>
              )}
            </div>
          )}

          {/* Message Text or Inline Edit Form */}
          {isEditing ? (
            <form onSubmit={handleSaveEdit} className="bubble-edit-form">
              <input
                type="text"
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                className="bubble-edit-input"
                autoFocus
              />
              <div className="bubble-edit-actions">
                <button type="submit" className="btn-edit-save">Save</button>
                <button
                  type="button"
                  className="btn-edit-cancel"
                  onClick={() => setIsEditing(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              {message.text && (
                <p className="message-text">
                  {message.text}
                  {message.isEdited && <span className="message-edited-tag"> (edited)</span>}
                </p>
              )}

              {/* Translation Display */}
              {message.translatedText && (
                <div className="message-translated-box">
                  <div className="translation-header">
                    <span className="translation-badge">🌐 Translation</span>
                  </div>
                  <p className="translation-text">{message.translatedText}</p>
                </div>
              )}
            </>
          )}

          {touch && <div className="pc-touch" role="status">
            {touch === 'waiting' && 'Waiting for a heart'}
            {touch === 'acknowledged' && 'Your partner reacted with a heart'}
            {touch === 'responded' && 'You reacted with a heart'}
            {touch === 'received' && <button onClick={() => handleToggleReaction(ACKNOWLEDGEMENT)}>
              Respond with a heart
            </button>}
          </div>}
          <div className="bubble-bottom-row">
            <span className="message-time">{message.timestamp}</span>

            {/* Quick Action Buttons */}
            <button type="button" className="pc-show-actions" aria-label="Message actions"
              aria-expanded={showActions} onClick={() => setShowActions(!showActions)}>•••</button>
            <div className={showActions ? 'bubble-micro-actions pc-shown' : 'bubble-micro-actions'}>
              <button
                type="button"
                className="micro-action-btn"
                onClick={() => setShowPicker(!showPicker)}
                title="Add Reaction"
                aria-label="Add reaction"
              >
                😊
              </button>

              <button
                type="button"
                className="micro-action-btn"
                onClick={() => setReplyingToMessage(message)}
                title="Reply to message"
                aria-label="Reply to message"
              >
                ↩️
              </button>

              {message.text && (
                <button
                  type="button"
                  className="micro-action-btn"
                  onClick={handleTranslate}
                  title={message.translatedText ? 'Hide translation' : 'Translate message'}
                  aria-label="Translate message"
                >
                  🌐
                </button>
              )}

              {isMine && !isEditing && (
                <>
                  <button
                    type="button"
                    className="micro-action-btn"
                    onClick={() => setIsEditing(true)}
                    title="Edit message"
                    aria-label="Edit message"
                  >
                    ✏️
                  </button>
                  <button
                    type="button"
                    className="micro-action-btn delete-btn"
                    onClick={() => activeConversationId && deleteMessage(activeConversationId, message.id)}
                    title="Delete message"
                    aria-label="Delete message"
                  >
                    🗑️
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Emoji Picker Popover */}
          {showPicker && (
            <div className="emoji-picker-popover">
              {COMMON_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  className="emoji-picker-btn"
                  onClick={() => handleToggleReaction(emoji)}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Reaction Chips Display */}
        {message.reactions && Object.keys(message.reactions).length > 0 && (
          <div className="message-reactions-row">
            {Object.entries(message.reactions).map(([emoji, userIds]) => {
              const hasReacted = currentUser ? userIds.includes(currentUser.id) : false;
              return (
                <button
                  key={emoji}
                  className={`reaction-chip ${hasReacted ? 'active' : ''}`}
                  onClick={() => handleToggleReaction(emoji)}
                  title={`${userIds.length} reaction${userIds.length > 1 ? 's' : ''}`}
                >
                  <span>{emoji}</span>
                  <span className="reaction-count">{userIds.length}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {savingAttachment && (
        <SaveToMemoriesModal
          attachment={savingAttachment}
          defaultCaption={message.text}
          onClose={() => setSavingAttachment(null)}
          onSaved={(vis) => {
            setSavedNotice(`Saved to Memories (${vis === 'private' ? 'Private' : vis}).`);
            window.setTimeout(() => setSavedNotice(null), 3500);
          }}
        />
      )}
    </div>
  );
};

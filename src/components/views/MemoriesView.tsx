import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useApp } from '../../context/AppContext';
import { Attachment, MemoryItem } from '../../types';
import { MediaStorageService } from '../../services/mediaStorageService';

type AlbumFilter = 'All' | 'Paris Moments' | 'Trips & Dates' | 'Favorites';
type ViewMode = 'timeline' | 'grid';
type SavePhase = 'idle' | 'uploading' | 'saving';

const MAX_IMAGE_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_VIDEO_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_VIDEO_DURATION_SECONDS = 60;

export const MemoriesView: React.FC = () => {
  const {
    memories,
    conversations,
    addMemory,
    deleteMemory,
    toggleMemoryReaction,
    addMemoryComment,
    currentUser,
    users,
    authMode,
  } = useApp();

  const [activeAlbum, setActiveAlbum] = useState<AlbumFilter>('All');
  const [viewMode, setViewMode] = useState<ViewMode>('timeline');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMemory, setSelectedMemory] = useState<MemoryItem | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);

  // Upload Modal State (privacy-first defaults: Private (Only Me), album All, no pre-tags)
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [formTitle, setFormTitle] = useState('');
  const [formCaption, setFormCaption] = useState('');
  const [formMediaType, setFormMediaType] = useState<'image' | 'video'>('image');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [uploadedAttachment, setUploadedAttachment] = useState<(Attachment & { filePath?: string }) | null>(null);
  const [isReadingMetadata, setIsReadingMetadata] = useState(false);
  const [formAlbum, setFormAlbum] = useState<MemoryItem['album']>('All');
  const [formLocation, setFormLocation] = useState('');
  const [detectedVideoDuration, setDetectedVideoDuration] = useState<number | null>(null);
  const [videoMetadataError, setVideoMetadataError] = useState<string | null>(null);
  const [formVisibility, setFormVisibility] = useState<MemoryItem['visibility']>('private');
  const [formGroupId, setFormGroupId] = useState<string>('');
  const [formTaggedPeople, setFormTaggedPeople] = useState<string[]>([]);
  const [savePhase, setSavePhase] = useState<SavePhase>('idle');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [hasFailedSave, setHasFailedSave] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrlRef = useRef<string | null>(null);
  const uploadedAttachmentRef = useRef<(Attachment & { filePath?: string }) | null>(null);
  const savePhaseRef = useRef<SavePhase>('idle');
  const authModeRef = useRef(authMode);
  const isMountedRef = useRef(true);

  // New Comment Input in Lightbox
  const [commentInput, setCommentInput] = useState('');

  useEffect(() => {
    previewUrlRef.current = previewUrl;
  }, [previewUrl]);

  useEffect(() => {
    uploadedAttachmentRef.current = uploadedAttachment;
  }, [uploadedAttachment]);

  useEffect(() => {
    savePhaseRef.current = savePhase;
  }, [savePhase]);

  useEffect(() => {
    authModeRef.current = authMode;
  }, [authMode]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (previewUrlRef.current && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      // Never delete an uploaded file while its database save or upload is still in flight.
      if (
        authModeRef.current === 'supabase' &&
        savePhaseRef.current === 'idle' &&
        uploadedAttachmentRef.current?.filePath
      ) {
        MediaStorageService.deleteAttachment(uploadedAttachmentRef.current.filePath).catch(() => {});
      }
    };
  }, []);

  if (!currentUser) return null;

  // Filter memories by album and search query
  const filteredMemories = useMemo(() => {
    return memories.filter((item) => {
      if (activeAlbum !== 'All' && item.album !== activeAlbum) return false;
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        const matchTitle = item.title?.toLowerCase().includes(q);
        const matchCaption = item.caption.toLowerCase().includes(q);
        const matchLocation = item.locationLabel?.toLowerCase().includes(q);
        const matchUploader = item.uploaderName.toLowerCase().includes(q);
        if (!matchTitle && !matchCaption && !matchLocation && !matchUploader) return false;
      }
      return true;
    });
  }, [memories, activeAlbum, searchQuery]);

  // Group memories by Month / Period for Timeline View
  const timelineGroups = useMemo(() => {
    const groups: Record<string, MemoryItem[]> = {};

    filteredMemories.forEach((mem) => {
      // Extract period string like "September 2026", "August 2026", or use "Recent"
      let groupKey = 'Recent Moments';
      if (mem.date.includes('2026')) {
        const parts = mem.date.split(',');
        if (parts[0]) {
          const monthPart = parts[0].trim().split(' ')[0];
          groupKey = `${monthPart} 2026`;
        }
      }

      if (!groups[groupKey]) {
        groups[groupKey] = [];
      }
      groups[groupKey].push(mem);
    });

    return groups;
  }, [filteredMemories]);

  // Keep selectedMemory fresh if state updates
  const activeSelectedMemory = selectedMemory
    ? memories.find((m) => m.id === selectedMemory.id) || selectedMemory
    : null;

  const groupConversations = (conversations || []).filter((c) => c.type === 'group');
  const taggableMembers = users.filter((u) => u.status === 'active');

  const cleanupOrphanUpload = (attachment: (Attachment & { filePath?: string }) | null) => {
    if (authModeRef.current === 'supabase' && attachment?.filePath) {
      MediaStorageService.deleteAttachment(attachment.filePath).catch((err) => {
        console.warn('[MemoriesView] Failed to clean up unused upload:', err);
      });
    }
  };

  const revokePreview = (url: string | null) => {
    if (url && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  };

  const resetFileSelection = (discardRemoteUpload = true) => {
    if (discardRemoteUpload && savePhaseRef.current === 'idle' && uploadedAttachment) {
      cleanupOrphanUpload(uploadedAttachment);
    }
    setUploadedAttachment(null);
    uploadedAttachmentRef.current = null;
    revokePreview(previewUrl);
    setPreviewUrl(null);
    previewUrlRef.current = null;
    setSelectedFile(null);
    setDetectedVideoDuration(null);
    setVideoMetadataError(null);
    setIsReadingMetadata(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleOpenUploadModal = () => {
    resetFileSelection(true);
    setFormTitle('');
    setFormCaption('');
    setFormMediaType('image');
    setFormAlbum('All');
    setFormLocation('');
    setDetectedVideoDuration(null);
    setVideoMetadataError(null);
    setFormVisibility('private');
    setFormGroupId('');
    setFormTaggedPeople([]);
    savePhaseRef.current = 'idle';
    setSavePhase('idle');
    setUploadError(null);
    setHasFailedSave(false);
    setShowUploadModal(true);
  };

  const handleCloseUploadModal = (discardRemoteUpload = true) => {
    if (savePhaseRef.current !== 'idle') return;
    resetFileSelection(discardRemoteUpload);
    setUploadError(null);
    setHasFailedSave(false);
    setShowUploadModal(false);
  };

  const handleVideoMetadataLoaded = (duration: number) => {
    setIsReadingMetadata(false);
    if (!Number.isFinite(duration) || duration <= 0) {
      setDetectedVideoDuration(null);
      const msg = 'Could not verify video duration. Choose a readable video up to 60 seconds long.';
      setVideoMetadataError(msg);
      setUploadError(msg);
      return;
    }
    const rounded = Math.ceil(duration);
    setDetectedVideoDuration(rounded);
    if (duration > MAX_VIDEO_DURATION_SECONDS) {
      const msg = `Video duration is ${Math.round(duration)} seconds. Choose a readable video up to 60 seconds long.`;
      setVideoMetadataError(msg);
      setUploadError(msg);
    } else {
      setVideoMetadataError(null);
    }
  };

  const handleVideoMetadataError = () => {
    setIsReadingMetadata(false);
    setDetectedVideoDuration(null);
    const msg = 'Could not read video duration from file metadata. Choose a readable video up to 60 seconds long.';
    setVideoMetadataError(msg);
    setUploadError(msg);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadError(null);
    setVideoMetadataError(null);
    setDetectedVideoDuration(null);
    setHasFailedSave(false);

    if (uploadedAttachment && savePhaseRef.current === 'idle') {
      cleanupOrphanUpload(uploadedAttachment);
      setUploadedAttachment(null);
      uploadedAttachmentRef.current = null;
    }

    const isSvg = file.type.toLowerCase() === 'image/svg+xml' || /\.svg$/i.test(file.name);
    const isImage = file.type.startsWith('image/') && !isSvg;
    const isVideo = file.type.startsWith('video/');

    if (!isImage && !isVideo) {
      resetFileSelection(false);
      setUploadError(
        isSvg
          ? 'SVG files are not allowed for security reasons. Please select a JPG, PNG, WebP, GIF photo or MP4/WebM video.'
          : 'Unsupported file format. Please select a photo (JPG, PNG, WebP, GIF) or video (MP4, WebM, MOV).'
      );
      return;
    }

    const maxBytes = isVideo ? MAX_VIDEO_SIZE_BYTES : MAX_IMAGE_SIZE_BYTES;
    if (file.size > maxBytes) {
      resetFileSelection(false);
      setUploadError(
        `File is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is ${isVideo ? '50 MB for videos' : '20 MB for photos'}.`
      );
      return;
    }

    if (previewUrl) {
      revokePreview(previewUrl);
    }

    const objectUrl = URL.createObjectURL(file);
    setSelectedFile(file);
    setPreviewUrl(objectUrl);
    previewUrlRef.current = objectUrl;
    setFormMediaType(isVideo ? 'video' : 'image');
    // Video metadata is read directly from the rendered preview <video> element.
    setIsReadingMetadata(isVideo);
  };

  const handleTagToggle = (personName: string) => {
    setFormTaggedPeople((prev) =>
      prev.includes(personName) ? prev.filter((p) => p !== personName) : [...prev, personName]
    );
  };

  const handleStartUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savePhaseRef.current !== 'idle' || isReadingMetadata) return;

    if (currentUser.status === 'suspended') {
      setUploadError('Your account is suspended and cannot upload memories.');
      return;
    }

    if (!selectedFile) {
      setUploadError('Please select a photo or video file from your device before saving.');
      return;
    }

    if (!formCaption.trim() && !formTitle.trim()) {
      setUploadError('Please provide a title or caption for this memory.');
      return;
    }

    // Enforce video duration strictly from actual file metadata (never manual input).
    let verifiedDurationSeconds: number | undefined;
    if (formMediaType === 'video') {
      if (
        detectedVideoDuration === null ||
        !Number.isFinite(detectedVideoDuration) ||
        detectedVideoDuration <= 0 ||
        detectedVideoDuration > MAX_VIDEO_DURATION_SECONDS ||
        videoMetadataError
      ) {
        setUploadError(
          videoMetadataError || 'Choose a readable video up to 60 seconds long.'
        );
        return;
      }
      verifiedDurationSeconds = Math.ceil(detectedVideoDuration);
    }

    if (formVisibility === 'group' && !formGroupId) {
      setUploadError('Please select a specific group conversation before sharing with a group.');
      return;
    }

    setUploadError(null);
    let activeAttachment = uploadedAttachment;

    try {
      if (!activeAttachment) {
        savePhaseRef.current = 'uploading';
        setSavePhase('uploading');
        const uploadRes = await MediaStorageService.uploadAttachment(selectedFile, formMediaType, {
          filename: selectedFile.name,
          userId: currentUser.id,
          durationSeconds: verifiedDurationSeconds,
        });

        if (uploadRes.error || !uploadRes.attachment) {
          if (isMountedRef.current) {
            setHasFailedSave(true);
            setUploadError(
              `Upload failed: ${uploadRes.error || 'Could not upload file to private storage.'} Please check your connection and permissions, then retry.`
            );
          }
          return;
        }

        if (authModeRef.current === 'supabase' && !uploadRes.attachment.filePath) {
          if (isMountedRef.current) {
            setHasFailedSave(true);
            setUploadError(
              'Upload failed: private storage did not return a valid file path. Please retry.'
            );
          }
          return;
        }

        activeAttachment = uploadRes.attachment;
        uploadedAttachmentRef.current = activeAttachment;
        if (isMountedRef.current) {
          setUploadedAttachment(activeAttachment);
        } else {
          // Component unmounted while upload was in flight; never start an orphaned DB save.
          cleanupOrphanUpload(activeAttachment);
          uploadedAttachmentRef.current = null;
          return;
        }
      }

      savePhaseRef.current = 'saving';
      setSavePhase('saving');
      const saveRes = await addMemory({
        type: formMediaType,
        url: activeAttachment.url,
        filePath: activeAttachment.filePath,
        title: formTitle.trim() || 'Private Memory',
        caption: formCaption.trim() || formTitle.trim() || selectedFile.name,
        locationLabel: formLocation.trim() || undefined,
        peopleIncluded: formTaggedPeople.length > 0 ? formTaggedPeople : undefined,
        visibility: formVisibility || 'private',
        sharedConversationId: formVisibility === 'group' ? formGroupId : undefined,
        uploadedBy: currentUser.id,
        uploaderName: currentUser.name,
        album: formAlbum,
        durationSeconds: verifiedDurationSeconds,
        reactions: {},
        comments: [],
      });

      if (saveRes.error || !saveRes.memory) {
        if (!isMountedRef.current) {
          // DB save finished with failure after unmount — now safe to remove the orphan file.
          cleanupOrphanUpload(activeAttachment);
          uploadedAttachmentRef.current = null;
          return;
        }
        setHasFailedSave(true);
        const keptNote = activeAttachment.filePath
          ? ' Your uploaded file is kept ready so you can retry without re-uploading.'
          : '';
        setUploadError(
          `Could not save memory to database: ${saveRes.error || 'Database did not confirm the save.'}${keptNote}`
        );
        return;
      }

      const savedVisibility = saveRes.memory.visibility || 'private';
      const visLabel =
        savedVisibility === 'private'
          ? 'Private (Only Me)'
          : savedVisibility === 'partner'
            ? 'Partner Only'
            : savedVisibility === 'circle'
              ? 'Trusted Contacts'
              : 'Group';

      uploadedAttachmentRef.current = null;
      if (isMountedRef.current) {
        setHasFailedSave(false);
        setUploadedAttachment(null);
        resetFileSelection(false);
        setShowUploadModal(false);
        setVaultNotice(`Memory saved to Vault (${visLabel}).`);
      }
    } catch (err: any) {
      if (!isMountedRef.current) {
        cleanupOrphanUpload(activeAttachment);
        uploadedAttachmentRef.current = null;
        return;
      }
      setHasFailedSave(true);
      setUploadError(
        `Save failed: ${err?.message || 'An unexpected error occurred.'} Please retry.`
      );
    } finally {
      savePhaseRef.current = 'idle';
      if (isMountedRef.current) {
        setSavePhase('idle');
      }
    }
  };

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentInput.trim() || !activeSelectedMemory) return;
    addMemoryComment(activeSelectedMemory.id, commentInput);
    setCommentInput('');
  };

  const emojisList = ['❤️', '🥰', '✨', '🔥', '🥺'];

  return (
    <div className="view-container memories-view">
      {/* Header Bar */}
      <div className="view-header-block">
        <div className="view-title-group">
          <div className="memories-title-badge">
            <span className="vault-icon">📸</span>
            <h2>Shared Memories & Media Vault</h2>
          </div>
          <p className="view-description">
            A private chronological milestone trail and media archive (&lt;60s video limit) strictly for your inner circle.
          </p>
        </div>

        <div className="memories-header-actions">
          {/* Mode Switcher */}
          <div className="view-mode-toggle" role="group" aria-label="View Mode">
            <button
              className={`mode-btn ${viewMode === 'timeline' ? 'active' : ''}`}
              onClick={() => setViewMode('timeline')}
              aria-label="Timeline View"
            >
              📅 Timeline
            </button>
            <button
              className={`mode-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => setViewMode('grid')}
              aria-label="Grid View"
            >
              ⊞ Grid
            </button>
          </div>

          <button
            className="btn-primary add-memory-btn"
            onClick={handleOpenUploadModal}
            aria-label="Add Memory to Vault"
          >
            + Add Memory
          </button>
        </div>
      </div>

      {/* Privacy Guarantee Notice */}
      <div className="memories-privacy-banner">
        <span className="shield-icon">🛡️</span>
        <div>
          <strong>Privacy Assured:</strong> Media is encrypted in transit and stored with explicit manual location labels only. No EXIF scraping or background location metadata is extracted.
        </div>
      </div>

      {vaultNotice && (
        <div className="save-success-msg" role="status" style={{ marginBottom: '1rem' }}>
          <span>✅ {vaultNotice}</span>
          <button
            type="button"
            className="btn-link btn-sm"
            onClick={() => setVaultNotice(null)}
            style={{ marginLeft: '0.75rem' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="album-filters-bar">
        <div className="album-tabs-group">
          {(['All', 'Paris Moments', 'Trips & Dates', 'Favorites'] as AlbumFilter[]).map(
            (album) => (
              <button
                key={album}
                className={`album-tab-btn ${activeAlbum === album ? 'active' : ''}`}
                onClick={() => setActiveAlbum(album)}
                aria-label={`Filter album ${album}`}
              >
                {album}
                <span className="album-count">
                  {album === 'All'
                    ? memories.length
                    : memories.filter((m) => m.album === album).length}
                </span>
              </button>
            )
          )}
        </div>

        <input
          type="text"
          className="memory-search-input"
          placeholder="Search by title, location, or notes..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label="Search memories"
        />
      </div>

      {/* Empty State */}
      {filteredMemories.length === 0 && (
        <div className="empty-gallery">
          <span className="empty-gallery-icon">📸</span>
          <h3>No media matching your selection</h3>
          <p>Photos and videos you post or upload appear here in your private timeline.</p>
          <button className="btn-primary btn-sm" onClick={handleOpenUploadModal}>
            Upload Memory
          </button>
        </div>
      )}

      {/* MODE 1: TIMELINE VIEW */}
      {viewMode === 'timeline' && filteredMemories.length > 0 && (
        <div className="memory-timeline-container" aria-label="Memory Timeline">
          {Object.entries(timelineGroups).map(([period, items]) => (
            <div key={period} className="timeline-period-block">
              <div className="timeline-period-header">
                <span className="period-pin">📌</span>
                <h3 className="period-title">{period}</h3>
                <span className="period-count">{items.length} {items.length === 1 ? 'memory' : 'memories'}</span>
              </div>

              <div className="timeline-trail">
                {items.map((item) => {
                  const isOwner = item.uploadedBy === currentUser.id;
                  const totalComments = item.comments?.length || 0;

                  return (
                    <article key={item.id} className="timeline-card">
                      <div className="timeline-marker" />

                      <div className="timeline-card-content">
                        {/* Header metadata */}
                        <div className="timeline-card-header">
                          <div className="timeline-author-info">
                            <span className="timeline-author-name">{item.uploaderName}</span>
                            <span className="timeline-date">• {item.date}</span>
                            {item.locationLabel && (
                              <span className="timeline-location-badge">
                                📍 {item.locationLabel}
                              </span>
                            )}
                          </div>

                          <div className="timeline-tags-row">
                            <span className="timeline-album-tag">{item.album}</span>
                            <span className="timeline-visibility-tag">
                              {item.visibility === 'partner' && '❤️ Partner Only'}
                              {item.visibility === 'circle' && '👥 Trusted Contacts'}
                              {item.visibility === 'group' && '👪 Group'}
                              {(!item.visibility || item.visibility === 'private') && '🔒 Private'}
                            </span>
                          </div>
                        </div>

                        {/* Title & Caption */}
                        {item.title && <h4 className="timeline-card-title">{item.title}</h4>}
                        <p className="timeline-card-caption">{item.caption}</p>

                        {/* Media Visual Frame */}
                        <div
                          className="timeline-media-frame"
                          onClick={() => setSelectedMemory(item)}
                          role="button"
                          tabIndex={0}
                          aria-label={`View ${item.title || item.caption}`}
                        >
                          {item.type === 'image' ? (
                            <img
                              src={item.url}
                              alt={item.caption}
                              className="timeline-img"
                              loading="lazy"
                            />
                          ) : (
                            <div className="video-thumb-container">
                              <video src={item.url} className="timeline-video-preview" />
                              <span className="video-play-indicator">▶</span>
                              {item.durationSeconds && (
                                <span className="video-duration-pill">{item.durationSeconds}s</span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* People Tagged */}
                        {item.peopleIncluded && item.peopleIncluded.length > 0 && (
                          <div className="timeline-people-row">
                            <span className="with-label">With:</span>
                            {item.peopleIncluded.map((person) => (
                              <span key={person} className="person-pill">
                                👤 {person}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Interactive Reactions & Comment Row */}
                        <div className="timeline-card-footer">
                          <div className="reactions-cluster">
                            {emojisList.map((emoji) => {
                              const reactors = item.reactions?.[emoji] || [];
                              const hasReacted = reactors.includes(currentUser.id);
                              return (
                                <button
                                  key={emoji}
                                  className={`btn-reaction ${hasReacted ? 'active' : ''}`}
                                  onClick={() => toggleMemoryReaction(item.id, emoji)}
                                  aria-label={`React with ${emoji}`}
                                >
                                  <span>{emoji}</span>
                                  {reactors.length > 0 && (
                                    <span className="reaction-num">{reactors.length}</span>
                                  )}
                                </button>
                              );
                            })}
                          </div>

                          <div className="timeline-footer-actions">
                            <button
                              className="btn-link btn-sm comment-count-btn"
                              onClick={() => setSelectedMemory(item)}
                            >
                              💬 {totalComments} {totalComments === 1 ? 'Note' : 'Notes'}
                            </button>
                            {isOwner && (
                              <button
                                className="btn-link btn-danger btn-sm"
                                onClick={() => {
                                  if (window.confirm('Delete this memory from the Vault?')) {
                                    deleteMemory(item.id);
                                  }
                                }}
                                aria-label="Delete memory"
                              >
                                🗑️
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* MODE 2: GRID VIEW */}
      {viewMode === 'grid' && filteredMemories.length > 0 && (
        <div className="memories-grid" aria-label="Memories Grid">
          {filteredMemories.map((item) => (
            <div
              key={item.id}
              className="memory-grid-item"
              onClick={() => setSelectedMemory(item)}
              role="button"
              tabIndex={0}
              aria-label={item.title || item.caption}
            >
              {item.type === 'image' ? (
                <img
                  src={item.url}
                  alt={item.caption}
                  className="memory-grid-thumb"
                  loading="lazy"
                />
              ) : (
                <div className="video-thumb-container">
                  <video src={item.url} className="memory-grid-thumb" />
                  <span className="video-play-indicator">▶</span>
                  {item.durationSeconds && (
                    <span className="video-duration-pill">{item.durationSeconds}s</span>
                  )}
                </div>
              )}

              <div className="memory-grid-overlay">
                <span className="grid-overlay-caption">{item.title || item.caption}</span>
                <span className="grid-overlay-date">{item.locationLabel || item.date}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* DETAIL LIGHTBOX MODAL WITH NOTES & REACTIONS */}
      {activeSelectedMemory && (
        <div className="lightbox-backdrop" onClick={() => setSelectedMemory(null)} role="dialog" aria-modal="true">
          <div className="lightbox-content upgraded-lightbox" onClick={(e) => e.stopPropagation()}>
            <button
              className="lightbox-close-btn"
              onClick={() => setSelectedMemory(null)}
              aria-label="Close media preview"
            >
              ✕
            </button>

            {/* Media Area */}
            <div className="lightbox-media-wrapper">
              {activeSelectedMemory.type === 'image' ? (
                <img
                  src={activeSelectedMemory.url}
                  alt={activeSelectedMemory.caption}
                  className="lightbox-full-img"
                />
              ) : (
                <video
                  src={activeSelectedMemory.url}
                  controls
                  autoPlay
                  className="lightbox-full-video"
                />
              )}
            </div>

            {/* Sidebar / Bottom Info Panel */}
            <div className="lightbox-sidebar">
              <div className="lightbox-header-info">
                <h3>{activeSelectedMemory.title || activeSelectedMemory.caption}</h3>
                <p className="lightbox-meta-sub">
                  Shared by <strong>{activeSelectedMemory.uploaderName}</strong> • {activeSelectedMemory.date}
                </p>
                {activeSelectedMemory.locationLabel && (
                  <p className="lightbox-location-tag">
                    📍 {activeSelectedMemory.locationLabel}
                  </p>
                )}
                {activeSelectedMemory.title && (
                  <p className="lightbox-caption-text">{activeSelectedMemory.caption}</p>
                )}
              </div>

              {/* Reactions cluster */}
              <div className="lightbox-reactions-block">
                <span className="block-label">Reactions:</span>
                <div className="reactions-cluster">
                  {emojisList.map((emoji) => {
                    const reactors = activeSelectedMemory.reactions?.[emoji] || [];
                    const hasReacted = reactors.includes(currentUser.id);
                    return (
                      <button
                        key={emoji}
                        className={`btn-reaction ${hasReacted ? 'active' : ''}`}
                        onClick={() => toggleMemoryReaction(activeSelectedMemory.id, emoji)}
                      >
                        <span>{emoji}</span>
                        {reactors.length > 0 && (
                          <span className="reaction-num">{reactors.length}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Sweet Notes & Comments List */}
              <div className="lightbox-comments-block">
                <span className="block-label">
                  Sweet Notes & Comments ({activeSelectedMemory.comments?.length || 0})
                </span>

                <div className="comments-scroll-list">
                  {!activeSelectedMemory.comments || activeSelectedMemory.comments.length === 0 ? (
                    <div className="no-comments-msg">
                      <span>No sweet notes yet. Leave one below! ❤️</span>
                    </div>
                  ) : (
                    activeSelectedMemory.comments.map((c) => (
                      <div key={c.id} className="comment-bubble">
                        <div className="comment-header">
                          <span className="comment-author">{c.authorName}</span>
                          <span className="comment-time">{c.timestamp}</span>
                        </div>
                        <p className="comment-text">{c.text}</p>
                      </div>
                    ))
                  )}
                </div>

                {/* Add Comment Form */}
                <form onSubmit={handleAddComment} className="comment-input-form">
                  <input
                    type="text"
                    className="input-field comment-input"
                    placeholder="Leave a sweet memory note..."
                    value={commentInput}
                    onChange={(e) => setCommentInput(e.target.value)}
                  />
                  <button type="submit" className="btn-primary btn-sm">
                    Post
                  </button>
                </form>
              </div>

              <div className="lightbox-bottom-actions">
                <a
                  href={activeSelectedMemory.url}
                  target="_blank"
                  rel="noreferrer"
                  download
                  className="btn-secondary btn-sm"
                >
                  💾 Save Media
                </a>
                {activeSelectedMemory.uploadedBy === currentUser.id && (
                  <button
                    className="btn-danger btn-sm"
                    onClick={() => {
                      if (window.confirm('Delete this memory from the Vault?')) {
                        deleteMemory(activeSelectedMemory.id);
                        setSelectedMemory(null);
                      }
                    }}
                  >
                    Delete Memory
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* UPLOAD MEMORY MODAL */}
      {showUploadModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="upload-title">
          <div className="modal-box memory-upload-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="upload-title">Add Memory to Vault</h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => handleCloseUploadModal(true)}
                disabled={savePhase !== 'idle'}
                aria-label="Close modal"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleStartUpload} className="upload-form">
              {uploadError && (
                <div className="upload-error-alert" role="alert">
                  <span>⚠️ {uploadError}</span>
                </div>
              )}

              <div className="form-group">
                <label htmlFor="mem-file">Photo or Video File *</label>
                <input
                  ref={fileInputRef}
                  id="mem-file"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,video/*"
                  onChange={handleFileChange}
                  disabled={savePhase !== 'idle'}
                  style={{ display: 'none' }}
                />

                {!previewUrl ? (
                  <div
                    className="dropzone-box"
                    role="button"
                    tabIndex={0}
                    onClick={() => savePhase === 'idle' && fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && savePhase === 'idle') {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                  >
                    <span className="dropzone-icon">📷 / 🎥</span>
                    <p className="dropzone-text">
                      Select a photo or short video from your device
                    </p>
                    <span className="dropzone-sub">
                      {authMode === 'supabase'
                        ? 'Uploaded directly to private storage (max 20 MB photo / 50 MB video, ≤ 60s).'
                        : 'Select a real device file for local preview (max 20 MB photo / 50 MB video, ≤ 60s).'}
                    </span>
                  </div>
                ) : (
                  <div className="media-preview-container">
                    <div className="media-preview-box">
                      {formMediaType === 'image' ? (
                        <img
                          src={previewUrl}
                          alt="Selected memory preview"
                          className="media-preview-img"
                        />
                      ) : (
                        <video
                          src={previewUrl}
                          controls
                          preload="metadata"
                          onLoadedMetadata={(e) => handleVideoMetadataLoaded(e.currentTarget.duration)}
                          onError={handleVideoMetadataError}
                          className="media-preview-video"
                          aria-label="Selected memory video preview"
                        />
                      )}
                    </div>
                    <div className="media-file-info">
                      <span className="file-info-badge">
                        {formMediaType === 'image' ? '📸 Photo' : '🎬 Video'}
                      </span>
                      <span className="file-info-name">{selectedFile?.name}</span>
                      {uploadedAttachment?.filePath && (
                        <span className="field-hint">Uploaded to private storage</span>
                      )}
                      <button
                        type="button"
                        className="btn-link btn-change-file"
                        disabled={savePhase !== 'idle'}
                        onClick={() => resetFileSelection(true)}
                      >
                        Choose different file
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="form-group">
                <label htmlFor="mem-title">Memory Title *</label>
                <input
                  id="mem-title"
                  type="text"
                  placeholder="e.g. Weekend Sunset"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  className="input-field"
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="mem-caption">Story / Notes</label>
                <textarea
                  id="mem-caption"
                  rows={2}
                  placeholder="Capture the memory, atmosphere, feeling, or sweet thoughts..."
                  value={formCaption}
                  onChange={(e) => setFormCaption(e.target.value)}
                  className="input-field"
                />
              </div>

              <div className="form-row">
                <div className="form-group flex-1">
                  <label htmlFor="mem-album">Target Album</label>
                  <select
                    id="mem-album"
                    value={formAlbum}
                    onChange={(e) => setFormAlbum(e.target.value as any)}
                    className="input-field"
                  >
                    <option value="All">All</option>
                    <option value="Trips & Dates">Trips &amp; Dates</option>
                    <option value="Favorites">Favorites</option>
                  </select>
                </div>

                <div className="form-group flex-1">
                  <label htmlFor="mem-location">Manual Location Tag (Optional)</label>
                  <input
                    id="mem-location"
                    type="text"
                    placeholder="e.g. Montmartre, Paris"
                    value={formLocation}
                    onChange={(e) => setFormLocation(e.target.value)}
                    className="input-field"
                  />
                </div>
              </div>

              {formMediaType === 'video' && (
                <div className="form-group video-duration-row">
                  <span className="field-hint" role="status">
                    {isReadingMetadata
                      ? 'Reading video duration from file metadata...'
                      : videoMetadataError
                        ? videoMetadataError
                        : detectedVideoDuration !== null
                          ? `Detected video duration: ${detectedVideoDuration}s (max 60s, verified from file metadata).`
                          : 'Video duration is verified directly from file metadata (max 60s).'}
                  </span>
                </div>
              )}

              <div className="form-row">
                <div className="form-group flex-1">
                  <label htmlFor="mem-visibility">Audience Visibility</label>
                  <select
                    id="mem-visibility"
                    value={formVisibility}
                    onChange={(e) => {
                      const next = e.target.value as MemoryItem['visibility'];
                      setFormVisibility(next);
                      if (next !== 'group') setFormGroupId('');
                      setUploadError(null);
                    }}
                    className="input-field"
                  >
                    <option value="private">🔒 Private (Only Me)</option>
                    <option value="partner">❤️ Partner Only</option>
                    <option value="circle">👥 Trusted Contacts (All Accepted)</option>
                    <option value="group">👪 Specific Group Conversation</option>
                  </select>
                </div>

                {formVisibility === 'group' && (
                  <div className="form-group flex-1">
                    <label htmlFor="mem-group">Target Group *</label>
                    <select
                      id="mem-group"
                      value={formGroupId}
                      onChange={(e) => setFormGroupId(e.target.value)}
                      className="input-field"
                      required
                    >
                      <option value="">Choose a group...</option>
                      {groupConversations.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="form-group flex-1">
                  <label>Tagged Contacts</label>
                  <div className="tags-checkboxes">
                    {taggableMembers.map((person) => (
                      <label key={person.id} className="tag-checkbox-item">
                        <input
                          type="checkbox"
                          checked={formTaggedPeople.includes(person.name)}
                          onChange={() => handleTagToggle(person.name)}
                        />
                        <span>{person.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {savePhase !== 'idle' && (
                <div className="upload-progress-container" role="status" aria-live="polite">
                  <div className="progress-labels">
                    <span>
                      {savePhase === 'uploading'
                        ? 'Uploading file to private storage...'
                        : 'Saving memory to database...'}
                    </span>
                  </div>
                </div>
              )}

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => handleCloseUploadModal(true)}
                  disabled={savePhase !== 'idle'}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={savePhase !== 'idle' || isReadingMetadata}
                >
                  {savePhase === 'uploading'
                    ? 'Uploading...'
                    : savePhase === 'saving'
                      ? 'Saving...'
                      : isReadingMetadata
                        ? 'Reading video...'
                        : hasFailedSave
                          ? uploadedAttachment
                            ? 'Retry Save'
                            : 'Retry Upload'
                          : 'Save to Vault'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

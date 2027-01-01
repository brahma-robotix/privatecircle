import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoriesView } from './components/views/MemoriesView';
import { SaveToMemoriesModal } from './components/chat/SaveToMemoriesModal';
import { MediaStorageService } from './services/mediaStorageService';
import { useApp } from './context/AppContext';
import { Conversation, User } from './types';

vi.mock('./context/AppContext', () => ({
  useApp: vi.fn(),
}));

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_GROUP = '33333333-3333-4333-8333-333333333333';

const memberA: User = {
  id: UUID_A,
  name: 'Member A',
  email: 'a@example.test',
  role: 'member',
  status: 'active',
  avatarBg: '#e11d48',
};

const memberB: User = {
  id: UUID_B,
  name: 'Member B',
  email: '',
  role: 'member',
  status: 'active',
  avatarBg: '#0ea5e9',
};

const groupConv: Conversation = {
  id: UUID_GROUP,
  type: 'group',
  name: 'Group AB',
  participantIds: [UUID_A, UUID_B],
  lastMessage: '',
};

describe('Memories Real Uploads, Async DB Confirmation, Error Feedback & Retries', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', {
        writable: true,
        value: vi.fn(() => 'blob:mock-preview-url'),
      });
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-preview-url');
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', {
        writable: true,
        value: vi.fn(),
      });
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    }
  });

  function setupMockApp(overrides: Partial<ReturnType<typeof useApp>> = {}) {
    const addMemory = vi.fn();
    vi.mocked(useApp).mockReturnValue({
      currentUser: memberA,
      users: [memberA, memberB],
      conversations: [groupConv],
      memories: [],
      authMode: 'supabase',
      addMemory,
      deleteMemory: vi.fn(),
      toggleMemoryReaction: vi.fn(),
      addMemoryComment: vi.fn(),
      ...overrides,
    } as any);
    return { addMemory };
  }

  it('requires real device file selection (no placeholder media) and rejects SVG uploads', async () => {
    const uploadSpy = vi.spyOn(MediaStorageService, 'uploadAttachment');
    const { addMemory } = setupMockApp();

    render(<MemoriesView />);
    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));

    fireEvent.change(screen.getByLabelText(/Memory Title/i), { target: { value: 'Sunset' } });
    fireEvent.click(screen.getByRole('button', { name: /Save to Vault/i }));

    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('alert').textContent).toContain('select a photo or video file');
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(addMemory).not.toHaveBeenCalled();

    // Reject SVG uploads for security
    const fileInput = screen.getByLabelText(/Photo or Video File/i) as HTMLInputElement;
    const svgFile = new File(['<svg></svg>'], 'evil.svg', { type: 'image/svg+xml' });
    fireEvent.change(fileInput, { target: { files: [svgFile] } });

    expect(screen.getByRole('alert').textContent).toContain('SVG files are not allowed');
    expect(screen.queryByAltText('Selected memory preview')).toBeNull();
  });

  it('uploads real photo to private storage, waits for async DB confirmation before reporting success, and cleans up preview URL', async () => {
    let resolveDbSave!: (val: { memory: any; error: string | null }) => void;
    const addMemory = vi.fn(
      () =>
        new Promise<{ memory: any; error: string | null }>((resolve) => {
          resolveDbSave = resolve;
        })
    );
    const uploadSpy = vi.spyOn(MediaStorageService, 'uploadAttachment').mockResolvedValue({
      attachment: {
        id: 'att-up-1',
        type: 'image',
        name: 'beach.jpg',
        url: 'https://signed.example.test/beach.jpg',
        filePath: `${UUID_A}/123_beach.jpg`,
      },
      error: null,
    });
    setupMockApp({ addMemory });

    render(<MemoriesView />);
    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));

    const fileInput = screen.getByLabelText(/Photo or Video File/i) as HTMLInputElement;
    const photo = new File(['binary-photo'], 'beach.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [photo] } });

    // Local preview shown immediately
    expect(screen.getByAltText('Selected memory preview').getAttribute('src')).toBe(
      'blob:mock-preview-url'
    );

    fireEvent.change(screen.getByLabelText(/Memory Title/i), { target: { value: 'Beach Day' } });
    fireEvent.click(screen.getByRole('button', { name: /Save to Vault/i }));

    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    expect(uploadSpy).toHaveBeenCalledWith(photo, 'image', {
      filename: 'beach.jpg',
      userId: UUID_A,
      durationSeconds: undefined,
    });
    await waitFor(() => expect(addMemory).toHaveBeenCalledTimes(1));
    expect(addMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: `${UUID_A}/123_beach.jpg`,
        url: 'https://signed.example.test/beach.jpg',
        visibility: 'private',
        album: 'All',
        sharedConversationId: undefined,
      })
    );

    // Before DB confirms, modal MUST stay open and success notice MUST NOT appear
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(screen.queryByText(/Memory saved to Vault/i)).toBeNull();

    // Now DB confirms
    resolveDbSave({
      memory: {
        id: 'mem-db-1',
        type: 'image',
        url: 'https://signed.example.test/beach.jpg',
        title: 'Beach Day',
        caption: 'Beach Day',
        album: 'All',
        visibility: 'private',
        uploadedBy: UUID_A,
        uploaderName: memberA.name,
        date: 'Today',
      },
      error: null,
    });

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Memory saved to Vault (Private (Only Me)).')
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-preview-url');
  });

  it('handles failed storage uploads without saving to DB and allows Retry Upload', async () => {
    const uploadSpy = vi
      .spyOn(MediaStorageService, 'uploadAttachment')
      .mockResolvedValueOnce({ attachment: null, error: 'new row violates row-level security policy' })
      .mockResolvedValueOnce({
        attachment: {
          id: 'att-retry',
          type: 'image',
          name: 'retry.jpg',
          url: 'https://signed.example.test/retry.jpg',
          filePath: `${UUID_A}/retry.jpg`,
        },
        error: null,
      });
    const addMemory = vi.fn().mockResolvedValue({
      memory: {
        id: 'mem-ok',
        type: 'image',
        url: 'https://signed.example.test/retry.jpg',
        caption: 'Retry ok',
        album: 'All',
        visibility: 'private',
        uploadedBy: UUID_A,
        uploaderName: memberA.name,
        date: 'Today',
      },
      error: null,
    });
    setupMockApp({ addMemory });

    render(<MemoriesView />);
    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));
    const photo = new File(['data'], 'retry.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText(/Photo or Video File/i), { target: { files: [photo] } });
    fireEvent.change(screen.getByLabelText(/Memory Title/i), { target: { value: 'Retry Photo' } });
    fireEvent.click(screen.getByRole('button', { name: /Save to Vault/i }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('row-level security policy')
    );
    expect(addMemory).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeDefined();

    // Retry succeeds
    fireEvent.click(screen.getByRole('button', { name: /Retry Upload/i }));
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Memory saved to Vault')
    );
  });

  it('keeps uploaded file ready on failed DB save, allows Retry Save without re-uploading, and deletes orphan on Cancel', async () => {
    const uploadSpy = vi.spyOn(MediaStorageService, 'uploadAttachment').mockResolvedValue({
      attachment: {
        id: 'att-db-fail',
        type: 'image',
        name: 'keep.jpg',
        url: 'https://signed.example.test/keep.jpg',
        filePath: `${UUID_A}/keep.jpg`,
      },
      error: null,
    });
    const deleteSpy = vi
      .spyOn(MediaStorageService, 'deleteAttachment')
      .mockResolvedValue({ success: true, error: null });
    const addMemory = vi
      .fn()
      .mockResolvedValueOnce({ memory: null, error: 'Database permission denied (42501)' })
      .mockResolvedValueOnce({
        memory: {
          id: 'mem-retry-ok',
          type: 'image',
          url: 'https://signed.example.test/keep.jpg',
          caption: 'Saved after retry',
          album: 'All',
          visibility: 'group',
          sharedConversationId: UUID_GROUP,
          uploadedBy: UUID_A,
          uploaderName: memberA.name,
          date: 'Today',
        },
        error: null,
      });
    setupMockApp({ addMemory });

    render(<MemoriesView />);
    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));
    const photo = new File(['data'], 'keep.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText(/Photo or Video File/i), { target: { files: [photo] } });
    fireEvent.change(screen.getByLabelText(/Memory Title/i), { target: { value: 'Group Trip' } });
    fireEvent.change(screen.getByLabelText(/Audience Visibility/i), { target: { value: 'group' } });
    fireEvent.change(screen.getByLabelText(/Target Group/i), { target: { value: UUID_GROUP } });
    fireEvent.click(screen.getByRole('button', { name: /Save to Vault/i }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('without re-uploading')
    );
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Memory saved to Vault/i)).toBeNull();

    // Retry Save MUST NOT re-upload the file
    fireEvent.click(screen.getByRole('button', { name: /Retry Save/i }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Memory saved to Vault (Group).')
    );
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(addMemory).toHaveBeenCalledTimes(2);
    expect(deleteSpy).not.toHaveBeenCalled();

    // Now test Cancel cleanup after a failed DB save
    addMemory.mockResolvedValueOnce({ memory: null, error: 'DB offline' });
    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));
    fireEvent.change(screen.getByLabelText(/Photo or Video File/i), { target: { files: [photo] } });
    fireEvent.change(screen.getByLabelText(/Memory Title/i), { target: { value: 'Cancel Me' } });
    fireEvent.click(screen.getByRole('button', { name: /Save to Vault/i }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('DB offline'));
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${UUID_A}/keep.jpg`));
  });

  it('SaveToMemoriesModal reports DB failure without calling onSaved/onClose and succeeds on Retry Save', async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const addMemory = vi
      .fn()
      .mockResolvedValueOnce({ memory: null, error: 'Memory must reference a storage file owned by the uploader' })
      .mockResolvedValueOnce({
        memory: {
          id: 'mem-from-chat',
          type: 'image',
          url: 'https://signed.example.test/chat.jpg',
          caption: 'Chat memory',
          album: 'All',
          visibility: 'private',
          uploadedBy: UUID_A,
          uploaderName: memberA.name,
          date: 'Today',
        },
        error: null,
      });
    setupMockApp({ addMemory });

    render(
      <SaveToMemoriesModal
        attachment={{
          id: 'att-chat-1',
          type: 'image',
          name: 'chat.jpg',
          url: 'https://signed.example.test/chat.jpg',
          filePath: `${UUID_A}/chat.jpg`,
        }}
        defaultCaption="Chat memory"
        onClose={onClose}
        onSaved={onSaved}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^Save to Memories$/i }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('owned by the uploader')
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^Retry Save$/i }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('private'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does NOT delete an uploaded storage file if MemoriesView unmounts while DB save is still pending', async () => {
    let resolveDbSave!: (val: { memory: any; error: string | null }) => void;
    const uploadSpy = vi.spyOn(MediaStorageService, 'uploadAttachment').mockResolvedValue({
      attachment: {
        id: 'att-pending-db',
        type: 'image',
        name: 'pending.jpg',
        url: 'https://signed.example.test/pending.jpg',
        filePath: `${UUID_A}/pending.jpg`,
      },
      error: null,
    });
    const deleteSpy = vi
      .spyOn(MediaStorageService, 'deleteAttachment')
      .mockResolvedValue({ success: true, error: null });
    const addMemory = vi.fn(
      () =>
        new Promise<{ memory: any; error: string | null }>((resolve) => {
          resolveDbSave = resolve;
        })
    );
    setupMockApp({ addMemory });

    const { unmount } = render(<MemoriesView />);
    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));
    fireEvent.change(screen.getByLabelText(/Photo or Video File/i), {
      target: { files: [new File(['img'], 'pending.jpg', { type: 'image/jpeg' })] },
    });
    fireEvent.change(screen.getByLabelText(/Memory Title/i), { target: { value: 'In Flight' } });
    fireEvent.click(screen.getByRole('button', { name: /Save to Vault/i }));

    await waitFor(() => expect(uploadSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(addMemory).toHaveBeenCalledTimes(1));

    // Unmount while DB save is still pending -> MUST NOT delete uploaded file!
    unmount();
    expect(deleteSpy).not.toHaveBeenCalled();

    // When DB save later succeeds -> STILL MUST NOT delete!
    resolveDbSave({
      memory: {
        id: 'mem-finished',
        type: 'image',
        url: 'https://signed.example.test/pending.jpg',
        caption: 'In Flight',
        album: 'All',
        visibility: 'private',
        uploadedBy: UUID_A,
        uploaderName: memberA.name,
        date: 'Today',
      },
      error: null,
    });
    await Promise.resolve();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('keeps chat video preview URL alive after metadata validation and revokes only on reject/cancel', async () => {
    const { MediaAttachmentModal } = await import('./components/chat/MediaAttachmentModal');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const onSend = vi.fn();
    const onClose = vi.fn();
    setupMockApp({ authMode: 'mock' });

    const origCreateElement = document.createElement.bind(document);
    let lastVideoEl: HTMLVideoElement | null = null;
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === 'video') lastVideoEl = el as HTMLVideoElement;
      return el;
    });

    render(<MediaAttachmentModal onClose={onClose} onSend={onSend} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(['vid'], 'short.mp4', { type: 'video/mp4' })] },
    });
    expect(lastVideoEl).not.toBeNull();
    Object.defineProperty(lastVideoEl!, 'duration', { value: 18, configurable: true });
    fireEvent.loadedMetadata(lastVideoEl!);

    // Preview URL MUST stay alive for playback!
    await waitFor(() =>
      expect(document.querySelector('video.media-preview-video')?.getAttribute('src')).toBe(
        'blob:mock-preview-url'
      )
    );
    expect(revokeSpy).not.toHaveBeenCalled();

    // Choosing a different file revokes the previous blob URL
    fireEvent.click(screen.getByRole('button', { name: /Choose different file/i }));
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-preview-url');
  });

  it('blocks saving Memories video when metadata cannot be read or exceeds 60s (no manual duration bypass)', async () => {
    const uploadSpy = vi.spyOn(MediaStorageService, 'uploadAttachment');
    const { addMemory } = setupMockApp();

    render(<MemoriesView />);
    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));
    fireEvent.change(screen.getByLabelText(/Photo or Video File/i), {
      target: { files: [new File(['vid'], 'clip.mp4', { type: 'video/mp4' })] },
    });

    // No manual duration input exists anymore
    expect(screen.queryByLabelText(/Video Duration/i)).toBeNull();

    const previewVideo = document.querySelector('video[src="blob:mock-preview-url"]')!;
    fireEvent.error(previewVideo);
    fireEvent.change(screen.getByLabelText(/Memory Title/i), { target: { value: 'Unreadable' } });
    fireEvent.click(screen.getByRole('button', { name: /Save to Vault/i }));

    expect(screen.getByRole('alert').textContent).toMatch(/60 seconds long/i);
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(addMemory).not.toHaveBeenCalled();
  });
});

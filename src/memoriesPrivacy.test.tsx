import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AppProvider, useApp } from './context/AppContext';
import { MessageBubble } from './components/chat/MessageBubble';
import { MemoriesView } from './components/views/MemoriesView';
import { CircleDataService } from './services/circleDataService';
import { ChatService } from './services/chatService';
import * as supabaseClientModule from './services/supabaseClient';
import { Conversation, Message, User } from './types';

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
  name: 'Weekend Trip',
  participantIds: [UUID_A, UUID_B],
  lastMessage: '',
};

describe('Memories Privacy Regression Tests (No Auto-Archiving, Private Default, Explicit Group Scope)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('does NOT automatically create a memory when sending photo or video attachments across any conversation type', async () => {
    const createMemorySpy = vi.spyOn(CircleDataService, 'createMemory');
    vi.spyOn(ChatService, 'sendRealMessage').mockResolvedValue({
      message: null,
      error: null,
    });

    let ctxRef: ReturnType<typeof useApp> | null = null;
    const Harness: React.FC = () => {
      const ctx = useApp();
      ctxRef = ctx;
      return <div data-testid="memory-count">{ctx.memories.length}</div>;
    };

    render(
      <AppProvider>
        <Harness />
      </AppProvider>
    );

    const initialCount = Number(screen.getByTestId('memory-count').textContent);

    // Send image + video attachments across direct friend, admin, partner, and group chats
    act(() => {
      for (const convId of ['conv-circle-all', 'conv-alex-maya', 'conv-admin-support', 'conv-friend-direct']) {
        ctxRef!.sendMessage(convId, 'Private share', [
          {
            id: `att-img-${convId}`,
            type: 'image',
            name: 'secret.jpg',
            url: 'https://example.test/secret.jpg',
          },
          {
            id: `att-vid-${convId}`,
            type: 'video',
            name: 'clip.mp4',
            url: 'https://example.test/clip.mp4',
            durationSeconds: 12,
          },
        ]);
      }
    });

    await waitFor(() => {
      expect(Number(screen.getByTestId('memory-count').textContent)).toBe(initialCount);
    });
    expect(createMemorySpy).not.toHaveBeenCalled();
  });

  it('shows Save to Memories only for own image/video attachments, defaults to Private/All, requires selecting a group, and saves only on explicit submit', async () => {
    const ownImageMsg: Message = {
      id: 'm-own-img',
      conversationId: 'conv-friend-1',
      senderId: memberA.id,
      text: 'Just for you',
      timestamp: '10:00',
      attachments: [
        {
          id: 'att-1',
          type: 'image',
          name: 'trip.jpg',
          url: 'https://signed.example.test/trip.jpg',
          filePath: `${UUID_A}/trip.jpg`,
        },
      ],
    };

    const peerImageMsg: Message = {
      ...ownImageMsg,
      id: 'm-peer-img',
      senderId: memberB.id,
      attachments: [{ ...ownImageMsg.attachments![0], id: 'att-2', filePath: `${UUID_B}/trip.jpg` }],
    };

    const ownAudioMsg: Message = {
      ...ownImageMsg,
      id: 'm-own-audio',
      attachments: [{ id: 'att-3', type: 'audio', name: 'note.webm', url: 'https://signed.example.test/note.webm' }],
    };

    let ctxRef: ReturnType<typeof useApp> | null = null;
    const SpyHarness: React.FC = () => {
      ctxRef = useApp();
      return null;
    };

    const createMemorySpy = vi
      .spyOn(CircleDataService, 'createMemory')
      .mockResolvedValue({ memory: null, error: null });

    const { rerender } = render(
      <AppProvider>
        <SpyHarness />
        <MessageBubble message={peerImageMsg} isMine={false} sender={memberB} />
      </AppProvider>
    );

    const beforeCount = ctxRef!.memories.length;

    // Other user's attachment MUST NOT show Save to Memories
    expect(screen.queryByRole('button', { name: /Save trip\.jpg to Memories/i })).toBeNull();

    // Own audio attachment MUST NOT show Save to Memories
    rerender(
      <AppProvider>
        <SpyHarness />
        <MessageBubble message={ownAudioMsg} isMine={true} sender={memberA} />
      </AppProvider>
    );
    expect(screen.queryByRole('button', { name: /Save to Memories/i })).toBeNull();

    // Own image attachment shows explicit Save to Memories trigger
    rerender(
      <AppProvider>
        <SpyHarness />
        <MessageBubble message={ownImageMsg} isMine={true} sender={memberA} />
      </AppProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Save trip\.jpg to Memories/i }));

    // Modal defaults strictly to Private ('private') and album 'All'
    const visibilitySelect = screen.getByLabelText(/Who can see this memory\?/i) as HTMLSelectElement;
    const albumSelect = screen.getByLabelText(/Album/i) as HTMLSelectElement;
    expect(visibilitySelect.value).toBe('private');
    expect(albumSelect.value).toBe('All');

    // Selecting 'group' disables submit until a group conversation is chosen
    fireEvent.change(visibilitySelect, { target: { value: 'group' } });
    const submitBtn = screen.getByRole('button', { name: /^Save to Memories$/i }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Picking a specific group enables submit
    const groupSelect = screen.getByLabelText(/Select Group Conversation/i) as HTMLSelectElement;
    const groupOption = Array.from(groupSelect.options).find((o) => o.value !== '');
    expect(groupOption).toBeDefined();
    fireEvent.change(groupSelect, { target: { value: groupOption!.value } });
    expect(submitBtn.disabled).toBe(false);

    // Switching back to Private allows saving without group and clears sharedConversationId
    fireEvent.change(visibilitySelect, { target: { value: 'private' } });
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Saved to Memories (Private)');
    });
    expect(ctxRef!.memories.length).toBe(beforeCount + 1);
    expect(ctxRef!.memories[0].visibility).toBe('private');
    expect(ctxRef!.memories[0].album).toBe('All');
    expect(ctxRef!.memories[0].sharedConversationId).toBeUndefined();
    expect(createMemorySpy).not.toHaveBeenCalled(); // mock mode uses local state only
  });

  it('defaults MemoriesView upload modal to Private, album All, empty location, and no pre-tagged users', () => {
    render(
      <AppProvider>
        <MemoriesView />
      </AppProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Add Memory to Vault/i }));

    expect((screen.getByLabelText(/Audience Visibility/i) as HTMLSelectElement).value).toBe('private');
    expect((screen.getByLabelText(/Target Album/i) as HTMLSelectElement).value).toBe('All');
    expect((screen.getByLabelText(/Manual Location Tag/i) as HTMLInputElement).value).toBe('');
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes.every((cb) => !cb.checked)).toBe(true);

    // Switching to group requires selecting a target group
    fireEvent.change(screen.getByLabelText(/Audience Visibility/i), { target: { value: 'group' } });
    expect(screen.getByLabelText(/Target Group/i)).toBeDefined();
  });

  it('enforces Private default and rejects group visibility without a UUID sharedConversationId in CircleDataService.createMemory', async () => {
    let insertedPayload: any = null;
    const mockSupabase = {
      from: vi.fn((table: string) => {
        expect(table).toBe('memories');
        return {
          insert: vi.fn((payload: any) => {
            insertedPayload = payload;
            return {
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: {
                    id: '44444444-4444-4444-8444-444444444444',
                    ...payload,
                    created_at: '2027-01-01T10:00:00Z',
                  },
                  error: null,
                }),
              }),
            };
          }),
        };
      }),
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

    // Missing visibility defaults strictly to 'private' and album 'All', clearing sharedConversationId
    const resPrivate = await CircleDataService.createMemory(UUID_A, memberA.name, {
      type: 'image',
      url: `${UUID_A}/pic.jpg`,
      caption: 'My note',
      album: undefined as any,
      visibility: undefined,
      sharedConversationId: UUID_GROUP,
      uploadedBy: UUID_A,
      uploaderName: memberA.name,
    });
    expect(resPrivate.error).toBeNull();
    expect(insertedPayload.visibility).toBe('private');
    expect(insertedPayload.album).toBe('All');
    expect(insertedPayload.shared_conversation_id).toBeNull();
    expect(resPrivate.memory?.visibility).toBe('private');
    expect(resPrivate.memory?.sharedConversationId).toBeUndefined();

    // Group visibility without a valid group UUID is rejected before inserting
    insertedPayload = null;
    const resBadGroup = await CircleDataService.createMemory(UUID_A, memberA.name, {
      type: 'image',
      url: `${UUID_A}/grp.jpg`,
      caption: 'Trip',
      album: 'Trips & Dates',
      visibility: 'group',
      sharedConversationId: 'not-a-uuid',
      uploadedBy: UUID_A,
      uploaderName: memberA.name,
    });
    expect(resBadGroup.memory).toBeNull();
    expect(resBadGroup.error).toContain('specific group conversation');
    expect(insertedPayload).toBeNull();

    // Group visibility with a valid group UUID sends shared_conversation_id cleanly
    const resGroup = await CircleDataService.createMemory(UUID_A, memberA.name, {
      type: 'image',
      url: `${UUID_A}/grp.jpg`,
      caption: 'Trip',
      album: 'Trips & Dates',
      visibility: 'group',
      sharedConversationId: groupConv.id,
      uploadedBy: UUID_A,
      uploaderName: memberA.name,
    });
    expect(resGroup.error).toBeNull();
    expect(insertedPayload.visibility).toBe('group');
    expect(insertedPayload.shared_conversation_id).toBe(groupConv.id);
    expect(resGroup.memory?.sharedConversationId).toBe(groupConv.id);
  });
});

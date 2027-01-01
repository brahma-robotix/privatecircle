import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatService } from './chatService';
import { MediaStorageService } from './mediaStorageService';
import * as supabaseClientModule from './supabaseClient';

describe('ChatService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('handles unconfigured Supabase gracefully for fetchConversations and fetchMessages', async () => {
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(false);

    const convRes = await ChatService.fetchConversations('user-123');
    expect(convRes.error).toBe('Supabase client is not configured');
    expect(convRes.conversations).toEqual([]);

    const msgRes = await ChatService.fetchMessages('conv-123');
    expect(msgRes.error).toBe('Supabase client is not configured');
    expect(msgRes.messages).toEqual([]);

    const sendRes = await ChatService.sendRealMessage('conv-123', 'user-123', 'Hello');
    expect(sendRes.error).toBe('Supabase client is not configured');
    expect(sendRes.message).toBeNull();
  });

  it('sends real message and updates conversation timestamp', async () => {
    const mockInsertMsg = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({
          data: {
            id: 'msg-supabase-1',
            conversation_id: 'conv-1',
            sender_id: 'user-1',
            text: 'Hello from Supabase!',
            created_at: '2026-09-13T10:00:00Z',
          },
          error: null,
        }),
      }),
    });

    const mockUpdateConv = vi.fn().mockReturnValue({
      eq: vi.fn().mockResolvedValue({ error: null }),
    });

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === 'messages') {
          return { insert: mockInsertMsg };
        }
        if (table === 'conversations') {
          return { update: mockUpdateConv };
        }
        return {};
      }),
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

    const res = await ChatService.sendRealMessage('conv-1', 'user-1', 'Hello from Supabase!');

    expect(res.error).toBeNull();
    expect(res.message).toBeDefined();
    expect(res.message?.id).toBe('msg-supabase-1');
    expect(res.message?.text).toBe('Hello from Supabase!');
    expect(mockInsertMsg).toHaveBeenCalled();
    expect(mockUpdateConv).toHaveBeenCalled();
  });

  it('resolves private storage paths into signed URLs when fetching messages', async () => {
    const mockMsgRows = [
      {
        id: 'msg-att-1',
        conversation_id: 'conv-1',
        sender_id: 'user-1',
        text: 'Photo attached',
        created_at: '2026-09-13T10:05:00Z',
        is_edited: false,
      },
    ];
    const mockAttRows = [
      {
        id: 'att-1',
        message_id: 'msg-att-1',
        file_type: 'image',
        file_path: 'user-1/12345_sunset.jpg',
        original_filename: 'sunset.jpg',
        file_size_bytes: 2048,
      },
    ];

    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === 'messages') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                order: vi.fn().mockResolvedValue({ data: mockMsgRows, error: null }),
              }),
            }),
          };
        }
        if (table === 'attachments') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockAttRows, error: null }),
            }),
          };
        }
        if (table === 'message_reactions') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return {};
      }),
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);
    const signedUrlSpy = vi
      .spyOn(MediaStorageService, 'getSignedUrl')
      .mockResolvedValue('https://signed.example.test/user-1/12345_sunset.jpg?token=abc');

    const res = await ChatService.fetchMessages('conv-1');

    expect(res.error).toBeNull();
    expect(res.messages).toHaveLength(1);
    expect(signedUrlSpy).toHaveBeenCalledWith('user-1/12345_sunset.jpg', 300);
    expect(res.messages[0].attachments?.[0].url).toBe(
      'https://signed.example.test/user-1/12345_sunset.jpg?token=abc'
    );
  });

  it('adds participant to group conversation without duplicate inserts', async () => {
    const mockInsert = vi.fn().mockResolvedValue({ error: null });
    const mockMaybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });

    const mockSupabase = {
      from: vi.fn(() => ({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: mockMaybeSingle,
            }),
          }),
        }),
        insert: mockInsert,
      })),
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

    const res = await ChatService.addParticipantToConversation('conv-group', 'user-2');
    expect(res.success).toBe(true);
    expect(mockInsert).toHaveBeenCalledWith({
      conversation_id: 'conv-group',
      user_id: 'user-2',
      role: 'member',
    });
  });
});

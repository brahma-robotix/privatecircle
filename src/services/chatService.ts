import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { MediaStorageService, ATTACHMENT_SIGNED_URL_TTL_SECONDS } from './mediaStorageService';
import { AvatarService } from './avatarService';
import { Conversation, Message, Attachment, MessageReplyPreview, User } from '../types';
import { RealtimeChannel } from '@supabase/supabase-js';

export interface ChatServiceCallbacks {
  onMessageInsert?: (message: Message) => void;
  onMessageUpdate?: (message: Message) => void;
  onMessageDelete?: (messageId: string) => void;
  onAttachmentInsert?: (messageId: string, attachment: Attachment) => void;
  onReactionChange?: () => void;
}

export interface DirectConversationResult {
  conversationId: string | null;
  error: string | null;
}

export function formatChatError(error: any, fallback = 'Unable to complete chat action.'): string {
  if (!error) return fallback;
  const raw = typeof error === 'string' ? error : error.message || '';
  const code = typeof error === 'object' && error?.code ? String(error.code) : '';
  const lower = raw.toLowerCase();

  if (
    code === 'PGRST202' ||
    code === '42883' ||
    lower.includes('could not find the function') ||
    lower.includes('does not exist')
  ) {
    return 'Direct messaging database migration (20-chat-direct-messaging-and-privacy.sql) has not been applied to Supabase yet.';
  }
  if (code === '42501' || lower.includes('permission denied') || lower.includes('not authorized')) {
    return raw || 'You are not authorized to perform this conversation action.';
  }
  if (lower.includes('blocked')) {
    return 'Messaging is unavailable because this user relationship is blocked.';
  }
  if (lower.includes('no administrator')) {
    return 'No active administrator is currently available to message.';
  }
  return raw || fallback;
}

const isDirectMediaUrl = (value: string): boolean =>
  value.startsWith('http://') ||
  value.startsWith('https://') ||
  value.startsWith('blob:') ||
  value.startsWith('data:');

async function resolveAttachmentRows(
  rows: Record<string, any>[]
): Promise<(Attachment & { messageId: string })[]> {
  return Promise.all(
    rows.map(async (row) => {
      const filePath = row.file_path || '';
      const isStoredPath = Boolean(filePath) && !isDirectMediaUrl(filePath);
      const signedUrl = isStoredPath
        ? await MediaStorageService.getSignedUrl(filePath, ATTACHMENT_SIGNED_URL_TTL_SECONDS)
        : null;
      const resolvedUrl = isStoredPath ? signedUrl || '' : filePath;

      return {
        messageId: row.message_id,
        id: row.id,
        type: row.file_type as 'image' | 'video' | 'audio',
        url: resolvedUrl,
        filePath: isStoredPath ? filePath : undefined,
        signedUrlExpiresAt: signedUrl
          ? Date.now() + ATTACHMENT_SIGNED_URL_TTL_SECONDS * 1000
          : undefined,
        name: row.original_filename || 'Attachment',
        sizeBytes: row.file_size_bytes ? Number(row.file_size_bytes) : undefined,
        durationSeconds: row.duration_seconds ? Number(row.duration_seconds) : undefined,
        waveform: row.waveform || undefined,
      };
    })
  );
}

export const ChatService = {
  /**
   * Fetch safe display metadata strictly for users who already share a conversation with caller.
   * Never exposes emails, locations, or unrelated profiles.
   */
  async fetchConversationPeers(): Promise<{ peers: User[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { peers: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase.rpc('list_my_conversation_peers');
      if (error) {
        return { peers: [], error: formatChatError(error, 'Failed to load conversation peers.') };
      }

      const uniqueById = new Map<string, User>();
      (Array.isArray(data) ? data : []).forEach((row: Record<string, any>) => {
        if (!row?.user_id || uniqueById.has(row.user_id)) return;
        uniqueById.set(row.user_id, {
          id: row.user_id,
          name: row.name || 'Circle Member',
          email: '',
          role: row.role === 'admin' ? 'admin' : 'member',
          status: row.status === 'suspended' ? 'suspended' : 'active',
          avatarBg: row.avatar_bg || '#6366f1',
          avatarPath: row.avatar_url || undefined,
          avatarUrl: undefined,
        });
      });

      const hydrated = await AvatarService.hydrateUserAvatars(Array.from(uniqueById.values()));
      return { peers: hydrated, error: null };
    } catch (err: any) {
      return { peers: [], error: formatChatError(err, 'Failed to load conversation peers.') };
    }
  },

  /**
   * Start or open a private 1:1 direct conversation with an approved trusted contact,
   * connected partner, or administrator. Deduplicated server-side.
   */
  async startDirectConversation(targetUserId: string): Promise<DirectConversationResult> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { conversationId: null, error: 'Supabase client is not configured' };
    }
    if (!targetUserId) {
      return { conversationId: null, error: 'Recipient is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('start_direct_conversation', {
        p_target_user_id: targetUserId,
      });
      if (error) {
        return { conversationId: null, error: formatChatError(error, 'Failed to start conversation.') };
      }
      const conversationId = typeof data === 'string' && data.trim() ? data.trim() : null;
      if (!conversationId) {
        return { conversationId: null, error: 'No conversation ID was returned by the server.' };
      }
      return { conversationId, error: null };
    } catch (err: any) {
      return { conversationId: null, error: formatChatError(err, 'Failed to start conversation.') };
    }
  },

  /**
   * Start or open a private 1:1 direct conversation with the active circle administrator
   * without exposing the admin directory to members.
   */
  async startAdminConversation(): Promise<DirectConversationResult> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { conversationId: null, error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase.rpc('start_admin_conversation');
      if (error) {
        return { conversationId: null, error: formatChatError(error, 'Failed to message admin.') };
      }
      const conversationId = typeof data === 'string' && data.trim() ? data.trim() : null;
      if (!conversationId) {
        return { conversationId: null, error: 'No conversation ID was returned by the server.' };
      }
      return { conversationId, error: null };
    } catch (err: any) {
      return { conversationId: null, error: formatChatError(err, 'Failed to message admin.') };
    }
  },

  /**
   * Admin-only RPC to start or open a private 1:1 direct conversation with an active member.
   * Admin becomes a participant only in this conversation; never grants access to other chats.
   */
  async adminCreateDirectConversation(targetUserId: string): Promise<DirectConversationResult> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { conversationId: null, error: 'Supabase client is not configured' };
    }
    if (!targetUserId) {
      return { conversationId: null, error: 'Member ID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_create_direct_conversation', {
        p_target_user_id: targetUserId,
      });
      if (error) {
        return { conversationId: null, error: formatChatError(error, 'Failed to start member chat.') };
      }
      const conversationId = typeof data === 'string' && data.trim() ? data.trim() : null;
      if (!conversationId) {
        return { conversationId: null, error: 'No conversation ID was returned by the server.' };
      }
      return { conversationId, error: null };
    } catch (err: any) {
      return { conversationId: null, error: formatChatError(err, 'Failed to start member chat.') };
    }
  },

  /**
   * Fetch conversations the user is a participant in, along with safe peer metadata.
   * Never enumerates profiles or auto-creates conversations as a side effect.
   */
  async fetchConversations(
    userId: string
  ): Promise<{ conversations: Conversation[]; peers: User[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { conversations: [], peers: [], error: 'Supabase client is not configured' };
    }

    try {
      // 1. Fetch conversations for this user
      const { data: participations, error: partError } = await supabase
        .from('conversation_participants')
        .select('conversation_id')
        .eq('user_id', userId);

      if (partError) {
        return { conversations: [], peers: [], error: partError.message };
      }

      const convIds = (participations || []).map((p) => p.conversation_id);

      if (convIds.length === 0) {
        return { conversations: [], peers: [], error: null };
      }

      // 2. Fetch conversation details, participant rows (filtered by conversation_id), and safe peer info
      const [{ data: convData, error: convError }, { data: allParticipants }, peerResult] =
        await Promise.all([
          supabase
            .from('conversations')
            .select('*')
            .in('id', convIds)
            .order('updated_at', { ascending: false }),
          supabase
            .from('conversation_participants')
            .select('conversation_id, user_id')
            .in('conversation_id', convIds),
          this.fetchConversationPeers(),
        ]);

      if (convError) {
        return { conversations: [], peers: [], error: convError.message };
      }

      const participantMap: Record<string, string[]> = {};
      (allParticipants || []).forEach((p) => {
        if (!participantMap[p.conversation_id]) {
          participantMap[p.conversation_id] = [];
        }
        participantMap[p.conversation_id].push(p.user_id);
      });

      const conversations: Conversation[] = (convData || []).map((c) => ({
        id: c.id,
        type: c.type,
        name: c.name,
        description: c.description || '',
        participantIds: participantMap[c.id] || [userId],
        lastMessage: c.last_message || '',
        lastMessageTimestamp: c.last_message_timestamp
          ? new Date(c.last_message_timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : undefined,
        avatarBg: c.type === 'group' ? '#4f46e5' : '#e11d48',
      }));

      return { conversations, peers: peerResult.peers, error: null };
    } catch (err: any) {
      return { conversations: [], peers: [], error: err.message || 'Failed to fetch conversations' };
    }
  },

  /**
   * Legacy safe bootstrap helper: inspects only connection-authorized circle_directory peers.
   * Does not enumerate public.profiles or create direct conversations via client INSERTs.
   */
  async bootstrapDefaultConversations(userId: string): Promise<void> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) return;

    try {
      await supabase
        .from('conversations')
        .select('id')
        .eq('type', 'group')
        .eq('is_circle', true)
        .limit(1)
        .maybeSingle();

      // Strictly query connection-authorized circle_directory (never raw public.profiles)
      await supabase
        .from('circle_directory')
        .select('id, name')
        .neq('id', userId)
        .limit(20);
    } catch (e) {
      console.warn('[ChatService] Bootstrap check skipped:', e);
    }
  },

  /**
   * Fetch all messages in a conversation, including attachments and reactions
   */
  async fetchMessages(conversationId: string): Promise<{ messages: Message[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { messages: [], error: 'Supabase client is not configured' };
    }

    try {
      // 1. Fetch raw messages
      const { data: msgRows, error: msgError } = await supabase
        .from('messages')
        .select('*')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: true });

      if (msgError) {
        return { messages: [], error: msgError.message };
      }

      if (!msgRows || msgRows.length === 0) {
        return { messages: [], error: null };
      }

      const msgIds = msgRows.map((m) => m.id);

      // 2. Fetch attachments for these messages
      const { data: attRows } = await supabase
        .from('attachments')
        .select('*')
        .in('message_id', msgIds);

      // 3. Fetch reactions for these messages
      const { data: reactRows } = await supabase
        .from('message_reactions')
        .select('*')
        .in('message_id', msgIds);

      // Group attachments by message_id and resolve private storage signed URLs
      const resolvedAttachments = await resolveAttachmentRows(attRows || []);
      const attachmentMap: Record<string, Attachment[]> = {};
      resolvedAttachments.forEach(({ messageId, ...att }) => {
        if (!attachmentMap[messageId]) {
          attachmentMap[messageId] = [];
        }
        attachmentMap[messageId].push(att);
      });

      // Group reactions by message_id -> emoji -> [userIds]
      const reactionMap: Record<string, Record<string, string[]>> = {};
      (reactRows || []).forEach((row) => {
        if (!reactionMap[row.message_id]) {
          reactionMap[row.message_id] = {};
        }
        if (!reactionMap[row.message_id][row.emoji]) {
          reactionMap[row.message_id][row.emoji] = [];
        }
        reactionMap[row.message_id][row.emoji].push(row.user_id);
      });

      // Transform rows into frontend Message models
      const messages: Message[] = msgRows.map((row) => ({
        id: row.id,
        conversationId: row.conversation_id,
        senderId: row.sender_id,
        text: row.text || '',
        timestamp: new Date(row.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isEdited: row.is_edited || false,
        translatedText: row.translated_text || undefined,
        originalText: row.original_text || undefined,
        replyTo: row.reply_to_preview as MessageReplyPreview | undefined,
        attachments: attachmentMap[row.id] || undefined,
        reactions: reactionMap[row.id] || undefined,
      }));

      return { messages, error: null };
    } catch (err: any) {
      return { messages: [], error: err.message || 'Failed to fetch messages' };
    }
  },

  /**
   * Send a real message to a Supabase conversation with optional attachments & quoted reply
   */
  async sendRealMessage(
    conversationId: string,
    senderId: string,
    text: string,
    attachments?: (Attachment & { filePath?: string })[],
    replyTo?: MessageReplyPreview
  ): Promise<{ message: Message | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { message: null, error: 'Supabase client is not configured' };
    }

    try {
      // 1. Insert message
      const { data: newMsg, error: insertError } = await supabase
        .from('messages')
        .insert({
          conversation_id: conversationId,
          sender_id: senderId,
          text: text.trim(),
          reply_to_preview: replyTo || null,
        })
        .select('*')
        .single();

      if (insertError) {
        return { message: null, error: insertError.message };
      }

      // 2. Insert attachments if provided
      let savedAttachments: Attachment[] = [];
      if (attachments && attachments.length > 0) {
        const attachmentInserts = attachments.map((att) => ({
          message_id: newMsg.id,
          uploaded_by: senderId,
          file_path: att.filePath || att.url,
          file_type: att.type,
          file_size_bytes: att.sizeBytes || 0,
          duration_seconds: att.durationSeconds || null,
          original_filename: att.name,
          waveform: att.waveform || null,
        }));

        const { data: attData, error: attError } = await supabase
          .from('attachments')
          .insert(attachmentInserts)
          .select('*');

        if (attError) {
          // Remove orphaned blank message so a failed attachment never leaves an empty bubble
          if (!text.trim()) {
            try {
              await supabase.from('messages').delete().eq('id', newMsg.id).eq('sender_id', senderId);
            } catch {
              // Best-effort cleanup
            }
          }
          return {
            message: null,
            error: formatChatError(attError, 'Attachment could not be saved to this conversation.'),
          };
        }

        if (attData) {
          savedAttachments = attData.map((row, idx) => ({
            id: row.id,
            type: row.file_type as 'image' | 'video' | 'audio',
            url: attachments[idx]?.url || row.file_path,
            filePath: row.file_path && !isDirectMediaUrl(row.file_path) ? row.file_path : undefined,
            signedUrlExpiresAt: attachments[idx]?.signedUrlExpiresAt,
            name: row.original_filename || 'Attachment',
            sizeBytes: Number(row.file_size_bytes),
            durationSeconds: row.duration_seconds ? Number(row.duration_seconds) : undefined,
            waveform: row.waveform || undefined,
          }));
        }
      }

      // 3. Best-effort conversation preview update (migration 20 handles this via DB trigger
      //    so clients no longer need direct UPDATE rights on public.conversations).
      const previewText =
        text.trim() ||
        (attachments && attachments.length > 0
          ? `[Attached ${attachments[0].type}]`
          : 'New message');

      try {
        await supabase
          .from('conversations')
          .update({
            last_message: previewText,
            last_message_timestamp: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', conversationId);
      } catch {
        // Trigger updates preview automatically once migration 20 is applied.
      }

      const message: Message = {
        id: newMsg.id,
        conversationId: newMsg.conversation_id,
        senderId: newMsg.sender_id,
        text: newMsg.text,
        timestamp: new Date(newMsg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        replyTo: replyTo,
        attachments: savedAttachments.length > 0 ? savedAttachments : undefined,
        reactions: {},
      };

      return { message, error: null };
    } catch (err: any) {
      return { message: null, error: err.message || 'Failed to send message' };
    }
  },

  /**
   * Subscribe to new conversations and preview updates for this user without page refresh.
   */
  subscribeToUserConversations(
    userId: string,
    onChange: () => void
  ): RealtimeChannel | null {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !userId) {
      return null;
    }

    try {
      return supabase
        .channel(`user-conversations-${userId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'conversation_participants',
            filter: `user_id=eq.${userId}`,
          },
          () => onChange()
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'conversations',
          },
          () => onChange()
        )
        .subscribe();
    } catch (e) {
      console.warn('[ChatService] User conversation subscription error:', e);
      return null;
    }
  },

  /**
   * Subscribe to live Realtime updates for a conversation
   */
  subscribeToConversation(
    conversationId: string,
    callbacks: ChatServiceCallbacks
  ): RealtimeChannel | null {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return null;
    }

    try {
      const channel = supabase
        .channel(`chat-room-${conversationId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'messages',
            filter: `conversation_id=eq.${conversationId}`,
          },
          async (payload) => {
            const raw = payload.new as any;
            if (!raw) return;

            const client = getSupabaseClient();
            let attachments: Attachment[] = [];

            if (client) {
              const { data: attRows } = await client
                .from('attachments')
                .select('*')
                .eq('message_id', raw.id);

              const resolved = await resolveAttachmentRows(attRows || []);
              attachments = resolved.map(({ messageId: _ignored, ...att }) => att);
            }

            const message: Message = {
              id: raw.id,
              conversationId: raw.conversation_id,
              senderId: raw.sender_id,
              text: raw.text || '',
              timestamp: new Date(raw.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              isEdited: raw.is_edited || false,
              replyTo: raw.reply_to_preview as MessageReplyPreview | undefined,
              attachments: attachments.length > 0 ? attachments : undefined,
              reactions: {},
            };

            callbacks.onMessageInsert?.(message);
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'messages',
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => {
            const raw = payload.new as any;
            if (!raw) return;

            const message: Message = {
              id: raw.id,
              conversationId: raw.conversation_id,
              senderId: raw.sender_id,
              text: raw.text || '',
              timestamp: new Date(raw.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              isEdited: raw.is_edited || false,
              replyTo: raw.reply_to_preview as MessageReplyPreview | undefined,
            };

            callbacks.onMessageUpdate?.(message);
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'DELETE',
            schema: 'public',
            table: 'messages',
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => {
            const oldRecord = payload.old as any;
            if (oldRecord?.id) {
              callbacks.onMessageDelete?.(oldRecord.id);
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'attachments',
          },
          async (payload) => {
            const raw = payload.new as any;
            if (!raw?.message_id) return;
            const resolved = await resolveAttachmentRows([raw]);
            if (resolved.length > 0) {
              const { messageId, ...att } = resolved[0];
              callbacks.onAttachmentInsert?.(messageId, att);
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'message_reactions',
          },
          () => {
            callbacks.onReactionChange?.();
          }
        )
        .subscribe();

      return channel;
    } catch (e) {
      console.warn('[ChatService] Realtime subscription error:', e);
      return null;
    }
  },

  /**
   * Add or toggle an emoji reaction
   */
  async toggleReaction(
    messageId: string,
    userId: string,
    emoji: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { data: existing } = await supabase
        .from('message_reactions')
        .select('id')
        .eq('message_id', messageId)
        .eq('user_id', userId)
        .eq('emoji', emoji)
        .maybeSingle();

      if (existing) {
        const { error } = await supabase
          .from('message_reactions')
          .delete()
          .eq('id', existing.id);

        return { success: !error, error: error?.message || null };
      } else {
        const { error } = await supabase
          .from('message_reactions')
          .insert({
            message_id: messageId,
            user_id: userId,
            emoji,
          });

        return { success: !error, error: error?.message || null };
      }
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to toggle reaction' };
    }
  },

  /**
   * Edit an existing message
   */
  async editMessage(
    messageId: string,
    senderId: string,
    newText: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('messages')
        .update({
          text: newText.trim(),
          is_edited: true,
          updated_at: new Date().toISOString(),
        })
        .eq('id', messageId)
        .eq('sender_id', senderId);

      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to edit message' };
    }
  },

  /**
   * Delete a message
   */
  async deleteMessage(messageId: string, senderId: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('messages')
        .delete()
        .eq('id', messageId)
        .eq('sender_id', senderId);

      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to delete message' };
    }
  },

  /**
   * Add a circle member to a group conversation in public.conversation_participants.
   */
  async addParticipantToConversation(
    conversationId: string,
    userId: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { data: existing, error: lookupError } = await supabase
        .from('conversation_participants')
        .select('user_id')
        .eq('conversation_id', conversationId)
        .eq('user_id', userId)
        .maybeSingle();

      if (lookupError) {
        return { success: false, error: lookupError.message };
      }
      if (existing) {
        return { success: true, error: null };
      }

      const { error } = await supabase
        .from('conversation_participants')
        .insert({
          conversation_id: conversationId,
          user_id: userId,
          role: 'member',
        });

      return {
        success: !error,
        error: error ? formatChatError(error, 'Failed to add member to group.') : null,
      };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to add member to group' };
    }
  },
};

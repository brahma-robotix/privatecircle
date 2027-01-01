import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { MediaStorageService } from './mediaStorageService';
import {
  User,
  LoveNote,
  RelationshipMilestone,
  MemoryItem,
  MemoryComment,
  CalendarEvent,
  CallLogRecord,
  CallType,
  LocationAuditRecord,
  LocationAuditAction,
  UserDeviceSession,
} from '../types';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value?: string | null): value is string =>
  Boolean(value && UUID_REGEX.test(value));

export const toSqlDateString = (value?: string): string => {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const parsed = value ? new Date(value) : new Date();
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().split('T')[0];
  }
  return new Date().toISOString().split('T')[0];
};

const isDirectMediaUrl = (value: string): boolean =>
  value.startsWith('http://') ||
  value.startsWith('https://') ||
  value.startsWith('blob:') ||
  value.startsWith('data:');

const formatDisplayDate = (iso?: string): string => {
  if (!iso) return 'Just now';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
};

const formatDisplayDateTime = (iso?: string): string => {
  if (!iso) return 'Just now';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

export interface CircleHydrationPayload {
  loveNotes: LoveNote[];
  milestones: RelationshipMilestone[];
  memories: MemoryItem[];
  calendarEvents: CalendarEvent[];
  callLogs: CallLogRecord[];
  locationAuditLog: LocationAuditRecord[];
  deviceSessions: UserDeviceSession[];
}

export const CircleDataService = {
  /**
   * Hydrate all non-chat circle feature data from Supabase in parallel.
   */
  async fetchAllCircleData(
    currentUser: User,
    users: User[]
  ): Promise<CircleHydrationPayload> {
    const [
      loveNotesRes,
      milestonesRes,
      memoriesRes,
      calendarRes,
      callLogsRes,
      auditRes,
      sessionsRes,
    ] = await Promise.all([
      this.fetchLoveNotes(users),
      this.fetchMilestones(),
      this.fetchMemories(users),
      this.fetchCalendarEvents(users),
      this.fetchCallLogs(currentUser.id, users),
      this.fetchLocationAuditLogs(users),
      this.fetchDeviceSessions(currentUser.id),
    ]);

    return {
      loveNotes: loveNotesRes.data,
      milestones: milestonesRes.data,
      memories: memoriesRes.data,
      calendarEvents: calendarRes.data,
      callLogs: callLogsRes.data,
      locationAuditLog: auditRes.data,
      deviceSessions: sessionsRes.data,
    };
  },

  // ---------------------------------------------------------------------------
  // Love Notes
  // ---------------------------------------------------------------------------
  async fetchLoveNotes(users: User[]): Promise<{ data: LoveNote[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { data: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('love_notes')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) return { data: [], error: error.message };

      const userById = new Map(users.map((u) => [u.id, u.name]));
      const notes: LoveNote[] = (data || []).map((row: any) => ({
        id: row.id,
        authorId: row.author_id,
        authorName: userById.get(row.author_id) || 'Partner',
        content: row.content,
        createdAt: formatDisplayDateTime(row.created_at),
        isFavorite: Boolean(row.is_favorite),
        pinned: Boolean(row.pinned),
      }));

      return { data: notes, error: null };
    } catch (err: any) {
      return { data: [], error: err.message || 'Failed to fetch love notes' };
    }
  },

  async createLoveNote(
    authorId: string,
    authorName: string,
    partnerId: string | undefined,
    content: string
  ): Promise<{ note: LoveNote | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { note: null, error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('love_notes')
        .insert({
          author_id: authorId,
          partner_id: isUuid(partnerId) ? partnerId : null,
          content: content.trim(),
        })
        .select('*')
        .single();

      if (error || !data) {
        return { note: null, error: error?.message || 'Failed to create love note' };
      }

      return {
        note: {
          id: data.id,
          authorId: data.author_id,
          authorName,
          content: data.content,
          createdAt: formatDisplayDateTime(data.created_at),
          isFavorite: Boolean(data.is_favorite),
          pinned: Boolean(data.pinned),
        },
        error: null,
      };
    } catch (err: any) {
      return { note: null, error: err.message || 'Failed to create love note' };
    }
  },

  async toggleFavoriteLoveNote(
    noteId: string,
    isFavorite: boolean
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(noteId)) {
      return { success: false, error: 'Invalid state or note ID' };
    }

    try {
      const { error } = await supabase
        .from('love_notes')
        .update({ is_favorite: isFavorite })
        .eq('id', noteId);

      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to update love note' };
    }
  },

  // ---------------------------------------------------------------------------
  // Relationship Milestones
  // ---------------------------------------------------------------------------
  async fetchMilestones(): Promise<{ data: RelationshipMilestone[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { data: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('relationship_milestones')
        .select('*')
        .order('date', { ascending: false });

      if (error) return { data: [], error: error.message };

      const milestones: RelationshipMilestone[] = (data || []).map((row: any) => ({
        id: row.id,
        title: row.title,
        date: row.date,
        icon: row.icon || '✨',
        category: row.category,
        description: row.description || '',
      }));

      return { data: milestones, error: null };
    } catch (err: any) {
      return { data: [], error: err.message || 'Failed to fetch milestones' };
    }
  },

  async createMilestone(
    userId: string,
    partnerId: string | undefined,
    milestone: Omit<RelationshipMilestone, 'id'>
  ): Promise<{ milestone: RelationshipMilestone | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { milestone: null, error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('relationship_milestones')
        .insert({
          user_id: userId,
          partner_id: isUuid(partnerId) ? partnerId : null,
          title: milestone.title.trim(),
          date: toSqlDateString(milestone.date),
          icon: milestone.icon || '✨',
          category: milestone.category,
          description: milestone.description.trim(),
        })
        .select('*')
        .single();

      if (error || !data) {
        return { milestone: null, error: error?.message || 'Failed to create milestone' };
      }

      return {
        milestone: {
          id: data.id,
          title: data.title,
          date: data.date,
          icon: data.icon,
          category: data.category,
          description: data.description || '',
        },
        error: null,
      };
    } catch (err: any) {
      return { milestone: null, error: err.message || 'Failed to create milestone' };
    }
  },

  // ---------------------------------------------------------------------------
  // Memories Vault, Comments & Reactions
  // ---------------------------------------------------------------------------
  async fetchMemories(users: User[]): Promise<{ data: MemoryItem[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { data: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data: memRows, error } = await supabase
        .from('memories')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) return { data: [], error: error.message };
      if (!memRows || memRows.length === 0) return { data: [], error: null };

      const memIds = memRows.map((m: any) => m.id);
      const [{ data: commentRows }, { data: reactionRows }] = await Promise.all([
        supabase.from('memory_comments').select('*').in('memory_id', memIds).order('created_at', { ascending: true }),
        supabase.from('memory_reactions').select('*').in('memory_id', memIds),
      ]);

      const userById = new Map(users.map((u) => [u.id, u.name]));

      const commentsMap: Record<string, MemoryComment[]> = {};
      (commentRows || []).forEach((row: any) => {
        if (!commentsMap[row.memory_id]) commentsMap[row.memory_id] = [];
        commentsMap[row.memory_id].push({
          id: row.id,
          authorId: row.author_id,
          authorName: userById.get(row.author_id) || 'Member',
          text: row.text,
          timestamp: formatDisplayDateTime(row.created_at),
        });
      });

      const reactionsMap: Record<string, Record<string, string[]>> = {};
      (reactionRows || []).forEach((row: any) => {
        if (!reactionsMap[row.memory_id]) reactionsMap[row.memory_id] = {};
        if (!reactionsMap[row.memory_id][row.emoji]) reactionsMap[row.memory_id][row.emoji] = [];
        reactionsMap[row.memory_id][row.emoji].push(row.user_id);
      });

      const memories: MemoryItem[] = await Promise.all(
        memRows.map(async (row: any) => {
          const rawUrl = row.url || '';
          const resolvedUrl =
            rawUrl && !isDirectMediaUrl(rawUrl)
              ? (await MediaStorageService.getSignedUrl(rawUrl)) || rawUrl
              : rawUrl;

          return {
            id: row.id,
            type: row.type,
            url: resolvedUrl,
            caption: row.caption || '',
            title: row.title || undefined,
            description: row.description || undefined,
            locationLabel: row.location_label || undefined,
            peopleIncluded: Array.isArray(row.people_included) ? row.people_included : undefined,
            visibility: row.visibility,
            sharedConversationId: row.shared_conversation_id || undefined,
            uploadedBy: row.uploaded_by,
            uploaderName: userById.get(row.uploaded_by) || 'Member',
            date: formatDisplayDate(row.date || row.created_at),
            album: row.album || 'All',
            durationSeconds: row.duration_seconds ? Number(row.duration_seconds) : undefined,
            reactions: reactionsMap[row.id] || {},
            comments: commentsMap[row.id] || [],
          };
        })
      );

      return { data: memories, error: null };
    } catch (err: any) {
      return { data: [], error: err.message || 'Failed to fetch memories' };
    }
  },

  async createMemory(
    userId: string,
    uploaderName: string,
    item: Omit<MemoryItem, 'id' | 'date'> & { filePath?: string }
  ): Promise<{ memory: MemoryItem | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { memory: null, error: 'Supabase client is not configured' };
    }

    try {
      const visibility = item.visibility || 'private';
      if (visibility === 'group' && !isUuid(item.sharedConversationId)) {
        return {
          memory: null,
          error: 'Please select a specific group conversation before sharing a memory with a group.',
        };
      }

      const { data, error } = await supabase
        .from('memories')
        .insert({
          uploaded_by: userId,
          type: item.type,
          url: item.filePath || item.url,
          caption: item.caption || '',
          title: item.title || '',
          description: item.description || '',
          location_label: item.locationLabel || '',
          people_included: item.peopleIncluded || [],
          visibility,
          shared_conversation_id: visibility === 'group' ? item.sharedConversationId : null,
          date: toSqlDateString(),
          album: item.album || 'All',
          duration_seconds: item.durationSeconds ?? null,
        })
        .select('*')
        .single();

      if (error || !data) {
        if (error?.code === '42501') {
          return {
            memory: null,
            error:
              error.message ||
              'Permission denied. Verify you own the uploaded file, your account is active, and you belong to the selected group.',
          };
        }
        return { memory: null, error: error?.message || 'Failed to save memory' };
      }

      return {
        memory: {
          ...item,
          id: data.id,
          visibility: data.visibility || visibility,
          album: data.album || item.album || 'All',
          sharedConversationId: data.shared_conversation_id || undefined,
          uploadedBy: data.uploaded_by,
          uploaderName,
          url: item.url,
          date: formatDisplayDate(data.date || data.created_at),
          reactions: {},
          comments: [],
        },
        error: null,
      };
    } catch (err: any) {
      return { memory: null, error: err.message || 'Failed to save memory' };
    }
  },

  async toggleMemoryReaction(
    memoryId: string,
    userId: string,
    emoji: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(memoryId)) {
      return { success: false, error: 'Invalid state or memory ID' };
    }

    try {
      const { data: existing } = await supabase
        .from('memory_reactions')
        .select('id')
        .eq('memory_id', memoryId)
        .eq('user_id', userId)
        .eq('emoji', emoji)
        .maybeSingle();

      if (existing) {
        const { error } = await supabase
          .from('memory_reactions')
          .delete()
          .eq('id', existing.id);
        return { success: !error, error: error?.message || null };
      }

      const { error } = await supabase
        .from('memory_reactions')
        .insert({ memory_id: memoryId, user_id: userId, emoji });
      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to toggle memory reaction' };
    }
  },

  async addMemoryComment(
    memoryId: string,
    authorId: string,
    authorName: string,
    text: string
  ): Promise<{ comment: MemoryComment | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(memoryId)) {
      return { comment: null, error: 'Invalid state or memory ID' };
    }

    try {
      const { data, error } = await supabase
        .from('memory_comments')
        .insert({
          memory_id: memoryId,
          author_id: authorId,
          text: text.trim(),
        })
        .select('*')
        .single();

      if (error || !data) {
        return { comment: null, error: error?.message || 'Failed to add comment' };
      }

      return {
        comment: {
          id: data.id,
          authorId: data.author_id,
          authorName,
          text: data.text,
          timestamp: formatDisplayDateTime(data.created_at),
        },
        error: null,
      };
    } catch (err: any) {
      return { comment: null, error: err.message || 'Failed to add comment' };
    }
  },

  async deleteMemory(
    memoryId: string,
    userId: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(memoryId)) {
      return { success: false, error: 'Invalid state or memory ID' };
    }

    try {
      const { error } = await supabase
        .from('memories')
        .delete()
        .eq('id', memoryId)
        .eq('uploaded_by', userId);
      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to delete memory' };
    }
  },

  // ---------------------------------------------------------------------------
  // Calendar Events
  // ---------------------------------------------------------------------------
  async fetchCalendarEvents(users: User[]): Promise<{ data: CalendarEvent[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { data: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('calendar_events')
        .select('*')
        .order('date', { ascending: true });

      if (error) return { data: [], error: error.message };

      const userById = new Map(users.map((u) => [u.id, u.name]));
      const events: CalendarEvent[] = (data || []).map((row: any) => ({
        id: row.id,
        title: row.title,
        date: row.date,
        time: row.time || undefined,
        description: row.description || '',
        category: row.category,
        reminder: row.reminder || 'none',
        ownerId: row.owner_id,
        ownerName: userById.get(row.owner_id) || 'Member',
        visibility: row.visibility || 'partner',
        isCountdown: Boolean(row.is_countdown),
      }));

      return { data: events, error: null };
    } catch (err: any) {
      return { data: [], error: err.message || 'Failed to fetch calendar events' };
    }
  },

  async createCalendarEvent(
    ownerId: string,
    ownerName: string,
    event: Omit<CalendarEvent, 'id' | 'ownerId' | 'ownerName'>
  ): Promise<{ event: CalendarEvent | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { event: null, error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('calendar_events')
        .insert({
          owner_id: ownerId,
          title: event.title.trim(),
          date: toSqlDateString(event.date),
          time: event.time || null,
          description: event.description || '',
          category: event.category,
          reminder: event.reminder || 'none',
          visibility: event.visibility || 'partner',
          is_countdown: Boolean(event.isCountdown),
        })
        .select('*')
        .single();

      if (error || !data) {
        return { event: null, error: error?.message || 'Failed to create calendar event' };
      }

      return {
        event: {
          id: data.id,
          title: data.title,
          date: data.date,
          time: data.time || undefined,
          description: data.description || '',
          category: data.category,
          reminder: data.reminder,
          ownerId: data.owner_id,
          ownerName,
          visibility: data.visibility,
          isCountdown: Boolean(data.is_countdown),
        },
        error: null,
      };
    } catch (err: any) {
      return { event: null, error: err.message || 'Failed to create calendar event' };
    }
  },

  async updateCalendarEvent(
    id: string,
    ownerId: string,
    updates: Partial<CalendarEvent>
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(id)) {
      return { success: false, error: 'Invalid state or event ID' };
    }

    const payload: Record<string, any> = {};
    if (updates.title !== undefined) payload.title = updates.title;
    if (updates.date !== undefined) payload.date = toSqlDateString(updates.date);
    if (updates.time !== undefined) payload.time = updates.time || null;
    if (updates.description !== undefined) payload.description = updates.description;
    if (updates.category !== undefined) payload.category = updates.category;
    if (updates.reminder !== undefined) payload.reminder = updates.reminder;
    if (updates.visibility !== undefined) payload.visibility = updates.visibility;
    if (updates.isCountdown !== undefined) payload.is_countdown = updates.isCountdown;

    try {
      const { error } = await supabase
        .from('calendar_events')
        .update(payload)
        .eq('id', id)
        .eq('owner_id', ownerId);
      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to update calendar event' };
    }
  },

  async deleteCalendarEvent(
    id: string,
    ownerId: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(id)) {
      return { success: false, error: 'Invalid state or event ID' };
    }

    try {
      const { error } = await supabase
        .from('calendar_events')
        .delete()
        .eq('id', id)
        .eq('owner_id', ownerId);
      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to delete calendar event' };
    }
  },

  // ---------------------------------------------------------------------------
  // Call Logs
  // ---------------------------------------------------------------------------
  async fetchCallLogs(
    currentUserId: string,
    users: User[]
  ): Promise<{ data: CallLogRecord[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { data: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('call_logs')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) return { data: [], error: error.message };

      const userById = new Map(users.map((u) => [u.id, u.name]));
      const logs: CallLogRecord[] = (data || []).map((row: any) => {
        const isOutgoing = row.caller_id === currentUserId;
        const partnerId = isOutgoing ? row.receiver_id : row.caller_id;
        return {
          id: row.id,
          partnerId,
          partnerName: userById.get(partnerId) || 'Circle Member',
          callType: row.call_type,
          direction: isOutgoing ? 'outgoing' : 'incoming',
          status: row.status,
          durationSeconds: Number(row.duration_seconds || 0),
          timestamp: formatDisplayDateTime(row.created_at),
        };
      });

      return { data: logs, error: null };
    } catch (err: any) {
      return { data: [], error: err.message || 'Failed to fetch call logs' };
    }
  },

  async createCallLog(params: {
    callerId: string;
    receiverId: string;
    conversationId?: string | null;
    callType: CallType;
    direction: 'outgoing' | 'incoming';
    status: 'completed' | 'missed';
    durationSeconds: number;
  }): Promise<{ log: CallLogRecord | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(params.receiverId)) {
      return { log: null, error: 'Supabase client is not configured or receiver is invalid' };
    }

    try {
      const { data, error } = await supabase
        .from('call_logs')
        .insert({
          caller_id: params.callerId,
          receiver_id: params.receiverId,
          conversation_id: isUuid(params.conversationId) ? params.conversationId : null,
          call_type: params.callType,
          direction: params.direction,
          status: params.status,
          duration_seconds: params.durationSeconds,
        })
        .select('*')
        .single();

      if (error || !data) {
        return { log: null, error: error?.message || 'Failed to record call log' };
      }

      return {
        log: {
          id: data.id,
          partnerId: params.receiverId,
          partnerName: 'Circle Member',
          callType: data.call_type,
          direction: data.direction,
          status: data.status,
          durationSeconds: Number(data.duration_seconds || 0),
          timestamp: formatDisplayDateTime(data.created_at),
        },
        error: null,
      };
    } catch (err: any) {
      return { log: null, error: err.message || 'Failed to record call log' };
    }
  },

  // ---------------------------------------------------------------------------
  // Location Audit Logs
  // ---------------------------------------------------------------------------
  async fetchLocationAuditLogs(
    users: User[]
  ): Promise<{ data: LocationAuditRecord[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { data: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('location_audit_logs')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) return { data: [], error: error.message };

      const userById = new Map(users.map((u) => [u.id, u.name]));
      const records: LocationAuditRecord[] = (data || []).map((row: any) => ({
        id: row.id,
        userId: row.user_id,
        userName: userById.get(row.user_id) || 'Member',
        action: row.action,
        timestamp: formatDisplayDateTime(row.created_at),
        details: row.details || '',
      }));

      return { data: records, error: null };
    } catch (err: any) {
      return { data: [], error: err.message || 'Failed to fetch location audit logs' };
    }
  },

  async createLocationAuditLog(
    userId: string,
    action: LocationAuditAction,
    details: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(userId)) {
      return { success: false, error: 'Invalid state or user ID' };
    }

    try {
      const { error } = await supabase
        .from('location_audit_logs')
        .insert({
          user_id: userId,
          action,
          details,
        });
      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to log location audit' };
    }
  },

  // ---------------------------------------------------------------------------
  // Device Sessions
  // ---------------------------------------------------------------------------
  async fetchDeviceSessions(
    userId: string
  ): Promise<{ data: UserDeviceSession[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { data: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase
        .from('user_device_sessions')
        .select('*')
        .eq('user_id', userId)
        .order('last_active', { ascending: false });

      if (error) return { data: [], error: error.message };

      const sessions: UserDeviceSession[] = (data || []).map((row: any) => ({
        id: row.id,
        userId: row.user_id,
        deviceName: row.device_name,
        browser: row.browser,
        lastActive: formatDisplayDateTime(row.last_active),
        approxLocation: row.approx_location || '',
        isCurrent: Boolean(row.is_current),
      }));

      return { data: sessions, error: null };
    } catch (err: any) {
      return { data: [], error: err.message || 'Failed to fetch device sessions' };
    }
  },

  async deleteDeviceSession(
    sessionId: string,
    userId: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !isUuid(sessionId)) {
      return { success: false, error: 'Invalid state or session ID' };
    }

    try {
      const { error } = await supabase
        .from('user_device_sessions')
        .delete()
        .eq('id', sessionId)
        .eq('user_id', userId);
      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to delete device session' };
    }
  },

  async deleteOtherDeviceSessions(
    userId: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('user_device_sessions')
        .delete()
        .eq('user_id', userId)
        .eq('is_current', false);
      return { success: !error, error: error?.message || null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to revoke other device sessions' };
    }
  },
};

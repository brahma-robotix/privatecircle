import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { AvatarService } from './avatarService';

export interface TrustedContactItem {
  id: string;
  peerId: string;
  peerName: string;
  peerAvatarBg: string;
  peerAvatarUrl?: string;
  status: 'pending' | 'accepted' | 'rejected';
  direction: 'incoming' | 'outgoing';
  createdAt: string;
  acceptedAt?: string;
}

export interface BlockedUserItem {
  blockedId: string;
  name: string;
  avatarBg: string;
  avatarUrl?: string;
  createdAt: string;
}

export function formatContactsError(error: any, fallback = 'Unable to update trusted contacts.'): string {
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
    return 'Trusted-contact RPCs require Migration 20 (20-chat-direct-messaging-and-privacy.sql) to be applied first.';
  }
  if (code === '42501' || lower.includes('permission denied') || lower.includes('not authorized')) {
    return raw || 'You are not authorized to perform this contact action.';
  }
  if (lower.includes('valid email')) {
    return 'Please enter a valid email address.';
  }
  return raw || fallback;
}

export const ContactsService = {
  async listTrustedContacts(): Promise<{ contacts: TrustedContactItem[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { contacts: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase.rpc('list_my_trusted_contacts');
      if (error) {
        return { contacts: [], error: formatContactsError(error, 'Failed to load trusted contacts.') };
      }

      const rawList = Array.isArray(data) ? data : [];
      const hydrated = await AvatarService.hydrateUserAvatars(
        rawList.map((row: Record<string, any>) => ({
          id: row.peer_id,
          name: row.peer_name || 'Circle Member',
          email: '',
          role: 'member' as const,
          status: 'active' as const,
          avatarBg: row.peer_avatar_bg || '#6366f1',
          avatarPath: row.peer_avatar_url || undefined,
          avatarUrl: undefined,
        }))
      );
      const avatarById = new Map(hydrated.map((u) => [u.id, u.avatarUrl]));

      const contacts: TrustedContactItem[] = rawList.map((row: Record<string, any>) => ({
        id: row.id,
        peerId: row.peer_id,
        peerName: row.peer_name || 'Circle Member',
        peerAvatarBg: row.peer_avatar_bg || '#6366f1',
        peerAvatarUrl: avatarById.get(row.peer_id),
        status: row.status,
        direction: row.direction === 'incoming' ? 'incoming' : 'outgoing',
        createdAt: row.created_at ? new Date(row.created_at).toLocaleString() : '',
        acceptedAt: row.accepted_at ? new Date(row.accepted_at).toLocaleString() : undefined,
      }));

      return { contacts, error: null };
    } catch (err: any) {
      return { contacts: [], error: formatContactsError(err, 'Failed to load trusted contacts.') };
    }
  },

  async listBlockedUsers(): Promise<{ blocked: BlockedUserItem[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { blocked: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase.rpc('list_my_blocked_users');
      if (error) {
        return { blocked: [], error: formatContactsError(error, 'Failed to load blocked users.') };
      }

      const rawList = Array.isArray(data) ? data : [];
      const hydrated = await AvatarService.hydrateUserAvatars(
        rawList.map((row: Record<string, any>) => ({
          id: row.blocked_id,
          name: row.name || 'Blocked User',
          email: '',
          role: 'member' as const,
          status: 'active' as const,
          avatarBg: row.avatar_bg || '#64748b',
          avatarPath: row.avatar_url || undefined,
          avatarUrl: undefined,
        }))
      );
      const avatarById = new Map(hydrated.map((u) => [u.id, u.avatarUrl]));

      const blocked: BlockedUserItem[] = rawList.map((row: Record<string, any>) => ({
        blockedId: row.blocked_id,
        name: row.name || 'Blocked User',
        avatarBg: row.avatar_bg || '#64748b',
        avatarUrl: avatarById.get(row.blocked_id),
        createdAt: row.created_at ? new Date(row.created_at).toLocaleString() : '',
      }));

      return { blocked, error: null };
    } catch (err: any) {
      return { blocked: [], error: formatContactsError(err, 'Failed to load blocked users.') };
    }
  },

  async sendRequestByEmail(email: string): Promise<{ message: string | null; error: string | null }> {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return { message: null, error: 'Please enter a valid email address.' };
    }

    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { message: null, error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase.rpc('request_trusted_contact_by_email', {
        p_email: cleanEmail,
      });
      if (error) {
        return { message: null, error: formatContactsError(error, 'Failed to send request.') };
      }
      return {
        message:
          typeof data === 'string' && data.trim()
            ? data.trim()
            : 'If that email belongs to an active PrivateCircle member, a trusted-contact request is now pending.',
        error: null,
      };
    } catch (err: any) {
      return { message: null, error: formatContactsError(err, 'Failed to send request.') };
    }
  },

  async acceptRequest(requestId: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase.rpc('accept_trusted_contact_request', {
        p_request_id: requestId,
      });
      return {
        success: !error,
        error: error ? formatContactsError(error, 'Failed to accept request.') : null,
      };
    } catch (err: any) {
      return { success: false, error: formatContactsError(err, 'Failed to accept request.') };
    }
  },

  async rejectRequest(requestId: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase.rpc('reject_trusted_contact_request', {
        p_request_id: requestId,
      });
      return {
        success: !error,
        error: error ? formatContactsError(error, 'Failed to reject request.') : null,
      };
    } catch (err: any) {
      return { success: false, error: formatContactsError(err, 'Failed to reject request.') };
    }
  },

  async removeContact(requestId: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('trusted_contacts')
        .delete()
        .eq('id', requestId);
      return {
        success: !error,
        error: error ? formatContactsError(error, 'Failed to remove contact.') : null,
      };
    } catch (err: any) {
      return { success: false, error: formatContactsError(err, 'Failed to remove contact.') };
    }
  },

  async blockUser(
    blockerId: string,
    targetUserId: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('user_blocks')
        .insert({ blocker_id: blockerId, blocked_id: targetUserId });
      return {
        success: !error,
        error: error ? formatContactsError(error, 'Failed to block user.') : null,
      };
    } catch (err: any) {
      return { success: false, error: formatContactsError(err, 'Failed to block user.') };
    }
  },

  async unblockUser(
    blockerId: string,
    targetUserId: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('user_blocks')
        .delete()
        .eq('blocker_id', blockerId)
        .eq('blocked_id', targetUserId);
      return {
        success: !error,
        error: error ? formatContactsError(error, 'Failed to unblock user.') : null,
      };
    } catch (err: any) {
      return { success: false, error: formatContactsError(err, 'Failed to unblock user.') };
    }
  },
};

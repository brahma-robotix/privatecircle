import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { User, Invitation, UserRole, UserStatus } from '../types';
import { mapProfileToUser } from './authService';
import { AvatarService } from './avatarService';

export interface CreateMemberInvitationLinkResult {
  invitation: Invitation | null;
  token: string | null;
  error: string | null;
}

export type DisplayInvitationStatus = 'pending' | 'used' | 'expired' | 'revoked';

export const INVITATION_EXPIRY_HOURS = 48;

export function buildInvitationLink(baseUrl: string, token: string): string {
  const cleanBase = (baseUrl || '').trim().replace(/\/+$/, '');
  return `${cleanBase}/?token=${encodeURIComponent(token)}`;
}

export function buildInvitationShareUrls(link: string) {
  const shareText = `You're invited to join our PrivateCircle! Use this one-time link within 48 hours: ${link}`;
  return {
    whatsapp: `https://wa.me/?text=${encodeURIComponent(shareText)}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(
      "You're invited to join our PrivateCircle! This single-use link expires in 48 hours."
    )}`,
    shareText,
  };
}

/**
 * Resolves the effective display status of an invitation using timestamps as well as status.
 */
export function resolveInvitationStatus(
  inv: Pick<Invitation, 'status' | 'expiresAtIso' | 'usedAt' | 'revokedAt'>,
  nowMs = Date.now()
): DisplayInvitationStatus {
  if (inv.revokedAt || inv.status === 'revoked' || inv.status === 'rejected') {
    return 'revoked';
  }
  if (inv.usedAt || inv.status === 'used' || inv.status === 'approved') {
    return 'used';
  }
  if (inv.expiresAtIso) {
    const expiresMs = Date.parse(inv.expiresAtIso);
    if (!Number.isNaN(expiresMs) && expiresMs <= nowMs) {
      return 'expired';
    }
  }
  if (inv.status === 'expired') {
    return 'expired';
  }
  return 'pending';
}

/**
 * Normalize RPC error messages from invitation RPCs without exposing tokens.
 */
export function formatMemberInvitationError(error: any): string {
  if (!error) return 'Failed to process invitation.';
  const raw = typeof error === 'string' ? error : error.message || '';
  const code = typeof error === 'object' && error?.code ? String(error.code) : '';
  const lower = raw.toLowerCase();

  if (
    code === '42501' ||
    lower.includes('permission denied') ||
    lower.includes('unauthorized') ||
    lower.includes('not authorized') ||
    lower.includes('administrator access required') ||
    lower.includes('only an active administrator') ||
    lower.includes('only active admin') ||
    lower.includes('admin access required') ||
    lower.includes('must be an active admin')
  ) {
    return 'Unauthorized: only active circle administrators can manage invitations.';
  }

  if (lower.includes('already been used')) {
    return 'Cannot revoke an invitation that has already been used.';
  }
  if (lower.includes('already been revoked')) {
    return 'This invitation has already been revoked.';
  }
  if (lower.includes('already expired')) {
    return 'This invitation has already expired.';
  }

  if (
    code === '23505' ||
    lower.includes('duplicate') ||
    lower.includes('already exists') ||
    lower.includes('already invited') ||
    lower.includes('pending invitation') ||
    lower.includes('already registered') ||
    lower.includes('already a member')
  ) {
    return 'A duplicate or active invitation/account already exists.';
  }

  return raw || 'Failed to process invitation.';
}

export function maskInvitationToken(token?: string | null): string {
  const clean = (token || '').trim();
  if (clean.length <= 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

function mapInvitationRow(row: Record<string, any>): Invitation {
  const createdIso = row.created_at || undefined;
  const expiresIso = row.expires_at || undefined;
  const usedIso = row.used_at || undefined;
  const revokedIso = row.revoked_at || undefined;
  const maskedToken =
    typeof row.masked_token === 'string' && row.masked_token.trim()
      ? row.masked_token.trim()
      : typeof row.token_hint === 'string' && row.token_hint.trim()
        ? row.token_hint.trim()
        : '••••';
  return {
    id: row.id,
    email: row.email || undefined,
    invitedBy: row.invited_by || 'Admin',
    maskedToken,
    status: row.status || 'pending',
    createdAt: createdIso ? new Date(createdIso).toLocaleString() : new Date().toLocaleString(),
    createdAtIso: createdIso,
    expiresAt: expiresIso ? new Date(expiresIso).toLocaleString() : 'In 48 hours',
    expiresAtIso: expiresIso,
    usedAt: usedIso ? new Date(usedIso).toLocaleString() : undefined,
    revokedAt: revokedIso ? new Date(revokedIso).toLocaleString() : undefined,
  };
}

function extractCreatedInvitation(
  data: unknown
): { invitation: Invitation; token: string } | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (row && typeof row === 'object') {
    const rec = row as Record<string, any>;
    const token =
      typeof rec.token === 'string' && rec.token.trim()
        ? rec.token.trim()
        : '';
    if (!token) return null;
    const invitation = mapInvitationRow({
      id: rec.id || `inv-${Date.now()}`,
      masked_token: rec.masked_token || maskInvitationToken(token),
      created_at: rec.created_at || new Date().toISOString(),
      expires_at:
        rec.expires_at ||
        new Date(Date.now() + INVITATION_EXPIRY_HOURS * 60 * 60 * 1000).toISOString(),
      status: rec.status || 'pending',
    });
    return { invitation, token };
  }
  if (typeof row === 'string' && row.trim()) {
    const now = new Date();
    const token = row.trim();
    const invitation = mapInvitationRow({
      id: `inv-${Date.now()}`,
      masked_token: maskInvitationToken(token),
      created_at: now.toISOString(),
      expires_at: new Date(now.getTime() + INVITATION_EXPIRY_HOURS * 60 * 60 * 1000).toISOString(),
      status: 'pending',
    });
    return { invitation, token };
  }
  return null;
}

export const AdminService = {
  /**
   * Fetch all registered circle profiles from public.profiles
   */
  async fetchCircleMembers(): Promise<{ users: User[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { users: [], error: 'Supabase client is not configured' };
    }

    try {
      const [{ data, error }, { data: sharedLocations }] = await Promise.all([
        supabase
          .from('admin_directory')
          .select('*')
          .order('created_at', { ascending: true }),
        supabase
          .from('shared_locations')
          .select('id, location_settings'),
      ]);

      if (error) {
        return { users: [], error: error.message };
      }

      const sharedLocationById = new Map(
        (sharedLocations || [])
          .filter((row) => row.location_settings?.enabled === true)
          .map((row) => [row.id, row.location_settings])
      );
      const users: User[] = (data || []).map((row) => mapProfileToUser({
        ...row,
        // Only attach location data returned by the consent-filtered shared_locations view.
        location_settings: sharedLocationById.get(row.id) || {
          enabled: false,
          audience: 'off',
          duration: 'always',
        },
      }));
      const hydrated = await AvatarService.hydrateUserAvatars(users);
      return { users: hydrated, error: null };
    } catch (err: any) {
      return { users: [], error: err.message || 'Failed to fetch circle members' };
    }
  },

  /**
   * Fetch all invitations via the admin-only RPC with server-computed statuses.
   */
  async fetchInvitations(): Promise<{ invitations: Invitation[]; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { invitations: [], error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase.rpc('list_member_invitations');

      if (error) {
        return { invitations: [], error: formatMemberInvitationError(error) };
      }

      const invitations: Invitation[] = (Array.isArray(data) ? data : []).map((row) =>
        mapInvitationRow(row)
      );

      return { invitations, error: null };
    } catch (err: any) {
      return { invitations: [], error: formatMemberInvitationError(err) };
    }
  },

  /**
   * Generate a unique, single-use, 48-hour member invitation link via admin-only RPC.
   * No invitee email address is required.
   */
  async createMemberInvitationLink(): Promise<CreateMemberInvitationLinkResult> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { invitation: null, token: null, error: 'Supabase client is not configured' };
    }

    try {
      const { data, error } = await supabase.rpc('create_member_invitation_link');

      if (error) {
        return { invitation: null, token: null, error: formatMemberInvitationError(error) };
      }

      const extracted = extractCreatedInvitation(data);
      if (!extracted) {
        return {
          invitation: null,
          token: null,
          error: 'Invitation link could not be issued. Please verify your administrator permissions.',
        };
      }

      return { invitation: extracted.invitation, token: extracted.token, error: null };
    } catch (err: any) {
      return { invitation: null, token: null, error: formatMemberInvitationError(err) };
    }
  },

  /**
   * Revoke an unused, unexpired invitation via admin-only RPC.
   */
  async revokeMemberInvitation(
    id: string
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase.rpc('revoke_member_invitation', {
        p_invitation_id: id,
      });

      if (error) {
        return { success: false, error: formatMemberInvitationError(error) };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: formatMemberInvitationError(err) };
    }
  },

  /**
   * Approve or reject a pending invitation
   */
  async updateInvitationStatus(
    id: string,
    status: 'approved' | 'rejected'
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('invitations')
        .update({ status })
        .eq('id', id);

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to update invitation status' };
    }
  },

  /**
   * Delete / revoke an invitation
   */
  async deleteInvitation(id: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase
        .from('invitations')
        .delete()
        .eq('id', id);

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to delete invitation' };
    }
  },

  /**
   * Toggle a member's active vs suspended status in public.profiles
   */
  async toggleUserSuspension(
    userId: string,
    newStatus: UserStatus
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { data: profile, error: fetchError } = await supabase
        .from('admin_directory')
        .select('role')
        .eq('id', userId)
        .single();

      if (fetchError || !profile) {
        return { success: false, error: fetchError?.message || 'Profile not found' };
      }

      const { error } = await supabase.rpc('admin_set_profile_access', {
        p_user_id: userId,
        p_role: profile.role,
        p_status: newStatus,
      });

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to update member status' };
    }
  },

  /**
   * Update a member's role (admin vs member)
   */
  async updateUserRole(
    userId: string,
    newRole: UserRole
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { data: profile, error: fetchError } = await supabase
        .from('admin_directory')
        .select('status')
        .eq('id', userId)
        .single();

      if (fetchError || !profile) {
        return { success: false, error: fetchError?.message || 'Profile not found' };
      }

      const { error } = await supabase.rpc('admin_set_profile_access', {
        p_user_id: userId,
        p_role: newRole,
        p_status: profile.status,
      });

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to update member role' };
    }
  },
};

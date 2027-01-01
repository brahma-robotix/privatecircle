import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AdminService,
  buildInvitationLink,
  buildInvitationShareUrls,
  resolveInvitationStatus,
} from './adminService';
import * as supabaseClientModule from './supabaseClient';

describe('AdminService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('handles unconfigured Supabase client gracefully', async () => {
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(false);

    const membersRes = await AdminService.fetchCircleMembers();
    expect(membersRes.error).toBe('Supabase client is not configured');
    expect(membersRes.users).toEqual([]);

    const invitesRes = await AdminService.fetchInvitations();
    expect(invitesRes.error).toBe('Supabase client is not configured');
    expect(invitesRes.invitations).toEqual([]);

    const createRes = await AdminService.createMemberInvitationLink();
    expect(createRes.error).toBe('Supabase client is not configured');
    expect(createRes.token).toBeNull();

    const revokeRes = await AdminService.revokeMemberInvitation('inv-1');
    expect(revokeRes.success).toBe(false);
    expect(revokeRes.error).toBe('Supabase client is not configured');
  });

  it('calls create_member_invitation_link without email and neither logs nor saves the token', async () => {
    localStorage.clear();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const issuedToken = 'AABBCCDDEEFF00112233445566778899';
    const createdAt = '2027-01-01T08:00:00Z';
    const expiresAt = '2027-01-03T08:00:00Z';
    const mockRpc = vi.fn().mockResolvedValue({
      data: [{ id: 'inv-uuid-1', token: issuedToken, masked_token: '••••8899', created_at: createdAt, expires_at: expiresAt, status: 'pending' }],
      error: null,
    });

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({ rpc: mockRpc } as any);

    const res = await AdminService.createMemberInvitationLink();
    expect(res.error).toBeNull();
    expect(res.token).toBe(issuedToken);
    expect(res.invitation?.id).toBe('inv-uuid-1');
    expect(res.invitation?.maskedToken).toBe('••••8899');
    expect(JSON.stringify(res.invitation)).not.toContain(issuedToken);
    expect(res.invitation?.expiresAtIso).toBe(expiresAt);
    expect(mockRpc).toHaveBeenCalledWith('create_member_invitation_link');

    expect(localStorage.length).toBe(0);
    const allLogs = [logSpy, infoSpy, warnSpy, errSpy].flatMap((s) => s.mock.calls.flat()).join(' ');
    expect(allLogs).not.toContain(issuedToken);
  });

  it('lists invitations via list_member_invitations and revokes via revoke_member_invitation', async () => {
    const mockRpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          {
            id: 'inv-1',
            masked_token: '••••TOK1',
            created_at: '2027-01-01T08:00:00Z',
            expires_at: '2027-01-03T08:00:00Z',
            status: 'pending',
          },
          {
            id: 'inv-2',
            masked_token: '••••TOK2',
            created_at: '2026-12-28T08:00:00Z',
            expires_at: '2026-12-30T08:00:00Z',
            status: 'expired',
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({ rpc: mockRpc } as any);

    const listRes = await AdminService.fetchInvitations();
    expect(listRes.error).toBeNull();
    expect(listRes.invitations).toHaveLength(2);
    expect(mockRpc).toHaveBeenCalledWith('list_member_invitations');

    const revokeRes = await AdminService.revokeMemberInvitation('inv-1');
    expect(revokeRes).toEqual({ success: true, error: null });
    expect(mockRpc).toHaveBeenCalledWith('revoke_member_invitation', { p_invitation_id: 'inv-1' });
  });

  it('computes effective status (Pending, Used, Expired, Revoked) and share links accurately', () => {
    const nowMs = Date.parse('2027-01-02T00:00:00Z');
    expect(resolveInvitationStatus({ status: 'pending', expiresAtIso: '2027-01-03T00:00:00Z' }, nowMs)).toBe('pending');
    expect(resolveInvitationStatus({ status: 'pending', expiresAtIso: '2027-01-01T23:59:59Z' }, nowMs)).toBe('expired');
    expect(resolveInvitationStatus({ status: 'used', usedAt: '2027-01-01T12:00:00Z' }, nowMs)).toBe('used');
    expect(resolveInvitationStatus({ status: 'revoked', revokedAt: '2027-01-01T12:00:00Z' }, nowMs)).toBe('revoked');

    const link = buildInvitationLink('https://circle.example.com/', 'TOK ABC');
    expect(link).toBe('https://circle.example.com/?token=TOK%20ABC');
    const share = buildInvitationShareUrls(link);
    expect(share.whatsapp).toContain('https://wa.me/?text=');
    expect(share.telegram).toContain('https://t.me/share/url?url=');
  });

  it('maps unauthorized, used, revoked, and expired invitation RPC errors clearly', async () => {
    const mockRpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: { code: '42501', message: 'permission denied for function create_member_invitation_link' },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { message: 'Cannot revoke an invitation that has already been used' },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { message: 'This invitation has already been revoked' },
      })
      .mockResolvedValueOnce({
        data: null,
        error: { message: 'This invitation has already expired' },
      });

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({ rpc: mockRpc } as any);

    const unauthRes = await AdminService.createMemberInvitationLink();
    expect(unauthRes.token).toBeNull();
    expect(unauthRes.error).toContain('Unauthorized');

    expect((await AdminService.revokeMemberInvitation('inv-u')).error).toContain('already been used');
    expect((await AdminService.revokeMemberInvitation('inv-r')).error).toContain('already been revoked');
    expect((await AdminService.revokeMemberInvitation('inv-e')).error).toContain('already expired');
  });
});

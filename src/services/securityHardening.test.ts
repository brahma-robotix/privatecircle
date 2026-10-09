import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthService, mapProfileToUser } from './authService';
import { AdminService } from './adminService';
import { MediaStorageService } from './mediaStorageService';
import * as supabaseClientModule from './supabaseClient';

describe('Security Hardening & Access Control Verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Role Escalation & Privilege Boundary Tests', () => {
    it('ensures regular member profiles cannot be mapped as admin without explicit database role', () => {
      const regularUserPayload = {
        id: 'user-regular-1',
        email: 'attacker@private.test',
        name: 'Attacker',
        role: undefined, // Missing or omitted
        status: 'active',
      };

      const user = mapProfileToUser(regularUserPayload);
      expect(user.role).toBe('member');
      expect(user.role).not.toBe('admin');
    });

    it('blocks non-admin users from invoking AdminService operations', async () => {
      // Mock Supabase returning an authorization error (such as 42501 error from PostgreSQL RPC)
      const mockRpc = vi.fn().mockResolvedValue({
        data: null,
        error: { message: 'Administrator access required', code: '42501' },
      });

      const mockSupabase = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: { role: 'member', status: 'active' },
                error: null,
              }),
            }),
          }),
        }),
        rpc: mockRpc,
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const updateRoleRes = await AdminService.updateUserRole('user-target-1', 'admin');
      expect(updateRoleRes.success).toBe(false);
      expect(updateRoleRes.error).toContain('Administrator access required');
      expect(mockRpc).toHaveBeenCalledWith('admin_update_profile_access', expect.objectContaining({
        target_user_id: 'user-target-1',
        new_role: 'admin',
      }));
    });

    it('rejects promotion if profile lookup fails in admin_directory view', async () => {
      const mockSupabase = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: null,
                error: { message: 'Row not found in admin_directory' },
              }),
            }),
          }),
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const res = await AdminService.updateUserRole('user-nonexistent', 'admin');
      expect(res.success).toBe(false);
      expect(res.error).toBe('Row not found in admin_directory');
    });
  });

  describe('2. Suspended User Access Prevention', () => {
    it('blocks suspended accounts during signUp profile verification and terminates session', async () => {
      const mockSignOut = vi.fn().mockResolvedValue({ error: null });
      const mockSupabase = {
        rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
        auth: {
          signUp: vi.fn().mockResolvedValue({
            data: {
              user: { id: 'suspended-user-id' },
              session: { access_token: 'fake-token' },
            },
            error: null,
          }),
          signOut: mockSignOut,
        },
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: 'suspended-user-id',
                  email: 'suspended@private.test',
                  role: 'member',
                  status: 'suspended', // Suspended account
                },
                error: null,
              }),
            }),
          }),
        }),
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);
      vi.spyOn(AuthService, 'fetchProfile').mockResolvedValue({
        id: 'suspended-user-id',
        status: 'suspended',
      });

      const result = await AuthService.signUp(
        'suspended@private.test',
        'Password123!',
        'Suspended Member',
        'VALID-INVITE'
      );

      expect(result.user).toBeNull();
      expect(result.session).toBeNull();
      expect(result.error).toContain('could not verify the new account profile');
      expect(mockSignOut).toHaveBeenCalled();
    });

    it('enforces suspended status check in updateUserSuspension', async () => {
      const mockRpc = vi.fn().mockResolvedValue({
        data: null,
        error: null,
      });

      const mockSupabase = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: { role: 'member', status: 'active' },
                error: null,
              }),
            }),
          }),
        }),
        rpc: mockRpc,
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const res = await AdminService.toggleUserSuspension('target-user-id', 'suspended');
      expect(res.success).toBe(true);
      expect(mockRpc).toHaveBeenCalledWith('admin_update_profile_access', {
        target_user_id: 'target-user-id',
        new_role: 'member',
        new_status: 'suspended',
      });
    });
  });

  describe('3. Invitation Abuse & Tamper Resistance', () => {
    it('rejects invitation verification when code or email is empty or whitespace', async () => {
      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);

      const emptyCode = await AuthService.verifyInvitationCode('', 'valid@example.com');
      expect(emptyCode.valid).toBe(false);
      expect(emptyCode.error).toContain('Enter the invitation code');

      const emptyEmail = await AuthService.verifyInvitationCode('SOMECODE', '   ');
      expect(emptyEmail.valid).toBe(false);
      expect(emptyEmail.error).toContain('Enter the invitation code');
    });

    it('invokes RPC verify_invitation_code with sanitized uppercase code and lowercase email', async () => {
      const mockRpc = vi.fn().mockResolvedValue({
        data: true,
        error: null,
      });

      const mockSupabase = {
        rpc: mockRpc,
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const result = await AuthService.verifyInvitationCode('  invite-abc-123  ', '  Alice@Domain.Com ');
      expect(result.valid).toBe(true);
      expect(mockRpc).toHaveBeenCalledWith('verify_invitation_code', {
        p_code: 'INVITE-ABC-123',
        p_email: 'alice@domain.com',
      });
    });

    it('rejects signup if invitation verification returns invalid or mismatched email', async () => {
      const mockRpc = vi.fn().mockResolvedValue({
        data: false, // RPC returned false (invalid, expired, or email mismatch)
        error: null,
      });

      const mockSupabase = {
        rpc: mockRpc,
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const res = await AuthService.signUp(
        'attacker@evil.com',
        'Password123!',
        'Attacker',
        'STOLEN-CODE'
      );

      expect(res.user).toBeNull();
      expect(res.session).toBeNull();
      expect(res.error).toContain('Invalid, expired, already used, or email-mismatched');
    });
  });

  describe('4. Cross-User Data Access & Privacy Isolation', () => {
    it('ensures circle members fetch strips sensitive location and privacy fields for non-consenting users', async () => {
      // admin_directory excludes location_settings and privacy_settings.
      // shared_locations only returns users who enabled location sharing.
      const mockAdminDirectory = [
        { id: 'user-a', name: 'User A', email: 'a@example.test', role: 'member', status: 'active' },
        { id: 'user-b', name: 'User B', email: 'b@example.test', role: 'member', status: 'active' },
      ];

      // Only User B has sharing enabled and returned by shared_locations view
      const mockSharedLocations = [
        {
          id: 'user-b',
          location_settings: { enabled: true, audience: 'partner_and_admin', duration: 'always' },
        },
      ];

      const mockSupabase = {
        from: vi.fn((table: string) => ({
          select: vi.fn().mockReturnValue({
            order: vi.fn().mockResolvedValue({
              data: table === 'admin_directory' ? mockAdminDirectory : mockSharedLocations,
              error: null,
            }),
          }),
        })),
      } as any;

      // Handle Promise.all correctly
      mockSupabase.from = vi.fn((table: string) => {
        if (table === 'admin_directory') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({ data: mockAdminDirectory, error: null }),
            }),
          };
        }
        if (table === 'shared_locations') {
          return {
            select: vi.fn().mockResolvedValue({ data: mockSharedLocations, error: null }),
          };
        }
        return {};
      });

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const result = await AdminService.fetchCircleMembers();
      expect(result.error).toBeNull();
      expect(result.users).toHaveLength(2);

      const userA = result.users.find((u) => u.id === 'user-a');
      expect(userA?.locationSettings?.enabled).toBe(false);
      expect(userA?.locationSettings?.audience).toBe('off');

      const userB = result.users.find((u) => u.id === 'user-b');
      expect(userB?.locationSettings?.enabled).toBe(true);
      expect(userB?.locationSettings?.audience).toBe('partner_and_admin');
    });

    it('rejects unauthenticated storage uploads to protect attachment bucket', async () => {
      const mockSupabase = {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            data: { user: null }, // Unauthenticated
          }),
        },
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const fakeFile = new File(['image-bytes'], 'private.png', { type: 'image/png' });
      const res = await MediaStorageService.uploadAttachment(fakeFile, 'image');

      expect(res.attachment).toBeNull();
      expect(res.error).toBe('User must be authenticated to upload media.');
    });

    it('enforces user-isolated folder prefix when uploading attachments', async () => {
      const mockUpload = vi.fn().mockResolvedValue({
        data: { path: 'authenticated-user-uuid/12345_test.png' },
        error: null,
      });
      const mockCreateSignedUrl = vi.fn().mockResolvedValue({
        data: { signedUrl: 'https://supabase.co/storage/v1/object/sign/attachments/authenticated-user-uuid/12345_test.png?token=token' },
        error: null,
      });

      const mockSupabase = {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            data: { user: { id: 'authenticated-user-uuid' } },
          }),
        },
        storage: {
          from: vi.fn().mockReturnValue({
            upload: mockUpload,
            createSignedUrl: mockCreateSignedUrl,
          }),
        },
      } as any;

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

      const fakeFile = new File(['image-bytes'], 'photo.png', { type: 'image/png' });
      const res = await MediaStorageService.uploadAttachment(fakeFile, 'image');

      expect(res.error).toBeNull();
      expect(res.attachment?.filePath).toMatch(/^authenticated-user-uuid\//);
      expect(mockUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^authenticated-user-uuid\//),
        fakeFile,
        expect.any(Object)
      );
    });
  });
});

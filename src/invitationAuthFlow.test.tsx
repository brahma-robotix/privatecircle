import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import * as AppContextModule from './context/AppContext';
import * as supabaseClientModule from './services/supabaseClient';
import { AdminService } from './services/adminService';
import sql19 from '../supabase/chunks/19-link-based-invitations.sql?raw';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { LoginScreen } from './components/auth/LoginScreen';
import { AuthProvider, useAuth } from './context/AuthContext';

describe('New Supabase Invitation & Signup System', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('Admin invitation flow', () => {
    it('lets an active admin generate a unique 48h invitation link with no email, share/copy it, and never log or persist it', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const issuedToken = 'tok_oneTime_Secret_XYZ789';
      const createInvitationCode = vi.fn().mockResolvedValue({
        invitation: {
          id: 'inv-new-1',
          invitedBy: 'admin-1',
          status: 'pending',
          createdAt: '1/1/2027, 1:00:00 PM',
          expiresAt: '1/3/2027, 1:00:00 PM',
          expiresAtIso: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
          maskedToken: '••••YZ89',
        },
        token: issuedToken,
        error: null,
      });

      vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
        currentUser: {
          id: 'admin-1',
          email: 'admin@example.com',
          name: 'Alex',
          role: 'admin',
          status: 'active',
          avatarBg: '#6366f1',
        },
        users: [],
        invitations: [],
        locationAuditLog: [],
        recordLocationAudit: vi.fn(),
        revokeInvitation: vi.fn().mockResolvedValue({ success: true, error: null }),
        createInvitationCode,
        toggleSuspendMember: vi.fn(),
        removeMember: vi.fn(),
        authMode: 'supabase',
        refreshAdminData: vi.fn(),
      } as any);

      render(<AdminDashboard />);

      // No email input is required anymore
      expect(screen.queryByLabelText(/Invitee email address/i)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /^Generate Invitation$/i }));

      await waitFor(() => {
        expect(createInvitationCode).toHaveBeenCalledTimes(1);
      });

      const tokenEl = await screen.findByTestId('one-time-invite-token');
      const linkEl = await screen.findByTestId('one-time-invite-link');
      expect(tokenEl.textContent).toBe(issuedToken);
      expect(linkEl.textContent).toContain(`?token=${encodeURIComponent(issuedToken)}`);

      fireEvent.click(screen.getByRole('button', { name: /Copy Link/i }));
      expect(writeText).toHaveBeenCalledWith(linkEl.textContent);

      fireEvent.click(screen.getByRole('button', { name: /Copy Token/i }));
      expect(writeText).toHaveBeenCalledWith(issuedToken);

      expect(screen.getByRole('link', { name: /WhatsApp/i }).getAttribute('href')).toContain('https://wa.me/?text=');
      expect(screen.getByRole('link', { name: /Telegram/i }).getAttribute('href')).toContain('https://t.me/share/url?url=');

      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
      const consoleOutput = [logSpy, infoSpy, warnSpy, errSpy].flatMap((s) => s.mock.calls.flat()).join(' ');
      expect(consoleOutput).not.toContain(issuedToken);

      fireEvent.click(screen.getByRole('button', { name: /Done/i }));
      expect(screen.queryByTestId('one-time-invite-token')).toBeNull();
      expect(screen.queryByTestId('one-time-invite-link')).toBeNull();
    });

    it('displays masked tokens and Pending/Used/Expired/Revoked statuses, never full links, and allows revoking only pending invites', async () => {
      const revokeInvitation = vi.fn().mockResolvedValue({ success: true, error: null });
      const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const pastIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();

      vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
        currentUser: {
          id: 'admin-1',
          email: 'admin@example.com',
          name: 'Alex',
          role: 'admin',
          status: 'active',
          avatarBg: '#6366f1',
        },
        users: [],
        invitations: [
          { id: 'i-pend', invitedBy: 'admin-1', status: 'pending', maskedToken: '••••PEND', createdAt: 'Today', expiresAt: 'In 24h', expiresAtIso: futureIso },
          { id: 'i-used', invitedBy: 'admin-1', status: 'used', maskedToken: '••••USED', createdAt: 'Yesterday', expiresAt: 'Tomorrow', usedAt: 'Today' },
          { id: 'i-exp', invitedBy: 'admin-1', status: 'pending', maskedToken: '••••EXPD', createdAt: '3d ago', expiresAt: '1h ago', expiresAtIso: pastIso },
          { id: 'i-rev', invitedBy: 'admin-1', status: 'revoked', maskedToken: '••••REVK', createdAt: 'Yesterday', expiresAt: 'Tomorrow', revokedAt: 'Today' },
        ],
        locationAuditLog: [],
        recordLocationAudit: vi.fn(),
        revokeInvitation,
        createInvitationCode: vi.fn(),
        toggleSuspendMember: vi.fn(),
        removeMember: vi.fn(),
        authMode: 'supabase',
        refreshAdminData: vi.fn(),
      } as any);

      render(<AdminDashboard />);
      expect(screen.getByTestId('masked-token-i-pend').textContent).toBe('••••PEND');
      expect(screen.getByTestId('masked-token-i-used').textContent).toBe('••••USED');
      expect(screen.getByTestId('masked-token-i-exp').textContent).toBe('••••EXPD');
      expect(screen.getByTestId('masked-token-i-rev').textContent).toBe('••••REVK');
      expect(screen.queryByTestId('one-time-invite-link')).toBeNull();
      expect(screen.getByText('Pending')).toBeDefined();
      expect(screen.getByText('Used')).toBeDefined();
      expect(screen.getByText('Expired')).toBeDefined();
      expect(screen.getByText('Revoked')).toBeDefined();

      // Only the single active pending row exposes a Revoke button
      const revokeButtons = screen.getAllByRole('button', { name: /^Revoke$/i });
      expect(revokeButtons).toHaveLength(1);
      fireEvent.click(revokeButtons[0]);

      await waitFor(() => {
        expect(revokeInvitation).toHaveBeenCalledWith('i-pend');
      });
    });

    it('hides invitation management completely from non-admin and suspended admin accounts', () => {
      vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
        currentUser: {
          id: 'member-1',
          email: 'member@example.com',
          name: 'Maya',
          role: 'member',
          status: 'active',
          avatarBg: '#ec4899',
        },
        users: [],
        invitations: [],
        locationAuditLog: [],
      } as any);

      const { rerender } = render(<AdminDashboard />);
      expect(screen.getByText(/Access Restricted/i)).toBeDefined();
      expect(screen.queryByRole('button', { name: /^Generate Invitation$/i })).toBeNull();

      vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
        currentUser: {
          id: 'admin-suspended',
          email: 'suspended-admin@example.com',
          name: 'Alex',
          role: 'admin',
          status: 'suspended',
          avatarBg: '#6366f1',
        },
        users: [],
        invitations: [],
        locationAuditLog: [],
      } as any);

      rerender(<AdminDashboard />);
      expect(screen.getByText(/Access Restricted/i)).toBeDefined();
      expect(screen.queryByRole('button', { name: /^Generate Invitation$/i })).toBeNull();
    });

    it('blocks non-admins inside AuthContext from generating or revoking invitations', async () => {
      const createSpy = vi.spyOn(AdminService, 'createMemberInvitationLink');
      const revokeSpy = vi.spyOn(AdminService, 'revokeMemberInvitation');
      let genResult: any;
      let revResult: any;

      const ProbeComponent: React.FC = () => {
        const auth = useAuth();
        return (
          <div>
            <button type="button" onClick={() => auth.login('user-girlfriend')}>
              Switch To Member
            </button>
            <button
              type="button"
              onClick={async () => {
                genResult = await auth.createInvitationCode();
                revResult = await auth.revokeInvitation('inv-1');
              }}
            >
              Trigger Invite Actions
            </button>
          </div>
        );
      };

      render(
        <AuthProvider isTestEnv={true} useSupabaseState={false} saved={null}>
          <ProbeComponent />
        </AuthProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /Switch To Member/i }));
      fireEvent.click(screen.getByRole('button', { name: /Trigger Invite Actions/i }));
      await waitFor(() => {
        expect(genResult).toBeDefined();
        expect(revResult).toBeDefined();
      });

      expect(genResult.token).toBeNull();
      expect(genResult.error).toMatch(/Unauthorized/i);
      expect(revResult.success).toBe(false);
      expect(revResult.error).toMatch(/Unauthorized/i);
      expect(createSpy).not.toHaveBeenCalled();
      expect(revokeSpy).not.toHaveBeenCalled();
    });

    it('shows clear errors on AdminDashboard for unauthorized RPC errors', async () => {
      const createInvitationCode = vi.fn().mockResolvedValueOnce({
        invitation: null,
        token: null,
        error: 'Unauthorized: only active circle administrators can manage invitations.',
      });

      vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
        currentUser: {
          id: 'admin-1',
          email: 'admin@example.com',
          name: 'Alex',
          role: 'admin',
          status: 'active',
          avatarBg: '#6366f1',
        },
        users: [],
        invitations: [],
        locationAuditLog: [],
        recordLocationAudit: vi.fn(),
        revokeInvitation: vi.fn(),
        createInvitationCode,
        toggleSuspendMember: vi.fn(),
        removeMember: vi.fn(),
        authMode: 'supabase',
        refreshAdminData: vi.fn(),
      } as any);

      render(<AdminDashboard />);
      fireEvent.click(screen.getByRole('button', { name: /^Generate Invitation$/i }));
      const unauthAlert = await screen.findByRole('alert');
      expect(unauthAlert.textContent).toMatch(/Unauthorized/i);
    });

    it('migration 19 enforces show-once hash-only storage, deadlock-free lock ordering, 48h expiry, single-use redemption, and admin-only access', () => {
      expect(sql19).toContain("now() + interval '48 hours'");
      expect(sql19).toContain('ALTER COLUMN code DROP NOT NULL');
      expect(sql19).toContain('NULL, caller_id, NULL, new_hash, new_hint');
      expect(sql19).toContain('GRANT SELECT (id, email, invited_by, token_hint, status, created_at, expires_at, used_at, revoked_at)');
      expect(sql19).toContain("coalesce(i.token_hint, '••••') AS masked_token");
      expect(sql19).not.toContain('i.code AS token');
      expect(sql19).not.toContain("SET status = 'expired'");

      // Verify consistent lock ordering in revoke_member_invitation: private.admin_bootstrap_tokens BEFORE public.invitations FOR UPDATE
      const revokeBody = sql19.slice(
        sql19.indexOf('CREATE OR REPLACE FUNCTION public.revoke_member_invitation'),
        sql19.indexOf('CREATE OR REPLACE FUNCTION public.list_member_invitations')
      );
      const privLockIdx = revokeBody.indexOf('FROM private.admin_bootstrap_tokens t');
      const pubLockIdx = revokeBody.indexOf('WHERE i.id = p_invitation_id\n  FOR UPDATE');
      expect(privLockIdx).toBeGreaterThan(-1);
      expect(pubLockIdx).toBeGreaterThan(privLockIdx);

      expect(sql19).toContain('CREATE OR REPLACE FUNCTION public.create_member_invitation_link()');
      expect(sql19).toContain('t.revoked_at IS NULL');
      expect(sql19).toContain('t.used_at IS NULL');
      expect(sql19).toContain('t.expires_at > now()');
      expect(sql19).toContain('REVOKE ALL ON FUNCTION public.create_member_invitation_link() FROM PUBLIC, anon;');
      expect(sql19).toContain('REVOKE ALL ON FUNCTION public.revoke_member_invitation(uuid) FROM PUBLIC, anon;');
      expect(sql19).toContain('REVOKE ALL ON FUNCTION public.list_member_invitations() FROM PUBLIC, anon;');
      expect(sql19).toContain("assigned_role text := 'member'");
    });
  });

  describe('Signup screen invitation token flow', () => {
    it('rejects signup without an invitation token before calling supabaseSignUp', async () => {
      const supabaseSignUp = vi.fn();
      vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
        users: [],
        login: vi.fn(),
        authMode: 'supabase',
        isCloudOnly: true,
        setAuthMode: vi.fn(),
        supabaseSignIn: vi.fn(),
        supabaseSignUp,
        supabaseResetPassword: vi.fn(),
      } as any);

      render(<LoginScreen />);
      fireEvent.click(screen.getByRole('tab', { name: /Create Account/i }));

      fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Maya' } });
      fireEvent.change(screen.getByLabelText(/Email Address/i), { target: { value: 'maya@example.com' } });
      fireEvent.change(screen.getByLabelText(/^Password \(min\. 6 characters\)$/i), { target: { value: 'Secret123!' } });
      fireEvent.change(screen.getByLabelText(/Confirm Password/i), { target: { value: 'Secret123!' } });

      fireEvent.submit(screen.getByRole('button', { name: /Register Private Account/i }).closest('form')!);

      const missingAlert = await screen.findByRole('alert');
      expect(missingAlert.textContent).toMatch(/invitation token is required/i);
      expect(supabaseSignUp).not.toHaveBeenCalled();
    });

    it('forwards exact mixed-case token with invited email and displays server error alerts cleanly', async () => {
      const supabaseSignUp = vi
        .fn()
        .mockResolvedValueOnce({ error: null })
        .mockResolvedValueOnce({
          error: 'This invitation token does not match the email address provided. Please sign up using the invited email.',
        });

      vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
        users: [],
        login: vi.fn(),
        authMode: 'supabase',
        isCloudOnly: true,
        setAuthMode: vi.fn(),
        supabaseSignIn: vi.fn(),
        supabaseSignUp,
        supabaseResetPassword: vi.fn(),
      } as any);

      render(<LoginScreen />);
      fireEvent.click(screen.getByRole('tab', { name: /Create Account/i }));

      fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Maya' } });
      fireEvent.change(screen.getByLabelText(/Email Address/i), { target: { value: '  Maya@Example.com  ' } });
      fireEvent.change(screen.getByLabelText(/Invitation Token/i), { target: { value: '  MiXeDcAsE_ToKeN_99  ' } });
      fireEvent.change(screen.getByLabelText(/^Password \(min\. 6 characters\)$/i), { target: { value: 'Secret123!' } });
      fireEvent.change(screen.getByLabelText(/Confirm Password/i), { target: { value: 'Secret123!' } });

      fireEvent.click(screen.getByRole('button', { name: /Register Private Account/i }));

      await waitFor(() => {
        expect(supabaseSignUp).toHaveBeenCalledWith(
          'maya@example.com',
          'Secret123!',
          'Maya',
          'MiXeDcAsE_ToKeN_99'
        );
      });

      // Switch back to Create Account tab to verify mismatch alert rendering
      fireEvent.click(screen.getByRole('tab', { name: /Create Account/i }));
      fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Maya' } });
      fireEvent.change(screen.getByLabelText(/Email Address/i), { target: { value: 'wrong@example.com' } });
      fireEvent.change(screen.getByLabelText(/Invitation Token/i), { target: { value: 'MiXeDcAsE_ToKeN_99' } });
      fireEvent.change(screen.getByLabelText(/^Password \(min\. 6 characters\)$/i), { target: { value: 'Secret123!' } });
      fireEvent.change(screen.getByLabelText(/Confirm Password/i), { target: { value: 'Secret123!' } });
      fireEvent.click(screen.getByRole('button', { name: /Register Private Account/i }));

      const mismatchAlert = await screen.findByRole('alert');
      expect(mismatchAlert.textContent).toMatch(/does not match the email/i);
    });

    it('end-to-end AuthContext signup calls supabase.auth.signUp without bypassing trigger or injecting role', async () => {
      const mockSignUp = vi.fn().mockResolvedValue({
        data: { user: { id: 'new-user-1' }, session: null },
        error: null,
      });

      vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
      vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
        auth: {
          signUp: mockSignUp,
          getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
          onAuthStateChange: vi.fn(() => ({
            data: { subscription: { unsubscribe: vi.fn() } },
          })),
        },
      } as any);

      let signUpResult: any;
      const SignupProbe: React.FC = () => {
        const auth = useAuth();
        return (
          <button
            type="button"
            onClick={async () => {
              signUpResult = await auth.supabaseSignUp(
                'member@example.com',
                'StrongPass123!',
                'Circle Member',
                'InvToken_CaseSensitive_01'
              );
            }}
          >
            Do Signup
          </button>
        );
      };

      render(
        <AuthProvider isTestEnv={true} useSupabaseState={true} saved={null}>
          <SignupProbe />
        </AuthProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /Do Signup/i }));
      await waitFor(() => {
        expect(signUpResult).toBeDefined();
      });

      expect(signUpResult.error).toBeNull();
      expect(mockSignUp).toHaveBeenCalledWith({
        email: 'member@example.com',
        password: 'StrongPass123!',
        options: {
          data: {
            name: 'Circle Member',
            privatecircle_invite_token: 'InvToken_CaseSensitive_01',
          },
        },
      });
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import { PasswordRecoveryScreen } from './components/auth/PasswordRecoveryScreen';
import { LoginScreen } from './components/auth/LoginScreen';
import { SettingsView } from './components/views/SettingsView';
import * as AppContextModule from './context/AppContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import * as supabaseClientModule from './services/supabaseClient';
import { AuthService } from './services/authService';
import * as directoryServiceModule from './services/directoryService';
import { CircleDataService } from './services/circleDataService';

describe('Password Recovery & Account Password Update Flow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('PasswordRecoveryScreen validates inputs, submits new password, and supports cancel sign-out', async () => {
    const supabaseUpdatePassword = vi.fn().mockResolvedValue({ success: true, error: null });
    const cancelPasswordRecovery = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      currentUser: {
        id: 'admin-1',
        email: 'b9668789@gmail.com',
        name: 'Admin',
        role: 'admin',
        status: 'active',
        avatarBg: '#6366f1',
      },
      supabaseUpdatePassword,
      cancelPasswordRecovery,
    } as any);

    render(<PasswordRecoveryScreen />);

    expect(screen.getByText(/Resetting|b9668789@gmail\.com/i)).toBeDefined();

    fireEvent.change(screen.getByLabelText(/^New Password/i), { target: { value: 'NewPass123!' } });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/i), { target: { value: 'Different123!' } });
    fireEvent.submit(screen.getByRole('button', { name: /Save New Password/i }).closest('form')!);

    const mismatchAlert = await screen.findByRole('alert');
    expect(mismatchAlert.textContent).toMatch(/do not match/i);
    expect(supabaseUpdatePassword).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Confirm New Password/i), { target: { value: 'NewPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: /Save New Password/i }));

    await waitFor(() => {
      expect(supabaseUpdatePassword).toHaveBeenCalledWith('NewPass123!');
    });

    fireEvent.click(screen.getByRole('button', { name: /Cancel & Sign Out/i }));
    await waitFor(() => {
      expect(cancelPasswordRecovery).toHaveBeenCalledTimes(1);
    });
  });

  it('LoginScreen renders authCallbackError (e.g., expired recovery link) and clears it on form action', () => {
    const clearAuthCallbackError = vi.fn();
    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      users: [],
      login: vi.fn(),
      authMode: 'supabase',
      isCloudOnly: true,
      authCallbackError: 'Your verification code or email link is invalid or has expired. Please request a new one and try again.',
      clearAuthCallbackError,
      setAuthMode: vi.fn(),
      supabaseSignIn: vi.fn().mockResolvedValue({ error: null }),
      supabaseSignUp: vi.fn(),
      supabaseResetPassword: vi.fn(),
    } as any);

    render(<LoginScreen />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('email link is invalid or has expired');

    fireEvent.change(screen.getByLabelText(/Email Address/i), { target: { value: 'b9668789@gmail.com' } });
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: 'Pass123!' } });
    fireEvent.submit(screen.getByRole('button', { name: /Sign In to PrivateCircle/i }).closest('form')!);

    expect(clearAuthCallbackError).toHaveBeenCalled();
  });

  it('SettingsView exposes Change Account Password only in supabase mode and submits updates cleanly', async () => {
    const supabaseUpdatePassword = vi.fn().mockResolvedValue({ success: true, error: null });
    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      currentUser: {
        id: 'user-1',
        email: 'b9668789@gmail.com',
        name: 'Admin',
        role: 'admin',
        status: 'active',
        avatarBg: '#6366f1',
      },
      authMode: 'supabase',
      updateUserProfile: vi.fn(),
      supabaseUpdatePassword,
      locationAuditLog: [],
      resetToMockData: vi.fn(),
      deviceSessions: [],
      terminateDeviceSession: vi.fn(),
      terminateAllOtherSessions: vi.fn(),
    } as any);

    render(<SettingsView />);
    fireEvent.change(screen.getByLabelText(/^New Password/i), { target: { value: 'UpdatedPass99!' } });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/i), { target: { value: 'UpdatedPass99!' } });
    fireEvent.click(screen.getByRole('button', { name: /Update Password/i }));

    await waitFor(() => {
      expect(supabaseUpdatePassword).toHaveBeenCalledWith('UpdatedPass99!');
    });
    expect(await screen.findByRole('status')).toBeDefined();
  });

  it('AuthContext enters recovery on active PASSWORD_RECOVERY event, preserves it across SIGNED_IN, and blocks suspended users', async () => {
    let authCallback: ((event: any, session: any) => Promise<void> | void) | null = null;
    const signOut = vi.fn().mockResolvedValue({ error: null });
    const updateUser = vi.fn().mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
        signOut,
        updateUser,
        onAuthStateChange: vi.fn((cb) => {
          authCallback = cb;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
      },
    } as any);

    const fetchProfileSpy = vi.spyOn(AuthService, 'fetchProfile').mockResolvedValue({
      id: 'admin-1',
      email: 'b9668789@gmail.com',
      name: 'Admin',
      role: 'admin',
      status: 'active',
    });
    vi.spyOn(directoryServiceModule, 'fetchCircleDirectoryForUser').mockResolvedValue([]);
    vi.spyOn(CircleDataService, 'fetchLocationAuditLogs').mockResolvedValue({ data: [], error: null });
    vi.spyOn(CircleDataService, 'fetchDeviceSessions').mockResolvedValue({ data: [], error: null });

    let capturedAuth: any;
    const Probe: React.FC = () => {
      capturedAuth = useAuth();
      return <div data-testid="recovery-state">{String(capturedAuth.isPasswordRecovery)}</div>;
    };

    render(
      <AuthProvider isTestEnv={false} useSupabaseState={true} saved={null}>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => expect(authCallback).not.toBeNull());

    await act(async () => {
      await authCallback?.('PASSWORD_RECOVERY', { user: { id: 'admin-1' } });
    });

    await waitFor(() => {
      expect(capturedAuth.isPasswordRecovery).toBe(true);
      expect(capturedAuth.currentUser?.email).toBe('b9668789@gmail.com');
    });

    // Subsequent SIGNED_IN event during recovery must keep recovery gate active
    await act(async () => {
      await authCallback?.('SIGNED_IN', { user: { id: 'admin-1' } });
    });
    expect(capturedAuth.isPasswordRecovery).toBe(true);

    // Updating password succeeds and exits recovery mode while keeping user signed in
    await act(async () => {
      const res = await capturedAuth.supabaseUpdatePassword('FreshStrongPass1!');
      expect(res).toEqual({ success: true, error: null });
    });
    expect(capturedAuth.isPasswordRecovery).toBe(false);
    expect(capturedAuth.currentUser?.id).toBe('admin-1');

    // Suspended accounts attempting PASSWORD_RECOVERY must be signed out and blocked
    fetchProfileSpy.mockResolvedValueOnce({
      id: 'susp-1',
      email: 'susp@example.com',
      name: 'Suspended',
      role: 'member',
      status: 'suspended',
    });

    await act(async () => {
      await authCallback?.('PASSWORD_RECOVERY', { user: { id: 'susp-1' } });
    });

    expect(signOut).toHaveBeenCalled();
    expect(capturedAuth.isPasswordRecovery).toBe(false);
    expect(capturedAuth.currentUser).toBeNull();
  });
});

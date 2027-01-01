import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { AvatarService, validateAvatarFile, MAX_AVATAR_BYTES } from './services/avatarService';
import * as supabaseClientModule from './services/supabaseClient';
import { AuthService, mapProfileToUser } from './services/authService';
import { Avatar } from './components/common/Avatar';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { LoginScreen } from './components/auth/LoginScreen';
import { ProfileAvatarEditor } from './components/profile/ProfileAvatarEditor';
import * as AppContextModule from './context/AppContext';

describe('Profile Pictures & One-Time Invitation Links', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    AvatarService.clearCache();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('validates avatar MIME types and file size, rejecting SVG and oversized images', () => {
    const svgFile = new File(['<svg></svg>'], 'xss.svg', { type: 'image/svg+xml' });
    expect(validateAvatarFile(svgFile)).toMatch(/SVG files are not allowed/i);

    const bigBytes = new Uint8Array(MAX_AVATAR_BYTES + 1);
    const bigPng = new File([bigBytes], 'big.png', { type: 'image/png' });
    expect(validateAvatarFile(bigPng)).toMatch(/5 MB or smaller/i);

    const okPng = new File(['pngdata'], 'me.png', { type: 'image/png' });
    expect(validateAvatarFile(okPng)).toBeNull();
  });

  it('uploads avatar strictly under <userId>/ in private avatars bucket and persists only the object path', async () => {
    const upload = vi.fn().mockResolvedValue({ data: { path: 'u-1/avatar-123.png' }, error: null });
    const createSignedUrl = vi.fn().mockResolvedValue({
      data: { signedUrl: 'https://signed.example.test/u-1/avatar-123.png' },
      error: null,
    });

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      storage: { from: vi.fn().mockReturnValue({ upload, createSignedUrl, remove: vi.fn() }) },
    } as any);

    const png = new File(['abc'], 'face.png', { type: 'image/png' });
    const res = await AvatarService.uploadAvatar('u-1', png);
    expect(res.error).toBeNull();
    expect(res.path).toMatch(/^u-1\/avatar-\d+\.png$/);
    expect(res.url).toBe('https://signed.example.test/u-1/avatar-123.png');

    // mapProfileToUser distinguishes storage paths from direct URLs
    const mapped = mapProfileToUser({
      id: 'u-1',
      email: 'a@test.com',
      avatar_url: 'u-1/avatar-123.png',
    });
    expect(mapped.avatarPath).toBe('u-1/avatar-123.png');
    expect(mapped.avatarUrl).toBeUndefined();

    const mockUpdate = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({
            data: { id: 'u-1', email: 'a@test.com', avatar_url: 'u-1/avatar-123.png' },
            error: null,
          }),
        }),
      }),
    });
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      from: vi.fn().mockReturnValue({ update: mockUpdate }),
    } as any);
    await AuthService.updateOwnProfile('u-1', { avatarPath: 'u-1/avatar-123.png' });
    expect(mockUpdate).toHaveBeenCalledWith({ avatar_url: 'u-1/avatar-123.png' });
  });

  it('Avatar falls back cleanly to initial when image URL is missing or fails to load', () => {
    const { rerender } = render(<Avatar name="Alex" avatarBg="#6366f1" avatarUrl="https://broken.test/a.png" />);
    const img = screen.getByRole('img', { name: /Alex profile picture/i });
    fireEvent.error(img);
    expect(screen.getByText('A')).toBeDefined();

    rerender(<Avatar name="Maya" avatarBg="#ec4899" />);
    expect(screen.getByText('M')).toBeDefined();
  });

  it('ProfileAvatarEditor invokes uploadProfileAvatar and removeProfileAvatar', async () => {
    const uploadProfileAvatar = vi.fn().mockResolvedValue({ error: null });
    const removeProfileAvatar = vi.fn().mockResolvedValue({ error: null });

    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      currentUser: {
        id: 'u-1',
        email: 'a@test.com',
        name: 'Alex',
        role: 'admin',
        status: 'active',
        avatarBg: '#6366f1',
        avatarUrl: 'https://signed.example.test/old.png',
        avatarPath: 'u-1/old.png',
      },
      uploadProfileAvatar,
      removeProfileAvatar,
    } as any);

    render(<ProfileAvatarEditor previewClassName="preview-avatar" />);
    const fileInput = screen.getByLabelText(/Upload profile picture/i);
    const png = new File(['abc'], 'new.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [png] } });
    await waitFor(() => expect(uploadProfileAvatar).toHaveBeenCalledWith(png));

    fireEvent.click(screen.getByRole('button', { name: /^Remove$/i }));
    await waitFor(() => expect(removeProfileAvatar).toHaveBeenCalledTimes(1));
  });

  it('AdminDashboard generates and copies a one-time invitation link without logging or persisting it, and LoginScreen strips token from URL bar', async () => {
    const secretToken = 'OnEtImE_LiNk_Tok_987654';
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      currentUser: {
        id: 'admin-1',
        email: 'b9668789@gmail.com',
        name: 'Admin',
        role: 'admin',
        status: 'active',
        avatarBg: '#6366f1',
      },
      users: [],
      adminUsers: [],
      invitations: [],
      locationAuditLog: [],
      recordLocationAudit: vi.fn(),
      approveInvitation: vi.fn(),
      rejectInvitation: vi.fn(),
      createInvitationCode: vi.fn().mockResolvedValue({
        invitation: null,
        token: secretToken,
        error: null,
      }),
      toggleSuspendMember: vi.fn(),
      removeMember: vi.fn(),
      authMode: 'supabase',
      refreshAdminData: vi.fn(),
    } as any);

    render(<AdminDashboard />);
    fireEvent.click(screen.getByRole('button', { name: /^Generate Invitation$/i }));

    const linkEl = await screen.findByTestId('one-time-invite-link');
    expect(linkEl.textContent).toContain(`?token=${encodeURIComponent(secretToken)}`);
    expect(linkEl.textContent).not.toContain('email=');

    fireEvent.click(screen.getByRole('button', { name: /Copy Link/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(linkEl.textContent);
    });
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining(secretToken));
    expect(JSON.stringify(localStorage)).not.toContain(secretToken);
    expect(JSON.stringify(sessionStorage)).not.toContain(secretToken);

    // Dismiss hides both token and link
    fireEvent.click(screen.getByRole('button', { name: /Done/i }));
    expect(screen.queryByTestId('one-time-invite-link')).toBeNull();
  });

  it('LoginScreen reads ?token=&email= into signup form and strips query string from URL bar', () => {
    const secretToken = 'OnEtImE_LiNk_Tok_987654';
    window.history.replaceState(
      {},
      '',
      `/?token=${encodeURIComponent(secretToken)}&email=${encodeURIComponent('friend@example.com')}`
    );
    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      users: [],
      login: vi.fn(),
      authMode: 'supabase',
      isCloudOnly: true,
      setAuthMode: vi.fn(),
      supabaseSignIn: vi.fn(),
      supabaseSignUp: vi.fn(),
      supabaseResetPassword: vi.fn(),
    } as any);

    render(<LoginScreen />);
    expect((screen.getByLabelText(/Invitation Token/i) as HTMLInputElement).value).toBe(secretToken);
    expect((screen.getByLabelText(/^Email Address$/i) as HTMLInputElement).value).toBe('friend@example.com');
    expect(window.location.search).toBe('');
  });
});

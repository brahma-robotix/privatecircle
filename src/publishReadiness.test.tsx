import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as AppContextModule from './context/AppContext';
import { AlertBanner } from './components/common/AlertBanner';
import { LoginScreen } from './components/auth/LoginScreen';
import { ProfileModal } from './components/profile/ProfileModal';

describe('Publish Readiness UI Behavior', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('hides Prototype Mode AlertBanner when running in Supabase cloud mode', () => {
    vi.spyOn(AppContextModule, 'useAuth').mockReturnValue({ authMode: 'supabase' } as any);
    const { container } = render(<AlertBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('shows Prototype Mode AlertBanner in mock mode', () => {
    vi.spyOn(AppContextModule, 'useAuth').mockReturnValue({ authMode: 'mock' } as any);
    render(<AlertBanner />);
    expect(screen.getByText(/Prototype Mode:/i)).toBeDefined();
  });

  it('hides demo mode switch button on LoginScreen when isCloudOnly is true', () => {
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
    expect(screen.queryByText(/Switch to Demo \/ Mock Mode/i)).toBeNull();
  });

  it('shows cloud storage info and hides mock reset controls on ProfileModal in supabase mode', () => {
    vi.spyOn(AppContextModule, 'useApp').mockReturnValue({
      currentUser: {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'user@private.test',
        name: 'Alex',
        role: 'admin',
        status: 'active',
        avatarBg: '#6366f1',
      },
      authMode: 'supabase',
      resetToMockData: vi.fn(),
    } as any);

    render(<ProfileModal onClose={vi.fn()} />);
    expect(screen.getByText(/Supabase Cloud Database & Private Storage/i)).toBeDefined();
    expect(screen.queryByText(/Reset to Default Mock Data/i)).toBeNull();
  });
});

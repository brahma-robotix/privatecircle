import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { User, UserRole } from '../types';
import type { Session, AuthChangeEvent } from '@supabase/supabase-js';

export type AuthOAuthProvider = 'google' | 'facebook';

/**
 * Maps a Supabase `public.profiles` database record to the app's `User` model.
 */
export function mapProfileToUser(profile: Record<string, any>): User {
  const rawAvatar = typeof profile.avatar_url === 'string' ? profile.avatar_url.trim() : '';
  const isDirect =
    rawAvatar.startsWith('http://') ||
    rawAvatar.startsWith('https://') ||
    rawAvatar.startsWith('blob:') ||
    rawAvatar.startsWith('data:');

  return {
    id: profile.id,
    email: profile.email || '',
    name: profile.name || profile.email?.split('@')[0] || 'Circle Member',
    role: profile.role || 'member',
    status: profile.status || 'active',
    avatarBg: profile.avatar_bg || '#6366f1',
    avatarUrl: isDirect ? rawAvatar : undefined,
    avatarPath: rawAvatar && !isDirect ? rawAvatar : undefined,
    bio: profile.bio || '',
    partnerId: profile.partner_id || undefined,
    relationshipStartDate: profile.relationship_start_date || undefined,
    locationSettings: profile.location_settings || {
      enabled: false,
      audience: 'off',
      duration: 'always',
    },
    privacySettings: profile.privacy_settings || {
      whoCanContact: 'circle',
      profileVisibility: 'circle',
      onlineStatusVisibility: 'circle',
      lastSeenVisibility: 'circle',
      exactLocationEnabled: false,
      approximateLocationEnabled: true,
      allowedLocationUserIds: [],
      externalTranslationConsent: false,
      automaticTranslationEnabled: false,
      discreetNotificationPreviews: true,
    },
  };
}

const SIGNUP_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validates a new-password + confirmation pair before submitting to Supabase Auth.
 */
export function validateNewPasswordPair(
  password: string,
  confirmPassword: string
): string | null {
  if (!password || password.length < 6) {
    return 'Password must be at least 6 characters long.';
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match. Please verify and try again.';
  }
  return null;
}

/**
 * Translates general Supabase Auth errors (login, password recovery, OTP verification, session)
 * without ever misclassifying OTP/recovery errors as invitation token failures.
 */
export function formatAuthError(error: any): string {
  if (!error) return 'An unexpected error occurred.';
  const msg = typeof error === 'string' ? error : error.message || '';
  const code = typeof error === 'object' && error?.code ? String(error.code).toLowerCase() : '';
  const lower = msg.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'Incorrect email or password. Please check your details and try again.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Your email has not been confirmed yet. Please check your inbox for the confirmation link.';
  }
  if (
    code === 'otp_expired' ||
    lower.includes('otp_expired') ||
    lower.includes('email link is invalid or has expired') ||
    (lower.includes('otp') && (lower.includes('expired') || lower.includes('invalid'))) ||
    (lower.includes('token has expired') && !lower.includes('invit')) ||
    (lower.includes('recovery') && (lower.includes('expired') || lower.includes('invalid')))
  ) {
    return 'Your verification code or email link is invalid or has expired. Please request a new one and try again.';
  }
  if (
    lower.includes('new password should be different') ||
    lower.includes('same password')
  ) {
    return 'Please choose a new password that is different from your current password.';
  }
  if (lower.includes('user already registered') || lower.includes('already exists')) {
    return 'An account with this email already exists. Please log in instead.';
  }
  if (lower.includes('password should be at least')) {
    return 'Password must be at least 6 characters long.';
  }
  if (
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('over_email_send_rate_limit')
  ) {
    return 'Too many login attempts. Please wait a moment before trying again.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Unable to reach the authentication server. Please check your internet connection.';
  }

  return msg || 'Authentication failed. Please try again.';
}

/**
 * Translates signup and database-trigger invitation redemption errors cleanly,
 * keeping OTP/email-link errors, combined trigger errors, and unrelated DB errors distinct.
 */
export function formatSignUpError(error: any): string {
  if (!error) return 'Registration failed. Please try again.';
  const msg = typeof error === 'string' ? error : error.message || '';
  const code = typeof error === 'object' && error?.code ? String(error.code).toLowerCase() : '';
  const lower = msg.toLowerCase();

  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Unable to reach the authentication server. Please check your internet connection.';
  }
  if (
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('over_email_send_rate_limit')
  ) {
    return 'Too many signup attempts. Please wait a moment before trying again.';
  }
  if (
    lower.includes('user already registered') ||
    lower.includes('user already exists') ||
    lower.includes('email already registered') ||
    lower.includes('already been registered')
  ) {
    return 'An account with this email already exists. Please log in instead.';
  }
  if (lower.includes('password should be at least') || lower.includes('weak password')) {
    return 'Password must be at least 6 characters long.';
  }
  if (lower.includes('signups not allowed')) {
    return 'Public registration is disabled. A valid invitation token is required.';
  }
  if (
    code === 'otp_expired' ||
    lower.includes('otp_expired') ||
    lower.includes('otp') ||
    lower.includes('email link is invalid or has expired')
  ) {
    return 'Your verification code or email confirmation link is invalid or has expired. Please request a new one.';
  }

  const hasInvalid = /invalid|not found|not valid|unrecognized/.test(lower);
  const hasExpired = /expired|expiration/.test(lower);
  const hasRevoked = /revoked|cancelled|canceled/.test(lower);
  const hasUsed = /already used|already been used|already redeemed|already claimed|consumed|reused/.test(lower);
  const hasMismatch = /mismatch|different email|another email|does not match|not issued|wrong email|assigned to another/.test(lower);
  const isInviteMessage = /invit|token|privatecircle_invite_token/.test(lower);

  if (isInviteMessage && (hasInvalid || hasExpired || hasRevoked || hasUsed || hasMismatch)) {
    const matchCount = [hasInvalid, hasExpired, hasRevoked, hasUsed, hasMismatch].filter(Boolean).length;
    if (matchCount > 1) {
      return 'This invitation link or token was rejected (it may be invalid, expired, revoked, or already used).';
    }
    if (hasRevoked) {
      return 'This invitation has been revoked by an administrator. Please request a new invitation link.';
    }
    if (hasUsed) {
      return 'This invitation token has already been used. Each invitation token can only be used once.';
    }
    if (hasExpired) {
      return 'This invitation token has expired. Please request a new invitation from an administrator.';
    }
    if (hasMismatch) {
      return 'This invitation token does not match the email address provided. Please sign up using the invited email.';
    }
    if (hasInvalid) {
      return 'Invalid invitation token. Please check the link or token and try again.';
    }
  }

  if (/not invited|missing invitation|invitation required|invite token|privatecircle_invite_token/.test(lower)) {
    return 'Invalid or missing invitation token. Please verify your token and invited email address.';
  }

  if (lower.includes('database error saving new user') || lower.includes('unexpected_failure')) {
    return 'Signup was rejected by invitation verification. Your invitation token may be invalid, expired, already used, or issued to a different email address.';
  }

  return msg || 'Registration failed. Please try again.';
}

/**
 * Detects whether the current URL hash or query parameters represent a Supabase password recovery callback.
 */
export function isPasswordRecoveryUrl(hash = '', search = ''): boolean {
  const hashParams = new URLSearchParams(hash.replace(/^#/, ''));
  if (hashParams.get('type') === 'recovery') return true;
  const searchParams = new URLSearchParams(search.replace(/^\?/, ''));
  return searchParams.get('type') === 'recovery';
}

/**
 * Extracts and formats Supabase Auth redirect errors (e.g., expired recovery links) from URL parameters.
 */
export function extractAuthCallbackError(hash = '', search = ''): string | null {
  const hashParams = new URLSearchParams(hash.replace(/^#/, ''));
  const searchParams = new URLSearchParams(search.replace(/^\?/, ''));
  const rawCode = hashParams.get('error_code') || searchParams.get('error_code') || '';
  const rawDesc =
    hashParams.get('error_description') ||
    searchParams.get('error_description') ||
    hashParams.get('error') ||
    searchParams.get('error') ||
    '';

  if (!rawCode && !rawDesc) return null;
  return formatAuthError({ code: rawCode, message: rawDesc.replace(/\+/g, ' ') });
}

export const AuthService = {
  /**
   * Register a new user with email, password, name, and mandatory invitation token.
   * Validation and consumption happen atomically inside the database signup trigger.
   * Passwords are submitted directly to Supabase Auth and never stored in app state or DB.
   */
  async signUp(
    email: string,
    password: string,
    name: string,
    invitationToken?: string
  ): Promise<{ user: User | null; session: Session | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { user: null, session: null, error: 'Supabase is not configured. Please use Mock Mode.' };
    }

    const cleanEmail = email?.trim().toLowerCase() || '';
    const cleanName = name?.trim() || '';
    const cleanToken = invitationToken?.trim() || '';

    if (!cleanEmail || !SIGNUP_EMAIL_REGEX.test(cleanEmail)) {
      return {
        user: null,
        session: null,
        error: 'Please enter a valid email address for your account.',
      };
    }

    if (!cleanToken) {
      return {
        user: null,
        session: null,
        error: 'An invitation token is required to create a PrivateCircle account.',
      };
    }

    try {
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            name: cleanName || 'Circle Member',
            privatecircle_invite_token: cleanToken,
          },
        },
      });

      if (error) {
        return { user: null, session: null, error: formatSignUpError(error) };
      }

      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        return {
          user: null,
          session: null,
          error: 'An account with this email already exists. Please log in instead.',
        };
      }

      if (data.user && data.session) {
        // The database auth trigger consumes the invitation and creates the profile atomically.
        const profile = await this.fetchProfile(data.user.id);
        if (!profile || profile.status !== 'active') {
          await supabase.auth.signOut();
          return {
            user: null,
            session: null,
            error: 'PrivateCircle could not verify the new account profile. Contact the administrator.',
          };
        }
        return { user: mapProfileToUser(profile), session: data.session, error: null };
      }

      // Email confirmation may be required before a session/profile can be fetched.
      return { user: null, session: null, error: null };
    } catch (err: any) {
      return { user: null, session: null, error: formatSignUpError(err) };
    }
  },

  /**
   * Sign in using email and password.
   */
  async signIn(email: string, password: string): Promise<{ user: User | null; session: Session | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { user: null, session: null, error: 'Supabase is not configured. Please use Mock Mode.' };
    }

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        return { user: null, session: null, error: formatAuthError(error) };
      }

      if (!data.user) {
        return { user: null, session: null, error: 'User could not be found.' };
      }

      const profile = await this.fetchProfile(data.user.id);
      if (!profile || profile.status !== 'active') {
        // Fail closed: an auth account without an active database profile is not an app member.
        await supabase.auth.signOut();
        return {
          user: null,
          session: null,
          error: profile?.status === 'suspended'
            ? 'This account is currently suspended by circle administrators.'
            : 'This account is not an active PrivateCircle member. Ask an administrator for help.',
        };
      }

      return { user: mapProfileToUser(profile), session: data.session, error: null };
    } catch (err: any) {
      return { user: null, session: null, error: formatAuthError(err) };
    }
  },

  /**
   * Modular OAuth sign-in abstraction (Google & Facebook ready).
   * Allows Google or Facebook providers to be activated in the future
   * without altering the application's core login architecture.
   */
  async signInWithOAuth(
    provider: AuthOAuthProvider,
    redirectTo?: string
  ): Promise<{ url?: string; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { error: 'Supabase is not configured.' };
    }

    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: redirectTo || window.location.origin,
        },
      });

      if (error) {
        return { error: formatAuthError(error) };
      }

      return { url: data.url || undefined, error: null };
    } catch (err: any) {
      return { error: formatAuthError(err) };
    }
  },

  /**
   * Sign out the active user and revoke session tokens.
   */
  async signOut(): Promise<{ error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { error: null };
    }

    try {
      const { error } = await supabase.auth.signOut();
      if (error) {
        return { error: formatAuthError(error) };
      }
      return { error: null };
    } catch (err: any) {
      return { error: formatAuthError(err) };
    }
  },

  /**
   * Send a password reset email via Supabase Auth.
   */
  async resetPassword(email: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase is not configured.' };
    }

    const cleanEmail = email?.trim() || '';
    if (!cleanEmail || !SIGNUP_EMAIL_REGEX.test(cleanEmail)) {
      return { success: false, error: 'Please enter a valid account email address.' };
    }

    try {
      const redirectTo =
        typeof window !== 'undefined' && window.location?.origin
          ? window.location.origin
          : undefined;
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo,
      });

      if (error) {
        return { success: false, error: formatAuthError(error) };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: formatAuthError(err) };
    }
  },

  /**
   * Update the currently authenticated (or password-recovery) user's password via Supabase Auth.
   */
  async updatePassword(newPassword: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase is not configured.' };
    }

    if (!newPassword || newPassword.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters long.' };
    }

    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (error) {
        return { success: false, error: formatAuthError(error) };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: formatAuthError(err) };
    }
  },

  /**
   * Retrieve active session on boot.
   */
  async getSession(): Promise<{ session: Session | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { session: null, error: null };
    }

    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        return { session: null, error: formatAuthError(error) };
      }
      return { session: data.session, error: null };
    } catch (err: any) {
      return { session: null, error: formatAuthError(err) };
    }
  },

  /**
   * Fetch profile record from public.profiles for a given user UUID.
   */
  async fetchProfile(userId: string): Promise<Record<string, any> | null> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) return null;

    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      if (error) {
        console.warn('[AuthService] Profile fetch notice:', error.message);
        return null;
      }

      return data;
    } catch (err) {
      console.warn('[AuthService] Profile fetch exception:', err);
      return null;
    }
  },

  /**
   * Update only the column-granted safe profile fields on public.profiles.
   * Never sends privileged columns (role, status, email, partner_id, updated_at).
   */
  async updateOwnProfile(
    userId: string,
    updates: Partial<
      Pick<
        User,
        | 'name'
        | 'avatarBg'
        | 'avatarPath'
        | 'avatarUrl'
        | 'bio'
        | 'relationshipStartDate'
        | 'locationSettings'
        | 'privacySettings'
      >
    >
  ): Promise<{ user: User | null; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { user: null, error: 'Supabase is not configured.' };
    }

    const payload: Record<string, any> = {};
    if (updates.name !== undefined) payload.name = updates.name;
    if (updates.avatarBg !== undefined) payload.avatar_bg = updates.avatarBg;
    if (updates.avatarPath !== undefined) {
      payload.avatar_url = updates.avatarPath || null;
    } else if (updates.avatarUrl === '') {
      payload.avatar_url = null;
    }
    if (updates.bio !== undefined) payload.bio = updates.bio;
    if (updates.relationshipStartDate !== undefined) {
      payload.relationship_start_date = updates.relationshipStartDate;
    }
    if (updates.locationSettings !== undefined) {
      payload.location_settings = updates.locationSettings;
    }
    if (updates.privacySettings !== undefined) {
      payload.privacy_settings = updates.privacySettings;
    }

    if (Object.keys(payload).length === 0) {
      return { user: null, error: null };
    }

    try {
      const { data, error } = await supabase
        .from('profiles')
        .update(payload)
        .eq('id', userId)
        .select('*')
        .single();

      if (error) {
        return { user: null, error: formatAuthError(error) };
      }

      return { user: data ? mapProfileToUser(data) : null, error: null };
    } catch (err: any) {
      return { user: null, error: formatAuthError(err) };
    }
  },

  /**
   * Listen for real-time auth state transitions across tabs/windows.
   */
  onAuthStateChange(callback: (event: AuthChangeEvent, session: Session | null) => void) {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { unsubscribe: () => {} };
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      callback(event, session);
    });

    return {
      unsubscribe: () => subscription.unsubscribe(),
    };
  },
};

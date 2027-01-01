import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { User } from '../types';

export const ALLOWED_AVATAR_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB

const AVATAR_SIGNED_URL_TTL = 60 * 60 * 24; // 24 hours
const AVATAR_CACHE_BUFFER_MS = 60 * 1000;

interface CachedAvatarUrl {
  url: string;
  expiresAt: number;
}

const signedAvatarCache = new Map<string, CachedAvatarUrl>();

export const isDirectAvatarUrl = (value?: string | null): boolean =>
  Boolean(
    value &&
      (value.startsWith('http://') ||
        value.startsWith('https://') ||
        value.startsWith('blob:') ||
        value.startsWith('data:'))
  );

function extensionForMime(file: File): string {
  switch (file.type) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/jpeg':
    default:
      return 'jpg';
  }
}

export function validateAvatarFile(file: File | null | undefined): string | null {
  if (!file) return 'Please choose an image file.';
  if (!ALLOWED_AVATAR_MIME_TYPES.includes(file.type as (typeof ALLOWED_AVATAR_MIME_TYPES)[number])) {
    return 'Please upload a JPEG, PNG, WebP, or GIF image (SVG files are not allowed).';
  }
  if (file.size <= 0) {
    return 'The selected image file is empty.';
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return 'Profile picture must be 5 MB or smaller.';
  }
  return null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read image preview.'));
    };
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
}

export const AvatarService = {
  /**
   * Validates and uploads a user's profile picture to the private `avatars` Storage bucket
   * (or encodes a local data URL in Mock Mode).
   */
  async uploadAvatar(
    userId: string,
    file: File
  ): Promise<{ path: string | null; url: string | null; error: string | null }> {
    const validationError = validateAvatarFile(file);
    if (validationError) {
      return { path: null, url: null, error: validationError };
    }

    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      try {
        const dataUrl = await readFileAsDataUrl(file);
        return { path: null, url: dataUrl, error: null };
      } catch (err: any) {
        return { path: null, url: null, error: err?.message || 'Could not process image.' };
      }
    }

    if (!userId) {
      return { path: null, url: null, error: 'You must be signed in to upload a profile picture.' };
    }

    try {
      const ext = extensionForMime(file);
      const filePath = `${userId}/avatar-${Date.now()}.${ext}`;

      const { data: uploadData, error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: false,
          contentType: file.type,
        });

      if (uploadError) {
        return { path: null, url: null, error: uploadError.message };
      }

      const storedPath = uploadData?.path || filePath;
      const { data: signedData, error: signedError } = await supabase.storage
        .from('avatars')
        .createSignedUrl(storedPath, AVATAR_SIGNED_URL_TTL);

      if (signedError || !signedData?.signedUrl) {
        return {
          path: storedPath,
          url: null,
          error: signedError?.message || 'Uploaded image, but failed to generate preview link.',
        };
      }

      signedAvatarCache.set(storedPath, {
        url: signedData.signedUrl,
        expiresAt: Date.now() + AVATAR_SIGNED_URL_TTL * 1000 - AVATAR_CACHE_BUFFER_MS,
      });

      return { path: storedPath, url: signedData.signedUrl, error: null };
    } catch (err: any) {
      return { path: null, url: null, error: err?.message || 'Failed to upload profile picture.' };
    }
  },

  /**
   * Resolves a stored avatar object path into a signed URL (or returns direct URLs untouched).
   */
  async resolveAvatarUrl(avatarPathOrUrl?: string | null): Promise<string | null> {
    if (!avatarPathOrUrl) return null;
    if (isDirectAvatarUrl(avatarPathOrUrl)) return avatarPathOrUrl;

    const cached = signedAvatarCache.get(avatarPathOrUrl);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.url;
    }

    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) return null;

    try {
      const { data, error } = await supabase.storage
        .from('avatars')
        .createSignedUrl(avatarPathOrUrl, AVATAR_SIGNED_URL_TTL);

      if (error || !data?.signedUrl) return null;

      signedAvatarCache.set(avatarPathOrUrl, {
        url: data.signedUrl,
        expiresAt: Date.now() + AVATAR_SIGNED_URL_TTL * 1000 - AVATAR_CACHE_BUFFER_MS,
      });
      return data.signedUrl;
    } catch {
      return null;
    }
  },

  /**
   * Best-effort removal of a previously uploaded avatar object from the private `avatars` bucket.
   */
  async deleteAvatar(avatarPath?: string | null): Promise<void> {
    if (!avatarPath || isDirectAvatarUrl(avatarPath)) return;
    signedAvatarCache.delete(avatarPath);

    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) return;

    try {
      await supabase.storage.from('avatars').remove([avatarPath]);
    } catch {
      // Ignore cleanup errors after profile update already succeeded.
    }
  },

  /**
   * Resolves signed display URLs for a user list in parallel without mutating missing entries.
   */
  async hydrateUserAvatars(users: User[]): Promise<User[]> {
    return Promise.all(
      users.map(async (u) => {
        if (!u.avatarPath || (u.avatarUrl && isDirectAvatarUrl(u.avatarUrl))) {
          return u;
        }
        const resolved = await this.resolveAvatarUrl(u.avatarPath);
        return resolved ? { ...u, avatarUrl: resolved } : u;
      })
    );
  },

  /**
   * Clears the in-memory signed avatar URL cache (for sign-out or tests).
   */
  clearCache(): void {
    signedAvatarCache.clear();
  },
};

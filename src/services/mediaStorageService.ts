import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { Attachment } from '../types';

/**
 * Short-lived TTL for private attachment signed URLs (5 minutes).
 *
 * Security note on blocking/removal:
 * Supabase Storage signed URLs are self-contained bearer JWTs. A URL that was
 * already issued before a user was blocked remains usable until its TTL expires
 * (it cannot be individually revoked without rotating project signing secrets
 * or deleting the object). Keeping TTL at 300s (instead of 7 days) reduces
 * residual exposure by 99.95%; RLS immediately blocks issuing or renewing any
 * new signed URLs once a block or contact removal takes effect.
 */
export const ATTACHMENT_SIGNED_URL_TTL_SECONDS = 300;
const MIN_SIGNED_URL_TTL_SECONDS = 60;
const MAX_SIGNED_URL_TTL_SECONDS = 900;

export function clampSignedUrlTtl(seconds?: number): number {
  const value = typeof seconds === 'number' && Number.isFinite(seconds)
    ? Math.floor(seconds)
    : ATTACHMENT_SIGNED_URL_TTL_SECONDS;
  return Math.min(MAX_SIGNED_URL_TTL_SECONDS, Math.max(MIN_SIGNED_URL_TTL_SECONDS, value));
}

export interface UploadAttachmentOptions {
  durationSeconds?: number;
  waveform?: number[];
  filename?: string;
  userId?: string;
}

export interface UploadAttachmentResult {
  attachment: (Attachment & { filePath?: string }) | null;
  error: string | null;
}

export const MediaStorageService = {
  /**
   * Upload an image, video, or voice note to the private "attachments" Supabase Storage bucket
   */
  async uploadAttachment(
    file: File | Blob,
    fileType: 'image' | 'video' | 'audio',
    options?: UploadAttachmentOptions
  ): Promise<UploadAttachmentResult> {
    const rawFilename =
      options?.filename ||
      (file instanceof File ? file.name : `attachment-${Date.now()}.${fileType === 'audio' ? 'wav' : 'bin'}`);
    const sanitizedFilename = rawFilename.replace(/[^a-zA-Z0-9._-]/g, '_');

    const supabase = getSupabaseClient();

    // Local / Mock Mode fallback
    if (!isSupabaseConfigured() || !supabase) {
      const localUrl = URL.createObjectURL(file);
      const mockAttachment: Attachment & { filePath?: string } = {
        id: `att-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        type: fileType,
        url: localUrl,
        name: sanitizedFilename,
        sizeBytes: file.size,
        durationSeconds: options?.durationSeconds,
        waveform: options?.waveform,
      };
      return { attachment: mockAttachment, error: null };
    }

    try {
      // Resolve authenticated user ID
      let userId = options?.userId;
      if (!userId) {
        const { data: authData } = await supabase.auth.getUser();
        userId = authData?.user?.id;
      }

      if (!userId) {
        return { attachment: null, error: 'User must be authenticated to upload media.' };
      }

      const filePath = `${userId}/${Date.now()}_${sanitizedFilename}`;

      // Upload file to private 'attachments' bucket
      const { data: uploadData, error: uploadError } = await supabase.storage
        .from('attachments')
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: false,
          contentType: file.type || undefined,
        });

      if (uploadError) {
        return { attachment: null, error: uploadError.message };
      }

      // Generate a short-lived signed URL (5 minutes) with automatic client renewal
      const ttlSeconds = clampSignedUrlTtl(ATTACHMENT_SIGNED_URL_TTL_SECONDS);
      const { data: signedData, error: signedError } = await supabase.storage
        .from('attachments')
        .createSignedUrl(filePath, ttlSeconds);

      if (signedError || !signedData?.signedUrl) {
        return { attachment: null, error: signedError?.message || 'Failed to generate signed URL' };
      }

      const attachment: Attachment & { filePath?: string } = {
        id: `att-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        type: fileType,
        url: signedData.signedUrl,
        filePath: uploadData.path,
        signedUrlExpiresAt: Date.now() + ttlSeconds * 1000,
        name: sanitizedFilename,
        sizeBytes: file.size,
        durationSeconds: options?.durationSeconds,
        waveform: options?.waveform,
      };

      return { attachment, error: null };
    } catch (err: any) {
      return { attachment: null, error: err.message || 'Media upload failed' };
    }
  },

  /**
   * Issues a short-lived signed URL (default 5 min, clamped 60s–900s) for a private attachment path.
   */
  async getSignedUrl(
    filePath: string,
    expiresIn = ATTACHMENT_SIGNED_URL_TTL_SECONDS
  ): Promise<string | null> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return null;
    }

    try {
      const ttlSeconds = clampSignedUrlTtl(expiresIn);
      const { data, error } = await supabase.storage
        .from('attachments')
        .createSignedUrl(filePath, ttlSeconds);

      if (error || !data?.signedUrl) {
        return null;
      }

      return data.signedUrl;
    } catch {
      return null;
    }
  },

  /**
   * Delete an attachment from Supabase Storage
   */
  async deleteAttachment(filePath: string): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { success: false, error: 'Supabase client is not configured' };
    }

    try {
      const { error } = await supabase.storage
        .from('attachments')
        .remove([filePath]);

      if (error) {
        return { success: false, error: error.message };
      }

      return { success: true, error: null };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to delete attachment' };
    }
  },
};

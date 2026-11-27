import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { CallType } from '../types';
import type { RealtimeChannel } from '@supabase/supabase-js';

export type CallSignalPayload =
  | {
      type: 'call-offer';
      callId: string;
      conversationId: string;
      senderId: string;
      senderName: string;
      callType: CallType;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'call-answer';
      callId: string;
      conversationId: string;
      senderId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'call-ice-candidate';
      callId: string;
      senderId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'call-end' | 'call-decline';
      callId: string;
      senderId: string;
    };

export interface CallSignalingHandlers {
  onOffer?: (signal: Extract<CallSignalPayload, { type: 'call-offer' }>) => void;
  onAnswer?: (signal: Extract<CallSignalPayload, { type: 'call-answer' }>) => void;
  onIceCandidate?: (signal: Extract<CallSignalPayload, { type: 'call-ice-candidate' }>) => void;
  onEndOrDecline?: (signal: Extract<CallSignalPayload, { type: 'call-end' | 'call-decline' }>) => void;
}

const CHANNEL_PREFIX = 'pc-call-';
const BROADCAST_EVENT = 'call-signal';

export const CallSignalingService = {
  getChannelName(userId: string): string {
    return `${CHANNEL_PREFIX}${userId}`;
  },

  /**
   * Subscribe to the authenticated user's personal WebRTC call signaling inbox.
   */
  subscribe(
    myUserId: string,
    handlers: CallSignalingHandlers
  ): { unsubscribe: () => void; channel: RealtimeChannel | null } {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !myUserId) {
      return { unsubscribe: () => {}, channel: null };
    }

    try {
      const channel = supabase
        .channel(this.getChannelName(myUserId), {
          config: {
            broadcast: { self: false },
          },
        })
        .on('broadcast', { event: BROADCAST_EVENT }, (envelope: any) => {
          const signal = (envelope?.payload || envelope) as CallSignalPayload | undefined;
          if (!signal || !signal.senderId || signal.senderId === myUserId || !signal.callId) {
            return;
          }

          switch (signal.type) {
            case 'call-offer':
              handlers.onOffer?.(signal);
              break;
            case 'call-answer':
              handlers.onAnswer?.(signal);
              break;
            case 'call-ice-candidate':
              handlers.onIceCandidate?.(signal);
              break;
            case 'call-end':
            case 'call-decline':
              handlers.onEndOrDecline?.(signal);
              break;
          }
        })
        .subscribe();

      return {
        channel,
        unsubscribe: () => {
          void supabase.removeChannel(channel);
        },
      };
    } catch (err) {
      console.warn('[CallSignalingService] Subscribe failed:', err);
      return { unsubscribe: () => {}, channel: null };
    }
  },

  /**
   * Send a WebRTC signaling message (offer, answer, ICE candidate, hangup) to targetUserId.
   */
  async sendSignal(
    targetUserId: string,
    signal: CallSignalPayload
  ): Promise<{ success: boolean; error: string | null }> {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase || !targetUserId) {
      return { success: false, error: 'Supabase signaling is unavailable' };
    }

    const channel = supabase.channel(this.getChannelName(targetUserId), {
      config: { broadcast: { self: false, ack: true } },
    });

    try {
      if (typeof channel.httpSend === 'function') {
        const res = await channel.httpSend(BROADCAST_EVENT, signal);
        if (!res.success) {
          return { success: false, error: res.error || 'Failed to send call signal' };
        }
        return { success: true, error: null };
      }

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Signaling channel timeout')), 5000);
        channel.subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            clearTimeout(timer);
            resolve();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            clearTimeout(timer);
            reject(new Error(`Signaling channel status: ${status}`));
          }
        });
      });

      const sendRes = await channel.send({
        type: 'broadcast',
        event: BROADCAST_EVENT,
        payload: signal,
      });

      return {
        success: sendRes === 'ok',
        error: sendRes === 'ok' ? null : `Signaling status: ${sendRes}`,
      };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Call signaling failed' };
    } finally {
      await supabase.removeChannel(channel).catch(() => {});
    }
  },
};

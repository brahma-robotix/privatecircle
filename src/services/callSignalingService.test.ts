import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CallSignalingService } from './callSignalingService';
import { WebRTCService } from './webrtcService';
import * as supabaseClientModule from './supabaseClient';

describe('CallSignalingService & WebRTCService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('subscribes to user signaling channel, ignores own signals, and dispatches valid signals', () => {
    let capturedCallback: ((envelope: any) => void) | null = null;

    const mockChannel = {
      on: vi.fn((_type: string, _filter: any, cb: (envelope: any) => void) => {
        capturedCallback = cb;
        return mockChannel;
      }),
      subscribe: vi.fn(() => mockChannel),
    };
    const mockRemoveChannel = vi.fn().mockResolvedValue('ok');

    const mockSupabase = {
      channel: vi.fn().mockReturnValue(mockChannel),
      removeChannel: mockRemoveChannel,
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

    const onOffer = vi.fn();
    const onAnswer = vi.fn();
    const onIceCandidate = vi.fn();
    const onEndOrDecline = vi.fn();

    const sub = CallSignalingService.subscribe('user-callee', {
      onOffer,
      onAnswer,
      onIceCandidate,
      onEndOrDecline,
    });

    expect(mockSupabase.channel).toHaveBeenCalledWith('pc-call-user-callee', {
      config: { broadcast: { self: false } },
    });
    expect(capturedCallback).not.toBeNull();

    // Ignore spoofed/self message
    capturedCallback!({
      payload: {
        type: 'call-offer',
        callId: 'call-1',
        conversationId: 'conv-1',
        senderId: 'user-callee',
        senderName: 'Self',
        callType: 'video',
        sdp: { type: 'offer', sdp: 'v=0' },
      },
    });
    expect(onOffer).not.toHaveBeenCalled();

    // Dispatch valid offer
    capturedCallback!({
      payload: {
        type: 'call-offer',
        callId: 'call-2',
        conversationId: 'conv-1',
        senderId: 'user-caller',
        senderName: 'Alex',
        callType: 'video',
        sdp: { type: 'offer', sdp: 'v=0' },
      },
    });
    expect(onOffer).toHaveBeenCalledTimes(1);

    // Dispatch valid answer, ICE candidate, and end signal
    capturedCallback!({
      payload: {
        type: 'call-answer',
        callId: 'call-2',
        conversationId: 'conv-1',
        senderId: 'user-caller',
        sdp: { type: 'answer', sdp: 'v=0' },
      },
    });
    capturedCallback!({
      payload: {
        type: 'call-ice-candidate',
        callId: 'call-2',
        senderId: 'user-caller',
        candidate: { candidate: 'candidate:1', sdpMid: '0' },
      },
    });
    capturedCallback!({
      payload: {
        type: 'call-end',
        callId: 'call-2',
        senderId: 'user-caller',
      },
    });

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onIceCandidate).toHaveBeenCalledTimes(1);
    expect(onEndOrDecline).toHaveBeenCalledTimes(1);

    sub.unsubscribe();
    expect(mockRemoveChannel).toHaveBeenCalledWith(mockChannel);
  });

  it('sends signaling payload via httpSend and cleans up transient channel', async () => {
    const mockHttpSend = vi.fn().mockResolvedValue({ success: true });
    const mockChannel = {
      httpSend: mockHttpSend,
    };
    const mockRemoveChannel = vi.fn().mockResolvedValue('ok');

    const mockSupabase = {
      channel: vi.fn().mockReturnValue(mockChannel),
      removeChannel: mockRemoveChannel,
    } as any;

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue(mockSupabase);

    const res = await CallSignalingService.sendSignal('user-partner', {
      type: 'call-end',
      callId: 'call-99',
      senderId: 'user-me',
    });

    expect(res.success).toBe(true);
    expect(mockSupabase.channel).toHaveBeenCalledWith('pc-call-user-partner', {
      config: { broadcast: { self: false, ack: true } },
    });
    expect(mockHttpSend).toHaveBeenCalledWith('call-signal', {
      type: 'call-end',
      callId: 'call-99',
      senderId: 'user-me',
    });
    expect(mockRemoveChannel).toHaveBeenCalledWith(mockChannel);
  });

  it('buffers ICE candidates until remoteDescription is set and flushes on answer', async () => {
    const addIceCandidateMock = vi.fn().mockResolvedValue(undefined);
    const setRemoteDescriptionMock = vi.fn(function (this: any, desc: any) {
      this.remoteDescription = desc;
      return Promise.resolve();
    });

    const originalRtc = globalThis.RTCPeerConnection;
    const originalRtcDesc = globalThis.RTCSessionDescription;
    const originalRtcIce = globalThis.RTCIceCandidate;

    (globalThis as any).RTCSessionDescription = function (desc: any) {
      return desc;
    };
    (globalThis as any).RTCIceCandidate = function (cand: any) {
      return cand;
    };
    (globalThis as any).RTCPeerConnection = function () {
      return {
        remoteDescription: null,
        addTrack: vi.fn(),
        setRemoteDescription: setRemoteDescriptionMock,
        addIceCandidate: addIceCandidateMock,
        close: vi.fn(),
      };
    };

    try {
      const rtc = new WebRTCService();
      rtc.initPeerConnection();

      // Add ICE candidate BEFORE remote description arrives -> must buffer
      await rtc.addIceCandidate({ candidate: 'candidate:early', sdpMid: '0' });
      expect(addIceCandidateMock).not.toHaveBeenCalled();

      // Apply remote answer -> flushes queued ICE candidate
      await rtc.handleAnswer({ type: 'answer', sdp: 'v=0' });
      expect(setRemoteDescriptionMock).toHaveBeenCalledTimes(1);
      expect(addIceCandidateMock).toHaveBeenCalledWith({
        candidate: 'candidate:early',
        sdpMid: '0',
      });
    } finally {
      (globalThis as any).RTCPeerConnection = originalRtc;
      (globalThis as any).RTCSessionDescription = originalRtcDesc;
      (globalThis as any).RTCIceCandidate = originalRtcIce;
    }
  });
});

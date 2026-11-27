import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { ActiveCall, CallLogRecord, CallType } from '../types';
import { INITIAL_CALL_LOGS } from '../data/mockData';
import { CircleDataService } from '../services/circleDataService';
import { CallSignalingService } from '../services/callSignalingService';
import { webrtcService } from '../services/webrtcService';
import { useAuth } from './AuthContext';
import { useChat } from './ChatContext';
import { ProviderBootstrapProps, formatCurrentTime } from './contextConfig';

export interface CallingContextValue {
  activeCall: ActiveCall | null;
  callLogs: CallLogRecord[];
  startCall: (
    conversationId: string,
    partnerId: string,
    partnerName: string,
    callType: CallType
  ) => void;
  acceptCall: () => void;
  endCall: () => void;
  toggleCallMute: () => void;
  toggleCallVideo: () => void;
  toggleCallScreenShare: () => void;
  resetCallingMockState: () => void;
}

const CallingContext = createContext<CallingContextValue | undefined>(undefined);

export const CallingProvider: React.FC<ProviderBootstrapProps> = ({
  children,
  isTestEnv,
  useSupabaseState,
  saved,
}) => {
  const { currentUser, users, authMode } = useAuth();
  const { conversations } = useChat();

  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [callLogs, setCallLogs] = useState<CallLogRecord[]>(
    useSupabaseState ? [] : saved?.callLogs || INITIAL_CALL_LOGS
  );

  const activeCallRef = useRef<ActiveCall | null>(activeCall);
  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  const usersRef = useRef(users);
  useEffect(() => {
    usersRef.current = users;
  }, [users]);

  const conversationsRef = useRef(conversations);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  // Call duration counter (scoped strictly to CallingContext)
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    if (activeCall && activeCall.status === 'connected') {
      interval = setInterval(() => {
        setActiveCall((prev) =>
          prev ? { ...prev, durationSeconds: prev.durationSeconds + 1 } : null
        );
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [activeCall?.status]);

  // Hydrate or clear call logs when Supabase user changes
  useEffect(() => {
    if (isTestEnv) return;
    if (authMode !== 'supabase' || !currentUser) {
      webrtcService.endCall();
      setActiveCall(null);
      if (useSupabaseState) {
        setCallLogs([]);
      }
      return;
    }

    let isMounted = true;
    const directory = users.length > 0 ? users : [currentUser];
    CircleDataService.fetchCallLogs(currentUser.id, directory).then(({ data }) => {
      if (isMounted) setCallLogs(data);
    });

    return () => {
      isMounted = false;
    };
  }, [authMode, currentUser?.id, users.length]);

  const setupPeerCallbacks = (callId: string, partnerId: string) => {
    const activeUserId = currentUser?.id;
    webrtcService.setCallbacks({
      onIceCandidate: (candidate) => {
        if (!activeUserId) return;
        const candidateInit =
          typeof candidate.toJSON === 'function' ? candidate.toJSON() : candidate;
        void CallSignalingService.sendSignal(partnerId, {
          type: 'call-ice-candidate',
          callId,
          senderId: activeUserId,
          candidate: candidateInit,
        });
      },
      onConnectionStateChange: (connectionState) => {
        setActiveCall((prev) =>
          prev && prev.id === callId ? { ...prev, connectionState } : prev
        );
      },
    });
  };

  const finishCall = (endedCall: ActiveCall, notifyPeer: boolean) => {
    webrtcService.endCall();

    const direction = endedCall.direction || 'outgoing';
    const logStatus = endedCall.status === 'connected' ? 'completed' : 'missed';
    const tempLogId = `call-log-${Date.now()}`;

    const newLog: CallLogRecord = {
      id: tempLogId,
      partnerId: endedCall.partnerId,
      partnerName: endedCall.partnerName,
      callType: endedCall.callType,
      direction,
      status: logStatus,
      durationSeconds: endedCall.durationSeconds,
      timestamp: 'Just now',
    };
    setCallLogs((prev) => [newLog, ...prev]);

    if (authMode === 'supabase' && currentUser && !isTestEnv) {
      if (notifyPeer) {
        void CallSignalingService.sendSignal(endedCall.partnerId, {
          type: endedCall.status === 'incoming' ? 'call-decline' : 'call-end',
          callId: endedCall.id,
          senderId: currentUser.id,
        });
      }

      if (direction === 'outgoing') {
        CircleDataService.createCallLog({
          callerId: currentUser.id,
          receiverId: endedCall.partnerId,
          conversationId: endedCall.conversationId,
          callType: endedCall.callType,
          direction: 'outgoing',
          status: logStatus,
          durationSeconds: endedCall.durationSeconds,
        }).then(({ log }) => {
          if (log) {
            setCallLogs((prev) =>
              prev.map((c) =>
                c.id === tempLogId ? { ...log, partnerName: endedCall.partnerName } : c
              )
            );
          }
        });
      }
    }

    setActiveCall({
      ...endedCall,
      status: 'ended',
    });
    setTimeout(() => {
      setActiveCall((prev) => (prev && prev.id === endedCall.id ? null : prev));
    }, 1500);
  };

  // Subscribe to incoming two-user WebRTC signaling when authenticated in Supabase mode
  useEffect(() => {
    if (authMode !== 'supabase' || !currentUser || isTestEnv) return;

    const { unsubscribe } = CallSignalingService.subscribe(currentUser.id, {
      onOffer: (signal) => {
        const senderInDirectory = usersRef.current.find((u) => u.id === signal.senderId);
        const senderInConversation = conversationsRef.current.some((c) =>
          c.participantIds.includes(signal.senderId)
        );
        if (!senderInDirectory && !senderInConversation) {
          return;
        }

        const existingCall = activeCallRef.current;
        if (existingCall && existingCall.status !== 'ended') {
          void CallSignalingService.sendSignal(signal.senderId, {
            type: 'call-decline',
            callId: signal.callId,
            senderId: currentUser.id,
          });
          return;
        }

        setActiveCall({
          id: signal.callId,
          conversationId: signal.conversationId,
          partnerId: signal.senderId,
          partnerName: senderInDirectory?.name || signal.senderName || 'Circle Member',
          callType: signal.callType,
          status: 'incoming',
          durationSeconds: 0,
          isMuted: false,
          isVideoOff: false,
          isScreenSharing: false,
          direction: 'incoming',
          pendingOffer: signal.sdp,
        });
      },
      onAnswer: async (signal) => {
        const currentCall = activeCallRef.current;
        if (
          !currentCall ||
          currentCall.id !== signal.callId ||
          currentCall.partnerId !== signal.senderId
        ) {
          return;
        }
        await webrtcService.handleAnswer(signal.sdp);
        setActiveCall((prev) =>
          prev && prev.id === signal.callId
            ? { ...prev, status: 'connected', startedAt: formatCurrentTime() }
            : prev
        );
      },
      onIceCandidate: async (signal) => {
        const currentCall = activeCallRef.current;
        if (
          !currentCall ||
          currentCall.id !== signal.callId ||
          currentCall.partnerId !== signal.senderId
        ) {
          return;
        }
        await webrtcService.addIceCandidate(signal.candidate);
      },
      onEndOrDecline: (signal) => {
        const currentCall = activeCallRef.current;
        if (
          !currentCall ||
          currentCall.id !== signal.callId ||
          currentCall.partnerId !== signal.senderId
        ) {
          return;
        }
        finishCall(currentCall, false);
      },
    });

    return () => {
      unsubscribe();
    };
  }, [authMode, currentUser?.id]);

  const startCall = (
    conversationId: string,
    partnerId: string,
    partnerName: string,
    callType: CallType
  ) => {
    const callId = `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setActiveCall({
      id: callId,
      conversationId,
      partnerId,
      partnerName,
      callType,
      status: 'outgoing',
      durationSeconds: 0,
      isMuted: false,
      isVideoOff: false,
      isScreenSharing: false,
      direction: 'outgoing',
    });

    if (authMode === 'supabase' && currentUser && !isTestEnv) {
      void (async () => {
        setupPeerCallbacks(callId, partnerId);
        await webrtcService.startLocalStream(callType === 'video');
        webrtcService.initPeerConnection();
        const offer = await webrtcService.createOffer();
        if (!offer || activeCallRef.current?.id !== callId) return;

        await CallSignalingService.sendSignal(partnerId, {
          type: 'call-offer',
          callId,
          conversationId,
          senderId: currentUser.id,
          senderName: currentUser.name,
          callType,
          sdp: offer,
        });
      })();
    }
  };

  const acceptCall = () => {
    if (!activeCall) return;
    const acceptedCall = activeCall;

    setActiveCall({
      ...acceptedCall,
      status: 'connected',
      startedAt: formatCurrentTime(),
    });

    if (
      authMode === 'supabase' &&
      currentUser &&
      !isTestEnv &&
      acceptedCall.status === 'incoming' &&
      acceptedCall.pendingOffer
    ) {
      const offer = acceptedCall.pendingOffer;
      void (async () => {
        setupPeerCallbacks(acceptedCall.id, acceptedCall.partnerId);
        await webrtcService.startLocalStream(acceptedCall.callType === 'video');
        webrtcService.initPeerConnection();
        const answer = await webrtcService.handleOfferAndCreateAnswer(offer);
        if (!answer) return;

        await CallSignalingService.sendSignal(acceptedCall.partnerId, {
          type: 'call-answer',
          callId: acceptedCall.id,
          conversationId: acceptedCall.conversationId,
          senderId: currentUser.id,
          sdp: answer,
        });
      })();
    }
  };

  const endCall = () => {
    if (!activeCall) return;
    finishCall(activeCall, true);
  };

  const toggleCallMute = () => {
    if (!activeCall) return;
    const nextMuted = !activeCall.isMuted;
    webrtcService.toggleAudio(!nextMuted);
    setActiveCall({
      ...activeCall,
      isMuted: nextMuted,
    });
  };

  const toggleCallVideo = () => {
    if (!activeCall) return;
    const nextVideoOff = !activeCall.isVideoOff;
    webrtcService.toggleVideo(!nextVideoOff);
    setActiveCall({
      ...activeCall,
      isVideoOff: nextVideoOff,
    });
  };

  const toggleCallScreenShare = () => {
    if (!activeCall) return;
    setActiveCall({
      ...activeCall,
      isScreenSharing: !activeCall.isScreenSharing,
    });
  };

  const resetCallingMockState = () => {
    webrtcService.endCall();
    setActiveCall(null);
    setCallLogs(INITIAL_CALL_LOGS);
  };

  return (
    <CallingContext.Provider
      value={{
        activeCall,
        callLogs,
        startCall,
        acceptCall,
        endCall,
        toggleCallMute,
        toggleCallVideo,
        toggleCallScreenShare,
        resetCallingMockState,
      }}
    >
      {children}
    </CallingContext.Provider>
  );
};

export const useCalling = (): CallingContextValue => {
  const ctx = useContext(CallingContext);
  if (!ctx) {
    throw new Error('useCalling must be used within a CallingProvider');
  }
  return ctx;
};

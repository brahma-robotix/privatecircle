import React, { useEffect, useRef, useState } from 'react';
import { useAuth, useCalling } from '../../context/AppContext';
import { webrtcService } from '../../services/webrtcService';

export const CallModal: React.FC = () => {
  const { authMode } = useAuth();
  const {
    activeCall,
    acceptCall,
    endCall,
    toggleCallMute,
    toggleCallVideo,
  } = useCalling();

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const [hasLocalStream, setHasLocalStream] = useState(false);
  const [hasRemoteStream, setHasRemoteStream] = useState(false);

  const isVideo = activeCall?.callType === 'video';
  const isCloudCall = authMode === 'supabase';

  useEffect(() => {
    if (!activeCall) return;

    const attachLocal = (stream: MediaStream | null) => {
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      setHasLocalStream(Boolean(stream));
    };

    const attachRemote = (stream: MediaStream | null) => {
      if (remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = stream;
      }
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = stream;
      }
      setHasRemoteStream(Boolean(stream && stream.getTracks().length > 0));
    };

    attachLocal(webrtcService.getLocalStream());
    attachRemote(webrtcService.getRemoteStream());

    const unsubscribeRemote = webrtcService.addRemoteStreamListener(attachRemote);

    // In mock mode, optionally preview local media when connected if browser hardware exists
    if (!isCloudCall && activeCall.status === 'connected' && !webrtcService.getLocalStream()) {
      void webrtcService.startLocalStream(isVideo).then(attachLocal);
    }

    return () => {
      unsubscribeRemote();
      if (activeCall.status === 'ended') {
        setHasLocalStream(false);
        setHasRemoteStream(false);
      }
    };
  }, [activeCall?.id, activeCall?.status, isVideo, isCloudCall]);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = webrtcService.getLocalStream();
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = webrtcService.getRemoteStream();
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = webrtcService.getRemoteStream();
    }
  });

  if (!activeCall) return null;

  const formatDuration = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="call-overlay" role="dialog" aria-modal="true">
      <div className="call-card">
        {/* Remote audio sink for both voice and video calls */}
        <audio ref={remoteAudioRef} autoPlay playsInline style={{ display: 'none' }} />

        {/* Call Mode / Connection Status Banner */}
        <div className="call-prototype-badge">
          {isCloudCall ? (
            hasRemoteStream || activeCall.connectionState === 'connected' ? (
              <span>🟢 LIVE WEBRTC: Peer-to-Peer Encrypted Stream Connected</span>
            ) : (
              <span>📡 WEBRTC SIGNALING: Private End-to-End Session</span>
            )
          ) : hasLocalStream ? (
            <span>🟢 LIVE WEBRTC: Media Stream Connected</span>
          ) : (
            <span>⚠️ PROTOTYPE DEMO: Simulated Calling Interface (No hardware media stream)</span>
          )}
        </div>

        <div className="call-header-info">
          <div className="call-avatar-pulse">
            <div className="call-avatar">
              {activeCall.partnerName.charAt(0)}
            </div>
          </div>
          <h3 className="call-partner-name">{activeCall.partnerName}</h3>
          <span className="call-type-indicator">
            {isVideo ? '📹 Private Video Call' : '📞 Private Voice Call'}
          </span>
          <span className="call-status-label">
            {activeCall.status === 'outgoing' && 'Calling... (Ringing)'}
            {activeCall.status === 'incoming' && 'Incoming Call...'}
            {activeCall.status === 'connected' && `Connected • ${formatDuration(activeCall.durationSeconds)}`}
            {activeCall.status === 'ended' && 'Call Ended'}
          </span>
        </div>

        {/* Video preview box when video call is connected */}
        {isVideo && activeCall.status === 'connected' && (
          <div className="call-video-preview">
            <div className="video-placeholder-partner">
              {activeCall.isVideoOff && !hasRemoteStream ? (
                <div className="video-off-notice">
                  <span>📷 Camera is turned off</span>
                </div>
              ) : hasRemoteStream ? (
                <video
                  ref={remoteVideoRef}
                  autoPlay
                  playsInline
                  className="video-mock-feed"
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <div className="video-mock-feed">
                  <span className="video-feed-name">{activeCall.partnerName}</span>
                  <div className="video-mock-visual">
                    <span className="visual-circle">👤</span>
                  </div>
                </div>
              )}
            </div>
            <div className="video-placeholder-self">
              {hasLocalStream && !activeCall.isVideoOff ? (
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '6px' }}
                />
              ) : (
                <span>{activeCall.isVideoOff ? 'Cam Off' : 'You'}</span>
              )}
            </div>
          </div>
        )}

        {/* Call Controls */}
        <div className="call-controls-container">
          {activeCall.status === 'outgoing' && (
            <div className="call-action-row">
              {!isCloudCall && (
                <button
                  className="btn-call-action btn-call-accept"
                  onClick={acceptCall}
                  title="Simulate partner answering the call"
                >
                  ✓ Simulate Answer
                </button>
              )}
              <button
                className="btn-call-action btn-call-decline"
                onClick={endCall}
                title="Cancel call"
              >
                ✕ Cancel Call
              </button>
            </div>
          )}

          {activeCall.status === 'incoming' && (
            <div className="call-action-row">
              <button
                className="btn-call-action btn-call-accept"
                onClick={acceptCall}
              >
                Accept
              </button>
              <button
                className="btn-call-action btn-call-decline"
                onClick={endCall}
              >
                Decline
              </button>
            </div>
          )}

          {activeCall.status === 'connected' && (
            <div className="call-connected-controls">
              <button
                className={`btn-control-circle ${activeCall.isMuted ? 'active-mute' : ''}`}
                onClick={toggleCallMute}
                title={activeCall.isMuted ? 'Unmute microphone' : 'Mute microphone'}
              >
                {activeCall.isMuted ? '🔇' : '🎙️'}
                <span className="btn-label">{activeCall.isMuted ? 'Unmute' : 'Mute'}</span>
              </button>

              {isVideo && (
                <button
                  className={`btn-control-circle ${activeCall.isVideoOff ? 'active-video-off' : ''}`}
                  onClick={toggleCallVideo}
                  title={activeCall.isVideoOff ? 'Turn camera on' : 'Turn camera off'}
                >
                  {activeCall.isVideoOff ? '🚫' : '📹'}
                  <span className="btn-label">{activeCall.isVideoOff ? 'Camera On' : 'Camera Off'}</span>
                </button>
              )}

              <button
                className="btn-control-circle btn-end-call"
                onClick={endCall}
                title="End private call"
              >
                ☎️
                <span className="btn-label">End Call</span>
              </button>
            </div>
          )}

          {activeCall.status === 'ended' && (
            <div className="call-ended-notice">
              <span>Closing call window...</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

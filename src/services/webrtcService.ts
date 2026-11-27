/**
 * WebRTC Calling Service
 * Manages local and remote audio/video media streams, STUN configuration,
 * ICE candidate buffering, and peer-to-peer signaling for PrivateCircle calls.
 */

export interface WebRTCCallbacks {
  onRemoteStream?: (stream: MediaStream) => void;
  onIceCandidate?: (candidate: RTCIceCandidate) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  onError?: (err: Error) => void;
}

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

export class WebRTCService {
  private peerConnection: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private callbacks: WebRTCCallbacks = {};
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private remoteStreamListeners = new Set<(stream: MediaStream | null) => void>();

  constructor(callbacks?: WebRTCCallbacks) {
    if (callbacks) {
      this.callbacks = callbacks;
    }
  }

  public setCallbacks(callbacks: WebRTCCallbacks) {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  public addRemoteStreamListener(
    listener: (stream: MediaStream | null) => void
  ): () => void {
    this.remoteStreamListeners.add(listener);
    if (this.remoteStream && this.remoteStream.getTracks().length > 0) {
      listener(this.remoteStream);
    }
    return () => {
      this.remoteStreamListeners.delete(listener);
    };
  }

  private notifyRemoteStreamListeners(stream: MediaStream | null) {
    this.remoteStreamListeners.forEach((listener) => listener(stream));
    if (stream) {
      this.callbacks.onRemoteStream?.(stream);
    }
  }

  /**
   * Acquire local user media (camera/microphone), gracefully falling back to audio-only if camera fails.
   */
  public async startLocalStream(video = false): Promise<MediaStream | null> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return null;
    }

    if (this.localStream) {
      return this.localStream;
    }

    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: video
          ? {
              width: { ideal: 1280 },
              height: { ideal: 720 },
              facingMode: 'user',
            }
          : false,
      });
      return this.localStream;
    } catch (err: any) {
      if (video) {
        try {
          this.localStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: false,
          });
          return this.localStream;
        } catch (audioErr: any) {
          console.warn('[WebRTC] Could not capture audio fallback stream:', audioErr?.message || audioErr);
          this.callbacks.onError?.(audioErr);
          return null;
        }
      }
      console.warn('[WebRTC] Could not capture media stream:', err?.message || err);
      this.callbacks.onError?.(err);
      return null;
    }
  }

  /**
   * Initialize RTCPeerConnection with STUN servers
   */
  public initPeerConnection(): RTCPeerConnection | null {
    if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      return null;
    }

    this.cleanupPeerConnection();

    try {
      this.peerConnection = new RTCPeerConnection(ICE_SERVERS);
      this.remoteStream = typeof MediaStream !== 'undefined' ? new MediaStream() : null;

      if (this.localStream) {
        this.localStream.getTracks().forEach((track) => {
          if (this.localStream && this.peerConnection) {
            this.peerConnection.addTrack(track, this.localStream);
          }
        });
      }

      this.peerConnection.ontrack = (event) => {
        const stream = this.remoteStream;
        if (!stream) return;

        const tracks = event.streams?.[0]?.getTracks() || (event.track ? [event.track] : []);
        tracks.forEach((track) => {
          if (!stream.getTracks().some((existing) => existing.id === track.id)) {
            stream.addTrack(track);
          }
        });

        this.notifyRemoteStreamListeners(stream);
      };

      this.peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
          this.callbacks.onIceCandidate?.(event.candidate);
        }
      };

      this.peerConnection.onconnectionstatechange = () => {
        if (this.peerConnection) {
          this.callbacks.onConnectionStateChange?.(this.peerConnection.connectionState);
        }
      };

      return this.peerConnection;
    } catch (err: any) {
      console.warn('[WebRTC] PeerConnection init failed:', err?.message || err);
      return null;
    }
  }

  /**
   * Create SDP Offer
   */
  public async createOffer(): Promise<RTCSessionDescriptionInit | null> {
    if (!this.peerConnection) {
      this.initPeerConnection();
    }
    if (!this.peerConnection) return null;

    try {
      const offer = await this.peerConnection.createOffer();
      await this.peerConnection.setLocalDescription(offer);
      return offer;
    } catch (err: any) {
      console.error('[WebRTC] Failed to create offer:', err);
      this.callbacks.onError?.(err);
      return null;
    }
  }

  /**
   * Handle incoming offer and create SDP Answer
   */
  public async handleOfferAndCreateAnswer(
    offer: RTCSessionDescriptionInit
  ): Promise<RTCSessionDescriptionInit | null> {
    if (!this.peerConnection) {
      this.initPeerConnection();
    }
    if (!this.peerConnection) return null;

    try {
      const desc =
        typeof RTCSessionDescription !== 'undefined'
          ? new RTCSessionDescription(offer)
          : offer;
      await this.peerConnection.setRemoteDescription(desc);
      await this.flushPendingIceCandidates();

      const answer = await this.peerConnection.createAnswer();
      await this.peerConnection.setLocalDescription(answer);
      return answer;
    } catch (err: any) {
      console.error('[WebRTC] Failed to handle offer and create answer:', err);
      this.callbacks.onError?.(err);
      return null;
    }
  }

  /**
   * Set remote answer on caller side
   */
  public async handleAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.peerConnection) return;
    try {
      const desc =
        typeof RTCSessionDescription !== 'undefined'
          ? new RTCSessionDescription(answer)
          : answer;
      await this.peerConnection.setRemoteDescription(desc);
      await this.flushPendingIceCandidates();
    } catch (err: any) {
      console.error('[WebRTC] Failed to set remote answer:', err);
      this.callbacks.onError?.(err);
    }
  }

  /**
   * Add or buffer ICE candidate received from peer until remoteDescription is set
   */
  public async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.peerConnection || !this.peerConnection.remoteDescription) {
      this.pendingIceCandidates.push(candidate);
      return;
    }
    try {
      const ice =
        typeof RTCIceCandidate !== 'undefined'
          ? new RTCIceCandidate(candidate)
          : candidate;
      await this.peerConnection.addIceCandidate(ice);
    } catch (err: any) {
      console.error('[WebRTC] Failed to add ICE candidate:', err);
    }
  }

  private async flushPendingIceCandidates(): Promise<void> {
    if (!this.peerConnection || !this.peerConnection.remoteDescription) return;
    const queued = [...this.pendingIceCandidates];
    this.pendingIceCandidates = [];
    for (const candidate of queued) {
      await this.addIceCandidate(candidate);
    }
  }

  /**
   * Toggle audio mute
   */
  public toggleAudio(enabled: boolean): void {
    if (!this.localStream) return;
    this.localStream.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
  }

  /**
   * Toggle video mute / disable
   */
  public toggleVideo(enabled: boolean): void {
    if (!this.localStream) return;
    this.localStream.getVideoTracks().forEach((track) => {
      track.enabled = enabled;
    });
  }

  public getLocalStream(): MediaStream | null {
    return this.localStream;
  }

  public getRemoteStream(): MediaStream | null {
    return this.remoteStream;
  }

  /**
   * Stop all streams and close peer connection
   */
  public endCall(): void {
    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => track.stop());
      this.localStream = null;
    }
    this.cleanupPeerConnection();
    this.notifyRemoteStreamListeners(null);
  }

  private cleanupPeerConnection(): void {
    this.pendingIceCandidates = [];
    if (this.peerConnection) {
      this.peerConnection.ontrack = null;
      this.peerConnection.onicecandidate = null;
      this.peerConnection.onconnectionstatechange = null;
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.remoteStream = null;
  }
}

export const webrtcService = new WebRTCService();

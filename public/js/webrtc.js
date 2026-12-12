// webrtc.js — WebRTC peer connection for voice and video

let ICE_SERVERS = null;

async function fetchIceServers() {
  if (ICE_SERVERS) return ICE_SERVERS;
  try {
    const url = window.vybeApiUrl ? window.vybeApiUrl('/api/webrtc/ice') : '/api/webrtc/ice';
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      ICE_SERVERS = { iceServers: data.iceServers };
      return ICE_SERVERS;
    }
  } catch (err) {
    console.error('[WebRTC] Failed to fetch ICE servers:', err);
  }
  // Static fallback if API fails
  return {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' }
    ]
  };
}

class VybePeer {
  constructor(socket, roomId, mode) {
    this.socket = socket;
    this.roomId = roomId;
    this.mode = mode; // 'voice' or 'video'
    this.pc = null;
    this.localStream = null;
    this.remoteStream = null;
    this.isMicOn = true;
    this.isCamOn = true;
  }

  // Get user's camera/mic
  async getMedia() {
    const constraints = {
      audio: true,
      video: this.mode === 'video' ? { width: 640, height: 480, facingMode: 'user' } : false
    };
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia(constraints);
      if (this.mode === 'video') {
        const localVideo = document.getElementById('local-video');
        if (localVideo) localVideo.srcObject = this.localStream;
      }
      return true;
    } catch (err) {
      console.error('Media error:', err);
      return false;
    }
  }

  // Create peer connection
  async createPeer() {
    const servers = await fetchIceServers();
    this.pc = new RTCPeerConnection(servers);

    // Add local tracks
    if (this.localStream) {
      this.localStream.getTracks().forEach(track => {
        this.pc.addTrack(track, this.localStream);
      });
    }

    // Handle remote stream
    this.remoteStream = new MediaStream();
    this.pc.ontrack = (event) => {
      event.streams[0].getTracks().forEach(track => {
        this.remoteStream.addTrack(track);
      });

      if (this.mode === 'video') {
        const remoteVideo = document.getElementById('remote-video');
        if (remoteVideo) remoteVideo.srcObject = this.remoteStream;
      } else if (this.mode === 'voice') {
        const audio = new Audio();
        audio.srcObject = this.remoteStream;
        audio.play();
      }
    };

    // Send ICE candidates
    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.socket.emit('webrtc_ice', {
          roomId: this.roomId,
          candidate: event.candidate
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      console.log('WebRTC state:', this.pc.connectionState);
    };
  }

  // Initiator creates offer
  async createOffer() {
    await this.createPeer();
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.socket.emit('webrtc_offer', { roomId: this.roomId, offer });
  }

  // Receiver handles offer, creates answer
  async handleOffer(offer) {
    await this.createPeer();
    await this.pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.socket.emit('webrtc_answer', { roomId: this.roomId, answer });
  }

  // Handle answer from initiator
  async handleAnswer(answer) {
    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
  }

  // Handle ICE candidate
  async handleIce(candidate) {
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      console.error('ICE error:', e);
    }
  }

  // Toggle mic
  toggleMic() {
    if (!this.localStream) return;
    this.isMicOn = !this.isMicOn;
    this.localStream.getAudioTracks().forEach(t => t.enabled = this.isMicOn);
    return this.isMicOn;
  }

  // Toggle camera
  toggleCam() {
    if (!this.localStream) return;
    this.isCamOn = !this.isCamOn;
    this.localStream.getVideoTracks().forEach(t => t.enabled = this.isCamOn);
    return this.isCamOn;
  }

  // Cleanup
  destroy() {
    if (this.localStream) {
      this.localStream.getTracks().forEach(t => t.stop());
      this.localStream = null;
    }
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
  }
}

window.VybePeer = VybePeer;

import { apiFetchJson } from './apiBase';
import { subscribeRealtimeEvents } from './realtimeClient';

export type Unsubscribe = () => void;

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateRoomCode(): string {
  let code = '';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < 6; i++) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function generatePeerId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 24);
}

interface ServerRoomViewer {
  roomId: string;
  viewerId: string;
  status: 'waiting' | 'offered' | 'connected' | 'closed';
  offerSdp?: string;
  answerSdp?: string;
}

interface ServerIceCandidate {
  candidateId: string;
  candidate: string;
  sdpMid?: string;
  sdpMLineIndex?: number;
}

interface ServerScreenRoom {
  roomCode: string;
  broadcasterId: string;
  status: 'live' | 'ended';
}

export interface BroadcasterSession {
  roomCode: string;
  replaceAudioTrack: (track: MediaStreamTrack | null) => Promise<void>;
  stop: () => Promise<void>;
}

export interface BroadcasterCallbacks {
  onError?: (err: unknown) => void;
  onRemoteAudioStream?: (viewerId: string, stream: MediaStream) => void;
  onRemoteAudioRemoved?: (viewerId: string) => void;
}

export async function startFirestoreBroadcast(
  stream: MediaStream,
  callbacks?: BroadcasterCallbacks | ((err: unknown) => void),
): Promise<BroadcasterSession> {
  const opts: BroadcasterCallbacks =
    typeof callbacks === 'function' ? { onError: callbacks } : (callbacks ?? {});

  const roomCode = generateRoomCode();
  const broadcasterId = generatePeerId();

  await apiFetchJson('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ roomCode, broadcasterId }),
  });

  const peers = new Map<string, RTCPeerConnection>();
  const audioSenders = new Map<string, RTCRtpSender>();
  const handledAnswers = new Set<string>();
  const offeredViewers = new Set<string>();
  const appliedAnswerCandidates = new Set<string>();
  let currentAudioTrack: MediaStreamTrack | null = stream.getAudioTracks()[0] ?? null;
  let stopped = false;

  const cleanupViewer = (viewerId: string): void => {
    audioSenders.delete(viewerId);
    const pc = peers.get(viewerId);
    if (pc) {
      pc.close();
      peers.delete(viewerId);
    }
    opts.onRemoteAudioRemoved?.(viewerId);
  };

  const syncAnswerCandidates = async (viewerId: string, pc: RTCPeerConnection): Promise<void> => {
    if (stopped) return;
    try {
      const data = await apiFetchJson<{ candidates: ServerIceCandidate[] }>(
        `/api/rooms/${encodeURIComponent(roomCode)}/viewers/${encodeURIComponent(viewerId)}/candidates?role=answer`,
      );
      for (const item of data.candidates || []) {
        if (!item.candidate || appliedAnswerCandidates.has(item.candidateId)) continue;
        appliedAnswerCandidates.add(item.candidateId);
        void pc
          .addIceCandidate(
            new RTCIceCandidate({
              candidate: item.candidate,
              sdpMid: item.sdpMid ?? null,
              sdpMLineIndex: item.sdpMLineIndex ?? null,
            }),
          )
          .catch(() => {});
      }
    } catch {
      // Ignore transient candidate fetch errors
    }
  };

  const setupPeerForViewer = async (viewerId: string): Promise<void> => {
    if (stopped) return;
    const pc = new RTCPeerConnection(ICE_SERVERS);
    peers.set(viewerId, pc);

    for (const videoTrack of stream.getVideoTracks()) {
      const videoSender = pc.addTrack(videoTrack, stream);
      try {
        const params = videoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = 2_500_000;
        params.encodings[0].maxFramerate = 24;
        params.degradationPreference = 'maintain-resolution';
        void videoSender.setParameters(params).catch(() => {});
      } catch {
        // Ignore on browsers with immutable sender parameters
      }
    }

    let sender: RTCRtpSender;
    if (currentAudioTrack) {
      sender = pc.addTrack(currentAudioTrack, stream);
    } else {
      const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
      sender = transceiver.sender;
    }
    audioSenders.set(viewerId, sender);

    const remoteAudioStream = new MediaStream();
    pc.ontrack = (event) => {
      if (stopped) return;
      const receiver = event.receiver as RTCRtpReceiver & {
        playoutDelayHint?: number;
      };
      if (receiver && 'playoutDelayHint' in receiver) {
        try {
          receiver.playoutDelayHint = 0.04;
        } catch {
          // Ignore unsupported hint
        }
      }
      if (event.track.kind === 'audio') {
        if (!remoteAudioStream.getTracks().some((t) => t.id === event.track.id)) {
          remoteAudioStream.addTrack(event.track);
        }
        opts.onRemoteAudioStream?.(viewerId, remoteAudioStream);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        cleanupViewer(viewerId);
      }
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate || !event.candidate.candidate || stopped) return;
      const candJson = event.candidate.toJSON();
      void apiFetchJson(
        `/api/rooms/${encodeURIComponent(roomCode)}/viewers/${encodeURIComponent(viewerId)}/candidates`,
        {
          method: 'POST',
          body: JSON.stringify({
            role: 'offer',
            candidateId: generatePeerId(),
            candidate: candJson.candidate || '',
            ...(candJson.sdpMid !== null && candJson.sdpMid !== undefined
              ? { sdpMid: candJson.sdpMid }
              : {}),
            ...(candJson.sdpMLineIndex !== null && candJson.sdpMLineIndex !== undefined
              ? { sdpMLineIndex: candJson.sdpMLineIndex }
              : {}),
          }),
        },
      ).catch(() => {});
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await apiFetchJson(
        `/api/rooms/${encodeURIComponent(roomCode)}/viewers/${encodeURIComponent(viewerId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            offerSdp: offer.sdp || '',
            status: 'offered',
          }),
        },
      );
    } catch (err) {
      opts.onError?.(err);
    }
  };

  const syncViewers = async () => {
    if (stopped) return;
    try {
      const data = await apiFetchJson<{ viewers: ServerRoomViewer[] }>(
        `/api/rooms/${encodeURIComponent(roomCode)}/viewers`,
      );
      if (stopped) return;
      for (const viewer of data.viewers || []) {
        if (viewer.status === 'waiting' && !offeredViewers.has(viewer.viewerId)) {
          offeredViewers.add(viewer.viewerId);
          void setupPeerForViewer(viewer.viewerId);
        } else if (
          viewer.status === 'connected' &&
          viewer.answerSdp &&
          !handledAnswers.has(viewer.viewerId)
        ) {
          const pc = peers.get(viewer.viewerId);
          if (pc) {
            handledAnswers.add(viewer.viewerId);
            void pc.setRemoteDescription(
              new RTCSessionDescription({ type: 'answer', sdp: viewer.answerSdp }),
            );
            void syncAnswerCandidates(viewer.viewerId, pc);
          }
        } else if (viewer.status === 'closed') {
          cleanupViewer(viewer.viewerId);
        }
      }
    } catch (err) {
      opts.onError?.(err);
    }
  };

  const unsubWs = subscribeRealtimeEvents(
    (evt) => {
      if (stopped || evt.roomCode !== roomCode) return;
      if (evt.type === 'room:changed') {
        void syncViewers();
      } else if (evt.type === 'room:candidate' && evt.role === 'answer' && evt.viewerId) {
        const pc = peers.get(evt.viewerId);
        if (pc) {
          void syncAnswerCandidates(evt.viewerId, pc);
        }
      }
    },
    () => {
      void syncViewers();
    },
  );

  void syncViewers();

  return {
    roomCode,
    replaceAudioTrack: async (track: MediaStreamTrack | null) => {
      currentAudioTrack = track;
      await Promise.all(
        [...audioSenders.values()].map((sender) => sender.replaceTrack(track).catch(() => {})),
      );
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      unsubWs();
      for (const viewerId of [...peers.keys()]) {
        cleanupViewer(viewerId);
      }
      await apiFetchJson(`/api/rooms/${encodeURIComponent(roomCode)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'ended' }),
      }).catch(() => {});
    },
  };
}

export interface ViewerConnection {
  setLocalAudioTrack: (track: MediaStreamTrack | null) => Promise<void>;
  disconnect: () => Promise<void>;
}

export async function connectFirestoreViewer(
  roomCode: string,
  callbacks: {
    getLocalAudioTrack?: () => MediaStreamTrack | null;
    onStream: (stream: MediaStream) => void;
    onEnded: () => void;
    onNotFound: () => void;
    onError: (err: unknown) => void;
  },
): Promise<ViewerConnection> {
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/.test(normalizedCode)) {
    callbacks.onNotFound();
    return {
      setLocalAudioTrack: async () => {},
      disconnect: async () => {},
    };
  }

  let room: ServerScreenRoom | null = null;
  try {
    const res = await apiFetchJson<{ room: ServerScreenRoom }>(
      `/api/rooms/${encodeURIComponent(normalizedCode)}`,
    );
    room = res.room;
  } catch {
    callbacks.onNotFound();
    return {
      setLocalAudioTrack: async () => {},
      disconnect: async () => {},
    };
  }

  if (!room || room.status === 'ended') {
    callbacks.onNotFound();
    return {
      setLocalAudioTrack: async () => {},
      disconnect: async () => {},
    };
  }

  const viewerId = generatePeerId();
  const pc = new RTCPeerConnection(ICE_SERVERS);
  const remoteStream = new MediaStream();
  let closed = false;
  let answerSent = false;
  let localAudioSender: RTCRtpSender | null = null;
  const appliedOfferCandidates = new Set<string>();

  const initialTrack = callbacks.getLocalAudioTrack?.() ?? null;
  if (initialTrack) {
    localAudioSender = pc.addTrack(initialTrack, new MediaStream([initialTrack]));
  } else {
    const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
    localAudioSender = audioTransceiver.sender;
  }
  pc.addTransceiver('video', { direction: 'recvonly' });

  pc.ontrack = (event) => {
    const receiver = event.receiver as RTCRtpReceiver & {
      playoutDelayHint?: number;
    };
    if (receiver && 'playoutDelayHint' in receiver) {
      try {
        receiver.playoutDelayHint = 0.04;
      } catch {
        // Ignore unsupported hint
      }
    }

    if (!remoteStream.getTracks().some((t) => t.id === event.track.id)) {
      remoteStream.addTrack(event.track);
    }
    callbacks.onStream(remoteStream);
  };

  pc.onicecandidate = (event) => {
    if (!event.candidate || !event.candidate.candidate || closed) return;
    const candJson = event.candidate.toJSON();
    void apiFetchJson(
      `/api/rooms/${encodeURIComponent(normalizedCode)}/viewers/${encodeURIComponent(viewerId)}/candidates`,
      {
        method: 'POST',
        body: JSON.stringify({
          role: 'answer',
          candidateId: generatePeerId(),
          candidate: candJson.candidate || '',
          ...(candJson.sdpMid !== null && candJson.sdpMid !== undefined
            ? { sdpMid: candJson.sdpMid }
            : {}),
          ...(candJson.sdpMLineIndex !== null && candJson.sdpMLineIndex !== undefined
            ? { sdpMLineIndex: candJson.sdpMLineIndex }
            : {}),
        }),
      },
    ).catch(() => {});
  };

  await apiFetchJson(`/api/rooms/${encodeURIComponent(normalizedCode)}/viewers`, {
    method: 'POST',
    body: JSON.stringify({ viewerId }),
  });

  const syncOfferCandidates = async () => {
    if (closed) return;
    try {
      const data = await apiFetchJson<{ candidates: ServerIceCandidate[] }>(
        `/api/rooms/${encodeURIComponent(normalizedCode)}/viewers/${encodeURIComponent(viewerId)}/candidates?role=offer`,
      );
      for (const item of data.candidates || []) {
        if (!item.candidate || appliedOfferCandidates.has(item.candidateId)) continue;
        appliedOfferCandidates.add(item.candidateId);
        void pc
          .addIceCandidate(
            new RTCIceCandidate({
              candidate: item.candidate,
              sdpMid: item.sdpMid ?? null,
              sdpMLineIndex: item.sdpMLineIndex ?? null,
            }),
          )
          .catch(() => {});
      }
    } catch {
      // Ignore transient candidate fetch errors
    }
  };

  const syncRoomAndOffer = async () => {
    if (closed) return;
    try {
      const roomRes = await apiFetchJson<{ room: ServerScreenRoom }>(
        `/api/rooms/${encodeURIComponent(normalizedCode)}`,
      );
      if (roomRes.room?.status === 'ended') {
        if (!closed) {
          closed = true;
          unsubWs();
          pc.close();
          callbacks.onEnded();
        }
        return;
      }

      if (!answerSent) {
        const viewersRes = await apiFetchJson<{ viewers: ServerRoomViewer[] }>(
          `/api/rooms/${encodeURIComponent(normalizedCode)}/viewers`,
        );
        const selfViewer = (viewersRes.viewers || []).find((v) => v.viewerId === viewerId);
        if (selfViewer && selfViewer.status === 'offered' && selfViewer.offerSdp) {
          answerSent = true;
          await pc.setRemoteDescription(
            new RTCSessionDescription({ type: 'offer', sdp: selfViewer.offerSdp }),
          );
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await apiFetchJson(
            `/api/rooms/${encodeURIComponent(normalizedCode)}/viewers/${encodeURIComponent(viewerId)}`,
            {
              method: 'PATCH',
              body: JSON.stringify({
                answerSdp: answer.sdp || '',
                status: 'connected',
              }),
            },
          );
          await syncOfferCandidates();
        }
      }
    } catch (err) {
      if (!closed) {
        callbacks.onError(err);
      }
    }
  };

  const unsubWs = subscribeRealtimeEvents(
    (evt) => {
      if (closed || evt.roomCode !== normalizedCode) return;
      if (evt.type === 'room:changed') {
        void syncRoomAndOffer();
      } else if (
        evt.type === 'room:candidate' &&
        evt.role === 'offer' &&
        evt.viewerId === viewerId
      ) {
        void syncOfferCandidates();
      }
    },
    () => {
      void syncRoomAndOffer();
    },
  );

  void syncRoomAndOffer();

  return {
    setLocalAudioTrack: async (track: MediaStreamTrack | null) => {
      if (closed || !localAudioSender) return;
      await localAudioSender.replaceTrack(track).catch(() => {});
    },
    disconnect: async () => {
      if (closed) return;
      closed = true;
      unsubWs();
      pc.close();
      await apiFetchJson(
        `/api/rooms/${encodeURIComponent(normalizedCode)}/viewers/${encodeURIComponent(viewerId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: 'closed' }),
        },
      ).catch(() => {});
    },
  };
}

export type DeviceCallState =
  | 'idle'
  | 'calling_web'
  | 'ringing_device'
  | 'live'
  | 'declined'
  | 'cancelled';

export interface DeviceProfile {
  deviceId: string;
  name: string;
  scope: 'chatmeet';
  callState: DeviceCallState;
  activeRoomId: string;
  callId: string;
  updatedAtMs: number;
}

export async function registerDeviceProfile(deviceId: string, name: string): Promise<void> {
  await apiFetchJson('/api/devices/register', {
    method: 'POST',
    body: JSON.stringify({ deviceId, name }),
  });
}

export async function updateDeviceCallState(
  deviceId: string,
  patch: {
    callState: DeviceCallState;
    activeRoomId?: string;
    callId?: string;
    name?: string;
  },
): Promise<void> {
  await apiFetchJson(`/api/devices/${encodeURIComponent(deviceId)}/call-state`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteDeviceProfile(deviceId: string): Promise<void> {
  await apiFetchJson(`/api/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
  });
}

export function subscribeDeviceProfile(
  deviceId: string,
  onUpdate: (profile: DeviceProfile | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  let cancelled = false;
  let fetching = false;
  let dirty = false;

  const refresh = async () => {
    if (cancelled) return;
    if (fetching) {
      dirty = true;
      return;
    }
    fetching = true;
    try {
      const res = await apiFetchJson<{ device: DeviceProfile }>(
        `/api/devices/${encodeURIComponent(deviceId)}`,
      );
      if (!cancelled) {
        onUpdate(res.device ?? null);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('not found')) {
        if (!cancelled) onUpdate(null);
      } else if (!cancelled) {
        onError?.(err);
      }
    } finally {
      fetching = false;
      if (dirty && !cancelled) {
        dirty = false;
        void refresh();
      }
    }
  };

  void refresh();

  const unsubWs = subscribeRealtimeEvents(
    (evt) => {
      if (
        (evt.type === 'device:changed' || evt.type === 'devices:changed') &&
        (!evt.deviceId || evt.deviceId === deviceId)
      ) {
        void refresh();
      }
    },
    () => {
      void refresh();
    },
  );

  return () => {
    cancelled = true;
    unsubWs();
  };
}

export function subscribeAllDevices(
  onUpdate: (devices: DeviceProfile[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  let cancelled = false;
  let fetching = false;
  let dirty = false;

  const refresh = async () => {
    if (cancelled) return;
    if (fetching) {
      dirty = true;
      return;
    }
    fetching = true;
    try {
      const res = await apiFetchJson<{ devices: DeviceProfile[] }>('/api/devices');
      if (!cancelled) {
        onUpdate(Array.isArray(res.devices) ? res.devices : []);
      }
    } catch (err) {
      if (!cancelled) {
        onError?.(err);
      }
    } finally {
      fetching = false;
      if (dirty && !cancelled) {
        dirty = false;
        void refresh();
      }
    }
  };

  void refresh();

  const unsubWs = subscribeRealtimeEvents(
    (evt) => {
      if (evt.type === 'devices:changed' || evt.type === 'device:changed') {
        void refresh();
      }
    },
    () => {
      void refresh();
    },
  );

  return () => {
    cancelled = true;
    unsubWs();
  };
}

export function subscribeLatestBroadcast(
  onUpdate: (data: { roomId: string; status: 'live' | 'ended' } | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  let cancelled = false;

  const refresh = async () => {
    if (cancelled) return;
    try {
      const res = await apiFetchJson<{
        activeBroadcast: { roomId: string; status: 'live' | 'ended' } | null;
      }>('/api/active-broadcast');
      if (!cancelled) {
        onUpdate(res.activeBroadcast ?? null);
      }
    } catch (err) {
      if (!cancelled) {
        onError?.(err);
      }
    }
  };

  void refresh();

  const unsubWs = subscribeRealtimeEvents(
    (evt) => {
      if (evt.type === 'active_broadcast:changed') {
        void refresh();
      }
    },
    () => {
      void refresh();
    },
  );

  return () => {
    cancelled = true;
    unsubWs();
  };
}

export type CallSignalStatus = 'idle' | 'ringing' | 'accepted' | 'declined' | 'cancelled';

export interface CallSignalData {
  callId: string;
  status: CallSignalStatus;
}

export async function ringAppDevice(): Promise<string> {
  const callId = generatePeerId();
  await apiFetchJson('/api/call-signal', {
    method: 'PUT',
    body: JSON.stringify({ callId, status: 'ringing' }),
  });
  return callId;
}

export async function updateCallSignal(callId: string, status: CallSignalStatus): Promise<void> {
  await apiFetchJson('/api/call-signal', {
    method: 'PUT',
    body: JSON.stringify({ callId, status }),
  });
}

export function subscribeCallSignal(
  onUpdate: (data: CallSignalData | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  let cancelled = false;

  const refresh = async () => {
    if (cancelled) return;
    try {
      const res = await apiFetchJson<{ callSignal: CallSignalData | null }>('/api/call-signal');
      if (!cancelled) {
        onUpdate(res.callSignal ?? null);
      }
    } catch (err) {
      if (!cancelled) {
        onError?.(err);
      }
    }
  };

  void refresh();

  const unsubWs = subscribeRealtimeEvents(
    (evt) => {
      if (evt.type === 'call_signal:changed') {
        void refresh();
      }
    },
    () => {
      void refresh();
    },
  );

  return () => {
    cancelled = true;
    unsubWs();
  };
}

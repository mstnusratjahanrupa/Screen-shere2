import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
  runFirestoreWrite,
} from './firebase';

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

function timestampToMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'object' && val !== null && 'toMillis' in val) {
    try {
      return (val as Timestamp).toMillis();
    } catch {
      return 0;
    }
  }
  return 0;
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
  const roomPath = `screen_rooms/${roomCode}`;
  const roomRef = doc(db, 'screen_rooms', roomCode);

  await runFirestoreWrite(
    setDoc(roomRef, {
      roomCode,
      broadcasterId,
      status: 'live',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    OperationType.CREATE,
    roomPath,
  );

  const peers = new Map<string, RTCPeerConnection>();
  const audioSenders = new Map<string, RTCRtpSender>();
  const candidateUnsubs = new Map<string, Unsubscribe>();
  const handledAnswers = new Set<string>();
  const offeredViewers = new Set<string>();
  const appliedAnswerCandidates = new Set<string>();
  let currentAudioTrack: MediaStreamTrack | null = stream.getAudioTracks()[0] ?? null;
  let stopped = false;

  const cleanupViewer = (viewerId: string): void => {
    candidateUnsubs.get(viewerId)?.();
    candidateUnsubs.delete(viewerId);
    audioSenders.delete(viewerId);
    const pc = peers.get(viewerId);
    if (pc) {
      pc.close();
      peers.delete(viewerId);
    }
    opts.onRemoteAudioRemoved?.(viewerId);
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
      const candStr = (candJson.candidate || '').slice(0, 2048);
      if (!candStr) return;

      const candidateId = generatePeerId();
      const candRef = doc(
        db,
        'screen_rooms',
        roomCode,
        'viewers',
        viewerId,
        'offerCandidates',
        candidateId,
      );
      const payload: Record<string, unknown> = {
        roomId: roomCode,
        viewerId,
        candidate: candStr,
        createdAt: serverTimestamp(),
      };
      if (typeof candJson.sdpMid === 'string' && candJson.sdpMid.length <= 64) {
        payload.sdpMid = candJson.sdpMid;
      }
      if (
        typeof candJson.sdpMLineIndex === 'number' &&
        candJson.sdpMLineIndex >= 0 &&
        candJson.sdpMLineIndex <= 32
      ) {
        payload.sdpMLineIndex = candJson.sdpMLineIndex;
      }
      void setDoc(candRef, payload).catch(() => {});
    };

    const answerCandsQuery = query(
      collection(db, 'screen_rooms', roomCode, 'viewers', viewerId, 'answerCandidates'),
      where('viewerId', '==', viewerId),
      limit(60),
    );
    const unsubAnswerCands = onSnapshot(
      answerCandsQuery,
      (snap) => {
        if (stopped) return;
        for (const change of snap.docChanges()) {
          if (change.type !== 'added') continue;
          const key = `${viewerId}:${change.doc.id}`;
          if (appliedAnswerCandidates.has(key)) continue;
          appliedAnswerCandidates.add(key);

          const data = change.doc.data() as {
            candidate?: string;
            sdpMid?: string;
            sdpMLineIndex?: number;
          };
          if (!data?.candidate) continue;
          void pc
            .addIceCandidate(
              new RTCIceCandidate({
                candidate: data.candidate,
                sdpMid: data.sdpMid ?? null,
                sdpMLineIndex: data.sdpMLineIndex ?? null,
              }),
            )
            .catch(() => {});
        }
      },
      () => {},
    );
    candidateUnsubs.set(viewerId, unsubAnswerCands);

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const viewerPath = `screen_rooms/${roomCode}/viewers/${viewerId}`;
      await runFirestoreWrite(
        updateDoc(doc(db, 'screen_rooms', roomCode, 'viewers', viewerId), {
          offerSdp: (offer.sdp || '').slice(0, 65536),
          status: 'offered',
          updatedAt: serverTimestamp(),
        }),
        OperationType.UPDATE,
        viewerPath,
      );
    } catch (err) {
      opts.onError?.(err);
    }
  };

  const viewersQuery = query(
    collection(db, 'screen_rooms', roomCode, 'viewers'),
    where('roomId', '==', roomCode),
    limit(20),
  );

  const unsubViewers = onSnapshot(
    viewersQuery,
    (snap) => {
      if (stopped) return;
      for (const docSnap of snap.docs) {
        const viewer = docSnap.data() as {
          viewerId?: string;
          status?: string;
          answerSdp?: string;
        };
        const viewerId = viewer.viewerId || docSnap.id;

        if (viewer.status === 'waiting' && !offeredViewers.has(viewerId)) {
          offeredViewers.add(viewerId);
          void setupPeerForViewer(viewerId);
        } else if (
          viewer.status === 'connected' &&
          viewer.answerSdp &&
          !handledAnswers.has(viewerId)
        ) {
          const pc = peers.get(viewerId);
          if (pc) {
            handledAnswers.add(viewerId);
            void pc
              .setRemoteDescription(
                new RTCSessionDescription({ type: 'answer', sdp: viewer.answerSdp }),
              )
              .catch(() => {});
          }
        } else if (viewer.status === 'closed') {
          cleanupViewer(viewerId);
        }
      }
    },
    (err) => {
      if (!stopped) {
        opts.onError?.(err);
      }
    },
  );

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
      unsubViewers();
      for (const viewerId of [...peers.keys()]) {
        cleanupViewer(viewerId);
      }
      await updateDoc(roomRef, {
        status: 'ended',
        updatedAt: serverTimestamp(),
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

  const roomRef = doc(db, 'screen_rooms', normalizedCode);
  let roomSnap;
  try {
    roomSnap = await getDoc(roomRef);
  } catch (err) {
    callbacks.onError(err);
    return {
      setLocalAudioTrack: async () => {},
      disconnect: async () => {},
    };
  }

  if (!roomSnap.exists() || roomSnap.data()?.status === 'ended') {
    callbacks.onNotFound();
    return {
      setLocalAudioTrack: async () => {},
      disconnect: async () => {},
    };
  }

  const viewerId = generatePeerId();
  const viewerRef = doc(db, 'screen_rooms', normalizedCode, 'viewers', viewerId);
  const viewerPath = `screen_rooms/${normalizedCode}/viewers/${viewerId}`;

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
    const candStr = (candJson.candidate || '').slice(0, 2048);
    if (!candStr) return;

    const candidateId = generatePeerId();
    const candRef = doc(
      db,
      'screen_rooms',
      normalizedCode,
      'viewers',
      viewerId,
      'answerCandidates',
      candidateId,
    );
    const payload: Record<string, unknown> = {
      roomId: normalizedCode,
      viewerId,
      candidate: candStr,
      createdAt: serverTimestamp(),
    };
    if (typeof candJson.sdpMid === 'string' && candJson.sdpMid.length <= 64) {
      payload.sdpMid = candJson.sdpMid;
    }
    if (
      typeof candJson.sdpMLineIndex === 'number' &&
      candJson.sdpMLineIndex >= 0 &&
      candJson.sdpMLineIndex <= 32
    ) {
      payload.sdpMLineIndex = candJson.sdpMLineIndex;
    }
    void setDoc(candRef, payload).catch(() => {});
  };

  await runFirestoreWrite(
    setDoc(viewerRef, {
      roomId: normalizedCode,
      viewerId,
      status: 'waiting',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    OperationType.CREATE,
    viewerPath,
  );

  const offerCandsQuery = query(
    collection(db, 'screen_rooms', normalizedCode, 'viewers', viewerId, 'offerCandidates'),
    where('viewerId', '==', viewerId),
    limit(60),
  );

  const unsubOfferCands = onSnapshot(
    offerCandsQuery,
    (snap) => {
      if (closed) return;
      for (const change of snap.docChanges()) {
        if (change.type !== 'added') continue;
        if (appliedOfferCandidates.has(change.doc.id)) continue;
        appliedOfferCandidates.add(change.doc.id);

        const data = change.doc.data() as {
          candidate?: string;
          sdpMid?: string;
          sdpMLineIndex?: number;
        };
        if (!data?.candidate) continue;
        void pc
          .addIceCandidate(
            new RTCIceCandidate({
              candidate: data.candidate,
              sdpMid: data.sdpMid ?? null,
              sdpMLineIndex: data.sdpMLineIndex ?? null,
            }),
          )
          .catch(() => {});
      }
    },
    () => {},
  );

  const unsubRoom = onSnapshot(
    roomRef,
    (snap) => {
      if (closed) return;
      if (!snap.exists() || snap.data()?.status === 'ended') {
        closed = true;
        unsubRoom();
        unsubViewer();
        unsubOfferCands();
        pc.close();
        callbacks.onEnded();
      }
    },
    (err) => {
      if (!closed) {
        callbacks.onError(err);
      }
    },
  );

  const unsubViewer = onSnapshot(
    viewerRef,
    async (snap) => {
      if (closed || !snap.exists() || answerSent) return;
      const data = snap.data() as { status?: string; offerSdp?: string };
      if (data.status === 'offered' && data.offerSdp) {
        answerSent = true;
        try {
          await pc.setRemoteDescription(
            new RTCSessionDescription({ type: 'offer', sdp: data.offerSdp }),
          );
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await runFirestoreWrite(
            updateDoc(viewerRef, {
              answerSdp: (answer.sdp || '').slice(0, 65536),
              status: 'connected',
              updatedAt: serverTimestamp(),
            }),
            OperationType.UPDATE,
            viewerPath,
          );
        } catch (err) {
          if (!closed) {
            callbacks.onError(err);
          }
        }
      }
    },
    (err) => {
      if (!closed) {
        callbacks.onError(err);
      }
    },
  );

  return {
    setLocalAudioTrack: async (track: MediaStreamTrack | null) => {
      if (closed || !localAudioSender) return;
      await localAudioSender.replaceTrack(track).catch(() => {});
    },
    disconnect: async () => {
      if (closed) return;
      closed = true;
      unsubRoom();
      unsubViewer();
      unsubOfferCands();
      pc.close();
      await updateDoc(viewerRef, {
        status: 'closed',
        updatedAt: serverTimestamp(),
      }).catch(() => {});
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
  isOnline: boolean;
  lastSeenAtMs: number;
  updatedAtMs: number;
}

function mapDeviceDoc(id: string, raw: Record<string, unknown>): DeviceProfile {
  const rawState = String(raw.callState || 'idle');
  const validStates: DeviceCallState[] = [
    'idle',
    'calling_web',
    'ringing_device',
    'live',
    'declined',
    'cancelled',
  ];
  const callState = validStates.includes(rawState as DeviceCallState)
    ? (rawState as DeviceCallState)
    : 'idle';

  return {
    deviceId: String(raw.deviceId || id),
    name: String(raw.name || 'Israt Jahan'),
    scope: 'chatmeet',
    callState,
    activeRoomId: String(raw.activeRoomId || ''),
    callId: String(raw.callId || ''),
    isOnline: Boolean(raw.isOnline),
    lastSeenAtMs: timestampToMs(raw.lastSeenAt),
    updatedAtMs: timestampToMs(raw.updatedAt),
  };
}

export async function registerDeviceProfile(deviceId: string, name: string): Promise<void> {
  const cleanId = deviceId.trim();
  const cleanName = (name.trim() || 'Israt Jahan').slice(0, 80);
  const path = `devices/${cleanId}`;
  const ref = doc(db, 'devices', cleanId);

  let existingSnap;
  try {
    existingSnap = await getDoc(ref);
  } catch (err) {
    return handleFirestoreError(err, OperationType.GET, path);
  }

  if (existingSnap.exists()) {
    const existing = existingSnap.data() as Record<string, unknown>;
    const lastSeenMs = timestampToMs(existing.lastSeenAt);
    if (
      existing.scope === 'chatmeet' &&
      existing.name === cleanName &&
      existing.isOnline === true &&
      Date.now() - lastSeenMs < 30_000
    ) {
      // Skip redundant write to save Firestore daily write quota
      return;
    }
    await runFirestoreWrite(
      updateDoc(ref, {
        name: cleanName,
        isOnline: true,
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
      OperationType.UPDATE,
      path,
    );
    return;
  }

  await runFirestoreWrite(
    setDoc(ref, {
      deviceId: cleanId,
      name: cleanName,
      scope: 'chatmeet',
      callState: 'idle',
      activeRoomId: '',
      callId: '',
      isOnline: true,
      lastSeenAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    OperationType.CREATE,
    path,
  );
}

export async function updateDevicePresence(deviceId: string, isOnline: boolean): Promise<void> {
  const cleanId = deviceId.trim();
  if (!cleanId) return;
  const path = `devices/${cleanId}`;
  const ref = doc(db, 'devices', cleanId);

  await runFirestoreWrite(
    updateDoc(ref, {
      isOnline,
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    OperationType.UPDATE,
    path,
  );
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
  const cleanId = deviceId.trim();
  const path = `devices/${cleanId}`;
  const ref = doc(db, 'devices', cleanId);

  const payload: Record<string, unknown> = {
    callState: patch.callState,
    updatedAt: serverTimestamp(),
  };
  if (patch.activeRoomId !== undefined) {
    payload.activeRoomId = patch.activeRoomId;
  }
  if (patch.callId !== undefined) {
    payload.callId = patch.callId;
  }
  if (patch.name !== undefined) {
    payload.name = (patch.name.trim() || 'Israt Jahan').slice(0, 80);
  }

  await runFirestoreWrite(updateDoc(ref, payload), OperationType.UPDATE, path);
}

export async function deleteDeviceProfile(deviceId: string): Promise<void> {
  const cleanId = deviceId.trim();
  const deviceRef = doc(db, 'devices', cleanId);
  const messagesSnap = await getDocs(
    query(collection(db, 'devices', cleanId, 'messages'), where('deviceId', '==', cleanId), limit(200)),
  );

  const refsToDelete = [];
  for (const msgDoc of messagesSnap.docs) {
    const chunksSnap = await getDocs(
      query(
        collection(db, 'devices', cleanId, 'messages', msgDoc.id, 'chunks'),
        where('messageId', '==', msgDoc.id),
        limit(100),
      ),
    );
    for (const chunkDoc of chunksSnap.docs) {
      refsToDelete.push(chunkDoc.ref);
    }
    refsToDelete.push(msgDoc.ref);
  }
  refsToDelete.push(deviceRef);

  const BATCH_SIZE = 350;
  for (let i = 0; i < refsToDelete.length; i += BATCH_SIZE) {
    const batch = writeBatch(db);
    for (const ref of refsToDelete.slice(i, i + BATCH_SIZE)) {
      batch.delete(ref);
    }
    await runFirestoreWrite(batch.commit(), OperationType.DELETE, `devices/${cleanId}`);
  }
}

export function subscribeDeviceProfile(
  deviceId: string,
  onUpdate: (profile: DeviceProfile | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const cleanId = deviceId.trim();
  const ref = doc(db, 'devices', cleanId);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      onUpdate(mapDeviceDoc(snap.id, snap.data() as Record<string, unknown>));
    },
    (err) => {
      onError?.(err);
    },
  );
}

export function subscribeAllDevices(
  onUpdate: (devices: DeviceProfile[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const devicesQuery = query(
    collection(db, 'devices'),
    where('scope', '==', 'chatmeet'),
    limit(50),
  );
  return onSnapshot(
    devicesQuery,
    (snap) => {
      const list = snap.docs
        .map((d) => mapDeviceDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onUpdate(list);
    },
    (err) => {
      onError?.(err);
    },
  );
}

export function subscribeLatestBroadcast(
  onUpdate: (data: { roomId: string; status: 'live' | 'ended' } | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'active_broadcast', 'latest'),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const data = snap.data() as { roomId?: string; status?: 'live' | 'ended' };
      if (!data.roomId || !data.status) {
        onUpdate(null);
        return;
      }
      onUpdate({ roomId: data.roomId, status: data.status });
    },
    (err) => {
      onError?.(err);
    },
  );
}

export type CallSignalStatus = 'idle' | 'ringing' | 'accepted' | 'declined' | 'cancelled';

export interface CallSignalData {
  callId: string;
  status: CallSignalStatus;
}

export async function ringAppDevice(): Promise<string> {
  const callId = generatePeerId();
  await runFirestoreWrite(
    setDoc(doc(db, 'call_signals', 'latest'), {
      callId,
      status: 'ringing',
      updatedAt: serverTimestamp(),
    }),
    OperationType.WRITE,
    'call_signals/latest',
  );
  return callId;
}

export async function updateCallSignal(callId: string, status: CallSignalStatus): Promise<void> {
  await runFirestoreWrite(
    setDoc(doc(db, 'call_signals', 'latest'), {
      callId,
      status,
      updatedAt: serverTimestamp(),
    }),
    OperationType.WRITE,
    'call_signals/latest',
  );
}

export function subscribeCallSignal(
  onUpdate: (data: CallSignalData | null) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'call_signals', 'latest'),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const data = snap.data() as { callId?: string; status?: CallSignalStatus };
      if (!data.callId || !data.status) {
        onUpdate(null);
        return;
      }
      onUpdate({ callId: data.callId, status: data.status });
    },
    (err) => {
      onError?.(err);
    },
  );
}

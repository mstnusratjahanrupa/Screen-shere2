import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = path.resolve(__dirname, '..', '.data');
export const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
const STORE_FILE = path.resolve(DATA_DIR, 'chatmeet-store.json');
const STORE_TMP_FILE = path.resolve(DATA_DIR, 'chatmeet-store.json.tmp');

export const MAX_MEDIA_BYTES = 250 * 1024 * 1024;
export const MAX_TELEGRAM_BOT_FILE_BYTES = 250 * 1024 * 1024;
export const MAX_TELEGRAM_SINGLE_PART_BYTES = 16 * 1024 * 1024;
export const TELEGRAM_UPLOAD_CHUNK_BYTES = 12 * 1024 * 1024;
export const MAX_TEXT_LENGTH = 4000;
export const MAX_FILENAME_LENGTH = 255;
export const MAX_MIMETYPE_LENGTH = 128;

export type DeviceCallState =
  | 'idle'
  | 'calling_web'
  | 'ringing_device'
  | 'live'
  | 'declined'
  | 'cancelled';

export interface StoredDeviceProfile {
  deviceId: string;
  name: string;
  scope: 'chatmeet';
  callState: DeviceCallState;
  activeRoomId: string;
  callId: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export type DeviceMessageSender = 'web' | 'device';
export type DeviceMessageKind = 'text' | 'image' | 'video' | 'audio' | 'file';
export type MediaContainerFormat = 'standard' | 'mpegts';

export interface StoredDeviceMessage {
  messageId: string;
  deviceId: string;
  sender: DeviceMessageSender;
  kind: DeviceMessageKind;
  status: 'uploading' | 'sent';
  text: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  mediaId?: string;
  streamUrl?: string;
  container?: MediaContainerFormat;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StoredMediaMeta {
  mediaId: string;
  deviceId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  container: MediaContainerFormat;
  kind: Exclude<DeviceMessageKind, 'text'>;
  createdAtMs: number;
}

export interface TelegramMediaMeta {
  fileId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  container: MediaContainerFormat;
  kind: Exclude<DeviceMessageKind, 'text'>;
  parts?: Array<{ fileId: string; size: number }>;
  createdAtMs: number;
}

export interface StoredIceCandidate {
  candidateId: string;
  roomId: string;
  viewerId: string;
  candidate: string;
  sdpMid?: string;
  sdpMLineIndex?: number;
  createdAtMs: number;
}

export interface StoredRoomViewer {
  roomId: string;
  viewerId: string;
  status: 'waiting' | 'offered' | 'connected' | 'closed';
  offerSdp?: string;
  answerSdp?: string;
  offerCandidates: StoredIceCandidate[];
  answerCandidates: StoredIceCandidate[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StoredScreenRoom {
  roomCode: string;
  broadcasterId: string;
  status: 'live' | 'ended';
  viewers: Record<string, StoredRoomViewer>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StoredActiveBroadcast {
  roomId: string;
  broadcasterId: string;
  status: 'live' | 'ended';
  updatedAtMs: number;
}

export interface StoredCallSignal {
  callId: string;
  status: 'idle' | 'ringing' | 'accepted' | 'declined' | 'cancelled';
  updatedAtMs: number;
}

interface StoreSnapshot {
  devices: Record<string, StoredDeviceProfile>;
  messagesByDevice: Record<string, StoredDeviceMessage[]>;
  mediaIndex: Record<string, StoredMediaMeta>;
  telegramChatId?: string;
  telegramIndex: Record<string, TelegramMediaMeta>;
  rooms: Record<string, StoredScreenRoom>;
  activeBroadcast: StoredActiveBroadcast | null;
  callSignal: StoredCallSignal | null;
}

const PEER_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const TELEGRAM_FILE_ID_RE = /^[a-zA-Z0-9_-]{8,256}$/;
const ROOM_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;
const CALL_STATES = new Set<DeviceCallState>([
  'idle',
  'calling_web',
  'ringing_device',
  'live',
  'declined',
  'cancelled',
]);

const utf8Encoder = new TextEncoder();

export function isValidPeerId(id: string): boolean {
  return typeof id === 'string' && PEER_ID_RE.test(id);
}

export function isValidTelegramFileId(id: string): boolean {
  return typeof id === 'string' && TELEGRAM_FILE_ID_RE.test(id);
}

export function isValidRoomCode(code: string): boolean {
  return typeof code === 'string' && ROOM_CODE_RE.test(code);
}

export function generateId(): string {
  return crypto.randomBytes(12).toString('hex');
}

export function truncateUtf8(input: string, maxBytes: number): string {
  if (!input) return '';
  if (utf8Encoder.encode(input).length <= maxBytes) {
    return input;
  }
  let out = '';
  let used = 0;
  for (const ch of input) {
    const len = utf8Encoder.encode(ch).length;
    if (used + len > maxBytes) break;
    out += ch;
    used += len;
  }
  return out;
}

export function resolveSafeMediaPath(mediaId: string): string {
  if (!isValidPeerId(mediaId)) {
    throw new Error('Invalid media identifier.');
  }
  const resolved = path.resolve(MEDIA_DIR, `${mediaId}.bin`);
  if (!resolved.startsWith(MEDIA_DIR + path.sep)) {
    throw new Error('Invalid media file path.');
  }
  return resolved;
}

export function resolveSafeTempPath(tempName: string): string {
  if (!/^[a-zA-Z0-9_-]{8,80}\.tmp$/.test(tempName)) {
    throw new Error('Invalid temporary file name.');
  }
  const resolved = path.resolve(MEDIA_DIR, tempName);
  if (!resolved.startsWith(MEDIA_DIR + path.sep)) {
    throw new Error('Invalid temporary file path.');
  }
  return resolved;
}

export function resolveSafeTelegramCachePath(fileId: string): string {
  if (!isValidTelegramFileId(fileId)) {
    throw new Error('Invalid Telegram file identifier.');
  }
  const resolved = path.resolve(MEDIA_DIR, `tg_${fileId}.bin`);
  if (!resolved.startsWith(MEDIA_DIR + path.sep)) {
    throw new Error('Invalid Telegram cache file path.');
  }
  return resolved;
}

export function detectMpegTsBuffer(bytes: Uint8Array): boolean {
  if (bytes.length < 377) return false;
  if (
    bytes.length >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return false;
  }
  if (bytes[0] === 0x47 && bytes[188] === 0x47 && bytes[376] === 0x47) {
    return true;
  }
  if (
    bytes.length >= 389 &&
    bytes[4] === 0x47 &&
    bytes[196] === 0x47 &&
    bytes[388] === 0x47
  ) {
    return true;
  }
  return false;
}

export function normalizeMediaMimeType(
  fileName: string,
  mimeType: string,
  container: MediaContainerFormat = 'standard',
): string {
  if (container === 'mpegts') {
    return 'video/mp2t';
  }
  const trimmed = (mimeType || '').trim().toLowerCase().split(';')[0] || '';
  if (trimmed && trimmed !== 'application/octet-stream') {
    return truncateUtf8(trimmed, MAX_MIMETYPE_LENGTH);
  }
  const lower = (fileName || '').toLowerCase();
  if (/\.(mp4|m4v|mov)$/i.test(lower)) return 'video/mp4';
  if (/\.webm$/i.test(lower)) return 'video/webm';
  if (/\.3gp$/i.test(lower)) return 'video/3gpp';
  if (/\.mkv$/i.test(lower)) return 'video/x-matroska';
  if (/\.(mts|m2ts)$/i.test(lower)) return 'video/mp2t';
  if (/\.mp3$/i.test(lower)) return 'audio/mpeg';
  if (/\.wav$/i.test(lower)) return 'audio/wav';
  if (/\.m4a$/i.test(lower)) return 'audio/mp4';
  if (/\.(ogg|opus)$/i.test(lower)) return 'audio/ogg';
  if (/\.aac$/i.test(lower)) return 'audio/aac';
  if (/\.png$/i.test(lower)) return 'image/png';
  if (/\.jpe?g$/i.test(lower)) return 'image/jpeg';
  if (/\.webp$/i.test(lower)) return 'image/webp';
  if (/\.gif$/i.test(lower)) return 'image/gif';
  if (/\.pdf$/i.test(lower)) return 'application/pdf';
  return 'application/octet-stream';
}

export function classifyFileKind(
  fileName: string,
  mimeType: string,
): Exclude<DeviceMessageKind, 'text'> {
  const mime = mimeType.toLowerCase();
  const lower = fileName.toLowerCase();
  if (
    mime.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif|svg)$/i.test(lower)
  ) {
    return 'image';
  }
  if (
    mime.startsWith('video/') ||
    /\.(mp4|webm|mov|m4v|3gp|mkv|avi|mts|m2ts)$/i.test(lower)
  ) {
    return 'video';
  }
  if (
    mime.startsWith('audio/') ||
    /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(lower)
  ) {
    return 'audio';
  }
  return 'file';
}

function createEmptyStore(): StoreSnapshot {
  return {
    devices: {},
    messagesByDevice: {},
    mediaIndex: {},
    telegramChatId: undefined,
    telegramIndex: {},
    rooms: {},
    activeBroadcast: null,
    callSignal: null,
  };
}

function ensureDirectoriesSync(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

function loadStoreSync(): StoreSnapshot {
  ensureDirectoriesSync();
  try {
    if (!fs.existsSync(STORE_FILE)) {
      return createEmptyStore();
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    if (!raw.trim()) {
      return createEmptyStore();
    }
    const parsed = JSON.parse(raw) as Partial<StoreSnapshot>;
    return {
      devices: parsed.devices && typeof parsed.devices === 'object' ? parsed.devices : {},
      messagesByDevice:
        parsed.messagesByDevice && typeof parsed.messagesByDevice === 'object'
          ? parsed.messagesByDevice
          : {},
      mediaIndex:
        parsed.mediaIndex && typeof parsed.mediaIndex === 'object' ? parsed.mediaIndex : {},
      telegramChatId:
        typeof parsed.telegramChatId === 'string' ? parsed.telegramChatId : undefined,
      telegramIndex:
        parsed.telegramIndex && typeof parsed.telegramIndex === 'object' ? parsed.telegramIndex : {},
      rooms: parsed.rooms && typeof parsed.rooms === 'object' ? parsed.rooms : {},
      activeBroadcast: parsed.activeBroadcast ?? null,
      callSignal: parsed.callSignal ?? null,
    };
  } catch (err) {
    console.warn('Could not load persisted store, starting fresh:', err);
    return createEmptyStore();
  }
}

const store: StoreSnapshot = loadStoreSync();
let persistChain: Promise<void> = Promise.resolve();
let persistScheduled = false;

function schedulePersist(): void {
  if (persistScheduled) return;
  persistScheduled = true;
  setTimeout(() => {
    persistScheduled = false;
    persistChain = persistChain
      .then(async () => {
        ensureDirectoriesSync();
        const serialized = JSON.stringify(store);
        await fsp.writeFile(STORE_TMP_FILE, serialized, 'utf8');
        await fsp.rename(STORE_TMP_FILE, STORE_FILE);
      })
      .catch((err) => {
        console.error('Failed to persist store:', err);
      });
  }, 50);
}

function removeMediaFileQuietly(mediaId: string | undefined): void {
  if (!mediaId || !isValidPeerId(mediaId)) return;
  delete store.mediaIndex[mediaId];
  try {
    const filePath = resolveSafeMediaPath(mediaId);
    void fsp.unlink(filePath).catch(() => {});
  } catch {
    // Ignore invalid path
  }
}

export function listDevices(): StoredDeviceProfile[] {
  const list = Object.values(store.devices);
  list.sort((a, b) => {
    const rank = (s: DeviceCallState) =>
      s === 'calling_web' ? 0 : s === 'live' ? 1 : s === 'ringing_device' ? 2 : 3;
    const rDiff = rank(a.callState) - rank(b.callState);
    if (rDiff !== 0) return rDiff;
    return b.updatedAtMs - a.updatedAtMs;
  });
  return list;
}

export function getDevice(deviceId: string): StoredDeviceProfile | null {
  if (!isValidPeerId(deviceId)) return null;
  return store.devices[deviceId] ?? null;
}

export function registerDevice(deviceId: string, rawName: string): StoredDeviceProfile {
  if (!isValidPeerId(deviceId)) {
    throw new Error('Invalid device ID.');
  }
  const safeName = truncateUtf8((rawName || 'Israt Jahan').trim() || 'Israt Jahan', 80);
  const now = Date.now();
  const existing = store.devices[deviceId];
  if (existing) {
    if (existing.name !== safeName) {
      existing.name = safeName;
      existing.updatedAtMs = now;
      schedulePersist();
    }
    return existing;
  }

  const created: StoredDeviceProfile = {
    deviceId,
    name: safeName,
    scope: 'chatmeet',
    callState: 'idle',
    activeRoomId: '',
    callId: '',
    createdAtMs: now,
    updatedAtMs: now,
  };
  store.devices[deviceId] = created;
  schedulePersist();
  return created;
}

export function updateDeviceCallState(
  deviceId: string,
  patch: {
    callState: DeviceCallState;
    activeRoomId?: string;
    callId?: string;
    name?: string;
  },
): StoredDeviceProfile {
  if (!isValidPeerId(deviceId)) {
    throw new Error('Invalid device ID.');
  }
  const existing = store.devices[deviceId];
  if (!existing) {
    throw new Error('Device profile not found.');
  }
  if (!CALL_STATES.has(patch.callState)) {
    throw new Error('Invalid call state.');
  }

  const nextRoom =
    patch.activeRoomId !== undefined
      ? patch.activeRoomId === '' || isValidRoomCode(patch.activeRoomId)
        ? patch.activeRoomId
        : ''
      : existing.activeRoomId;
  const nextCallId =
    patch.callId !== undefined
      ? patch.callId === '' || isValidPeerId(patch.callId)
        ? patch.callId
        : ''
      : existing.callId;
  const nextName =
    patch.name !== undefined
      ? truncateUtf8(patch.name.trim() || existing.name, 80)
      : existing.name;

  existing.callState = patch.callState;
  existing.activeRoomId = nextRoom;
  existing.callId = nextCallId;
  existing.name = nextName;
  existing.updatedAtMs = Date.now();
  schedulePersist();
  return existing;
}

export function deleteDevice(deviceId: string): boolean {
  if (!isValidPeerId(deviceId)) {
    throw new Error('Invalid device ID.');
  }
  const existing = store.devices[deviceId];
  const msgs = store.messagesByDevice[deviceId] || [];
  for (const m of msgs) {
    removeMediaFileQuietly(m.mediaId);
  }
  delete store.messagesByDevice[deviceId];
  delete store.devices[deviceId];
  schedulePersist();
  return Boolean(existing);
}

export function listDeviceMessages(deviceId: string, limitCount = 50): StoredDeviceMessage[] {
  if (!isValidPeerId(deviceId)) return [];
  const msgs = store.messagesByDevice[deviceId] || [];
  const clamped = Math.max(1, Math.min(200, Math.floor(limitCount)));
  if (msgs.length <= clamped) {
    return msgs;
  }
  return msgs.slice(msgs.length - clamped);
}

function ensureDeviceForSend(
  deviceId: string,
  sender: DeviceMessageSender,
  fallbackName?: string,
): void {
  if (store.devices[deviceId]) return;
  if (sender === 'device') {
    registerDevice(deviceId, fallbackName || 'Israt Jahan');
    return;
  }
  throw new Error(
    'This device profile no longer exists (it may have been deleted). Open the app on the phone to reconnect.',
  );
}

export function addTextMessage(params: {
  deviceId: string;
  sender: DeviceMessageSender;
  text: string;
  senderDeviceName?: string;
}): StoredDeviceMessage {
  const { deviceId, sender, text, senderDeviceName } = params;
  if (!isValidPeerId(deviceId)) throw new Error('Invalid device ID.');
  if (sender !== 'web' && sender !== 'device') throw new Error('Invalid sender.');
  const trimmed = truncateUtf8((text || '').trim(), MAX_TEXT_LENGTH);
  if (!trimmed) throw new Error('Message text cannot be empty.');

  ensureDeviceForSend(deviceId, sender, senderDeviceName);

  const now = Date.now();
  const message: StoredDeviceMessage = {
    messageId: generateId(),
    deviceId,
    sender,
    kind: 'text',
    status: 'sent',
    text: trimmed,
    fileName: '',
    mimeType: '',
    fileSize: 0,
    chunkCount: 0,
    createdAtMs: now,
    updatedAtMs: now,
  };

  if (!store.messagesByDevice[deviceId]) {
    store.messagesByDevice[deviceId] = [];
  }
  store.messagesByDevice[deviceId].push(message);
  schedulePersist();
  return message;
}

export function registerMediaAsset(meta: StoredMediaMeta): StoredMediaMeta {
  store.mediaIndex[meta.mediaId] = meta;
  schedulePersist();
  return meta;
}

export function getMediaAsset(mediaId: string): StoredMediaMeta | null {
  if (!isValidPeerId(mediaId)) return null;
  return store.mediaIndex[mediaId] ?? null;
}

export function getTelegramChatId(): string | null {
  return store.telegramChatId?.trim() || null;
}

export function setTelegramChatId(chatId: string): void {
  const trimmed = chatId.trim();
  if (!trimmed) return;
  if (store.telegramChatId !== trimmed) {
    store.telegramChatId = trimmed;
    schedulePersist();
  }
}

export function registerTelegramAsset(meta: TelegramMediaMeta): TelegramMediaMeta {
  store.telegramIndex[meta.fileId] = meta;
  schedulePersist();
  return meta;
}

export function getTelegramAsset(fileId: string): TelegramMediaMeta | null {
  if (!isValidTelegramFileId(fileId)) return null;
  return store.telegramIndex[fileId] ?? null;
}

export function addMediaMessage(params: {
  deviceId: string;
  sender: DeviceMessageSender;
  mediaId: string;
  text?: string;
  senderDeviceName?: string;
}): StoredDeviceMessage {
  const { deviceId, sender, mediaId, text, senderDeviceName } = params;
  if (!isValidPeerId(deviceId)) throw new Error('Invalid device ID.');
  if (sender !== 'web' && sender !== 'device') throw new Error('Invalid sender.');
  if (!isValidPeerId(mediaId)) throw new Error('Invalid media ID.');

  const media = store.mediaIndex[mediaId];
  if (!media) {
    throw new Error('Uploaded media file was not found.');
  }

  ensureDeviceForSend(deviceId, sender, senderDeviceName);

  const now = Date.now();
  const caption = text ? truncateUtf8(text.trim(), MAX_TEXT_LENGTH) : '';
  const message: StoredDeviceMessage = {
    messageId: generateId(),
    deviceId,
    sender,
    kind: media.kind,
    status: 'sent',
    text: caption,
    fileName: media.fileName,
    mimeType: media.mimeType,
    fileSize: media.fileSize,
    chunkCount: 0,
    mediaId: media.mediaId,
    streamUrl: `/api/media/${media.mediaId}`,
    container: media.container,
    createdAtMs: now,
    updatedAtMs: now,
  };

  if (!store.messagesByDevice[deviceId]) {
    store.messagesByDevice[deviceId] = [];
  }
  store.messagesByDevice[deviceId].push(message);
  schedulePersist();
  return message;
}

export function deleteDeviceMessage(deviceId: string, messageId: string): boolean {
  if (!isValidPeerId(deviceId) || !isValidPeerId(messageId)) {
    throw new Error('Invalid identifier.');
  }
  const list = store.messagesByDevice[deviceId];
  if (!list) return false;
  const idx = list.findIndex((m) => m.messageId === messageId);
  if (idx === -1) return false;
  const [removed] = list.splice(idx, 1);
  removeMediaFileQuietly(removed?.mediaId);
  schedulePersist();
  return true;
}

export function clearDeviceMessages(deviceId: string): number {
  if (!isValidPeerId(deviceId)) {
    throw new Error('Invalid device ID.');
  }
  const list = store.messagesByDevice[deviceId] || [];
  const count = list.length;
  for (const m of list) {
    removeMediaFileQuietly(m.mediaId);
  }
  store.messagesByDevice[deviceId] = [];
  schedulePersist();
  return count;
}

// WebRTC Screen Rooms & Signaling
export function createRoom(roomCode: string, broadcasterId: string): StoredScreenRoom {
  if (!isValidRoomCode(roomCode)) throw new Error('Invalid room code.');
  if (!isValidPeerId(broadcasterId)) throw new Error('Invalid broadcaster ID.');

  const now = Date.now();
  const room: StoredScreenRoom = {
    roomCode,
    broadcasterId,
    status: 'live',
    viewers: {},
    createdAtMs: now,
    updatedAtMs: now,
  };
  store.rooms[roomCode] = room;
  store.activeBroadcast = {
    roomId: roomCode,
    broadcasterId,
    status: 'live',
    updatedAtMs: now,
  };
  schedulePersist();
  return room;
}

export function getRoom(roomCode: string): StoredScreenRoom | null {
  if (!isValidRoomCode(roomCode)) return null;
  return store.rooms[roomCode] ?? null;
}

export function updateRoomStatus(roomCode: string, status: 'live' | 'ended'): StoredScreenRoom | null {
  const room = getRoom(roomCode);
  if (!room) return null;
  const now = Date.now();
  room.status = status;
  room.updatedAtMs = now;
  if (store.activeBroadcast && store.activeBroadcast.roomId === roomCode) {
    store.activeBroadcast = {
      ...store.activeBroadcast,
      status,
      updatedAtMs: now,
    };
  }
  schedulePersist();
  return room;
}

export function listRoomViewers(roomCode: string): StoredRoomViewer[] {
  const room = getRoom(roomCode);
  if (!room) return [];
  return Object.values(room.viewers);
}

export function createRoomViewer(roomCode: string, viewerId: string): StoredRoomViewer {
  const room = getRoom(roomCode);
  if (!room) throw new Error('Broadcast room not found.');
  if (!isValidPeerId(viewerId)) throw new Error('Invalid viewer ID.');

  const now = Date.now();
  const existing = room.viewers[viewerId];
  if (existing) return existing;

  const viewer: StoredRoomViewer = {
    roomId: roomCode,
    viewerId,
    status: 'waiting',
    offerCandidates: [],
    answerCandidates: [],
    createdAtMs: now,
    updatedAtMs: now,
  };
  room.viewers[viewerId] = viewer;
  schedulePersist();
  return viewer;
}

export function updateRoomViewer(
  roomCode: string,
  viewerId: string,
  patch: {
    status: 'waiting' | 'offered' | 'connected' | 'closed';
    offerSdp?: string;
    answerSdp?: string;
  },
): StoredRoomViewer {
  const room = getRoom(roomCode);
  if (!room) throw new Error('Broadcast room not found.');
  const viewer = room.viewers[viewerId];
  if (!viewer) throw new Error('Viewer session not found.');

  viewer.status = patch.status;
  if (typeof patch.offerSdp === 'string' && patch.offerSdp.length <= 65536) {
    viewer.offerSdp = patch.offerSdp;
  }
  if (typeof patch.answerSdp === 'string' && patch.answerSdp.length <= 65536) {
    viewer.answerSdp = patch.answerSdp;
  }
  viewer.updatedAtMs = Date.now();
  schedulePersist();
  return viewer;
}

export function addIceCandidate(params: {
  roomCode: string;
  viewerId: string;
  role: 'offer' | 'answer';
  candidateId: string;
  candidate: string;
  sdpMid?: string;
  sdpMLineIndex?: number;
}): StoredIceCandidate {
  const room = getRoom(params.roomCode);
  if (!room) throw new Error('Broadcast room not found.');
  const viewer = room.viewers[params.viewerId];
  if (!viewer) throw new Error('Viewer session not found.');
  if (!isValidPeerId(params.candidateId)) throw new Error('Invalid candidate ID.');
  if (!params.candidate || params.candidate.length > 2048) {
    throw new Error('Invalid ICE candidate.');
  }

  const item: StoredIceCandidate = {
    candidateId: params.candidateId,
    roomId: params.roomCode,
    viewerId: params.viewerId,
    candidate: params.candidate,
    ...(typeof params.sdpMid === 'string' ? { sdpMid: params.sdpMid.slice(0, 64) } : {}),
    ...(typeof params.sdpMLineIndex === 'number'
      ? { sdpMLineIndex: params.sdpMLineIndex }
      : {}),
    createdAtMs: Date.now(),
  };

  const targetList =
    params.role === 'offer' ? viewer.offerCandidates : viewer.answerCandidates;
  if (!targetList.some((c) => c.candidateId === item.candidateId)) {
    targetList.push(item);
    if (targetList.length > 150) {
      targetList.splice(0, targetList.length - 150);
    }
    schedulePersist();
  }
  return item;
}

export function getActiveBroadcast(): StoredActiveBroadcast | null {
  return store.activeBroadcast;
}

export function setCallSignal(
  callId: string,
  status: 'idle' | 'ringing' | 'accepted' | 'declined' | 'cancelled',
): StoredCallSignal {
  if (!isValidPeerId(callId)) throw new Error('Invalid call ID.');
  store.callSignal = {
    callId,
    status,
    updatedAtMs: Date.now(),
  };
  schedulePersist();
  return store.callSignal;
}

export function getCallSignal(): StoredCallSignal | null {
  return store.callSignal;
}

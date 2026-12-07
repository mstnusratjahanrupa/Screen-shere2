import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import {
  MAX_TELEGRAM_UPLOAD_BYTES,
  resolveApiUrl,
  uploadTelegramStream,
} from './apiBase';
import { isNativeAndroidCapacitor } from './capacitorScreenBridge';
import { db, OperationType, runFirestoreWrite } from './firebase';

export type Unsubscribe = () => void;

export type DeviceMessageSender = 'web' | 'device';
export type DeviceMessageKind = 'text' | 'image' | 'video' | 'audio' | 'file';
export type DeviceMessageStatus = 'uploading' | 'sent';
export type MediaContainerFormat = 'standard' | 'mpegts';

export interface DeviceMessage {
  messageId: string;
  deviceId: string;
  sender: DeviceMessageSender;
  kind: DeviceMessageKind;
  status: DeviceMessageStatus;
  text: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  chunkCount: number;
  mediaId?: string;
  streamUrl?: string;
  telegramFileId?: string;
  container?: MediaContainerFormat;
  createdAtMs: number;
  updatedAtMs: number;
}

export const MAX_MESSAGE_TEXT_LENGTH = 4000;
export const MAX_FILENAME_LENGTH = 255;
export const MAX_MIMETYPE_LENGTH = 128;
export const MAX_MEDIA_FILE_BYTES = MAX_TELEGRAM_UPLOAD_BYTES;
const MAX_CHUNK_FALLBACK_BYTES = 15 * 1024 * 1024;
const CHUNK_RAW_BYTES = 270_000; // Divisible by 3 -> clean 360,000-char Base64 chunks (<= 400,000 rule limit)
const MAX_CHUNKS = 80;

export interface LoadedMediaAsset {
  url: string;
  container: MediaContainerFormat;
  mimeType: string;
}

const mediaAssetCache = new Map<string, LoadedMediaAsset>();
const utf8Encoder = new TextEncoder();

function truncateUtf8(input: string, maxBytes: number): string {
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

function generateId(): string {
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

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const sliceSize = 8192;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    const slice = bytes.subarray(i, Math.min(i + sliceSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isMpegTsBytes(bytes: Uint8Array): boolean {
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
  const trimmed = (mimeType || '').trim().toLowerCase();
  if (trimmed && trimmed !== 'application/octet-stream') {
    return trimmed;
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

async function maybeOptimizeLargeImage(
  file: File,
): Promise<{ blob: Blob; fileName: string; mimeType: string }> {
  const mime = file.type || 'application/octet-stream';
  const isCompressibleImage =
    mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';

  if (!isCompressibleImage || file.size <= 200_000) {
    return { blob: file, fileName: file.name || 'file', mimeType: mime };
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = objectUrl;
      });

      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const targetW = Math.max(1, Math.round(img.width * scale));
      const targetH = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return { blob: file, fileName: file.name || 'image', mimeType: mime };
      }
      ctx.drawImage(img, 0, 0, targetW, targetH);

      const compressed = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.78),
      );
      if (compressed && compressed.size > 0 && compressed.size < file.size) {
        const baseName = (file.name || 'photo').replace(/\.[^.]+$/, '');
        return {
          blob: compressed,
          fileName: `${baseName}.jpg`,
          mimeType: 'image/jpeg',
        };
      }
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    // Fall back to original bytes
  }

  return { blob: file, fileName: file.name || 'image', mimeType: mime };
}

function mapMessageDoc(
  deviceId: string,
  id: string,
  raw: Record<string, unknown>,
): DeviceMessage {
  const createdMs = timestampToMs(raw.createdAt);
  const updatedMs = timestampToMs(raw.updatedAt);
  const fallbackMs = createdMs || updatedMs || Date.now();
  return {
    messageId: String(raw.messageId || id),
    deviceId: String(raw.deviceId || deviceId),
    sender: raw.sender === 'device' ? 'device' : 'web',
    kind: (raw.kind as DeviceMessageKind) || 'text',
    status: raw.status === 'uploading' ? 'uploading' : 'sent',
    text: String(raw.text || ''),
    fileName: String(raw.fileName || ''),
    mimeType: String(raw.mimeType || ''),
    fileSize: typeof raw.fileSize === 'number' ? raw.fileSize : 0,
    chunkCount: typeof raw.chunkCount === 'number' ? raw.chunkCount : 0,
    streamUrl: typeof raw.streamUrl === 'string' ? raw.streamUrl : undefined,
    telegramFileId: typeof raw.telegramFileId === 'string' ? raw.telegramFileId : undefined,
    container:
      raw.container === 'mpegts' || raw.container === 'standard'
        ? raw.container
        : undefined,
    createdAtMs: createdMs || fallbackMs,
    updatedAtMs: updatedMs || fallbackMs,
  };
}

function subscribeDeviceMessagesWithLimit(
  deviceId: string,
  limitCount: number,
  onUpdate: (messages: DeviceMessage[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const cleanId = deviceId.trim();
  const q = query(
    collection(db, 'devices', cleanId, 'messages'),
    where('deviceId', '==', cleanId),
    orderBy('createdAt', 'desc'),
    limit(limitCount),
  );

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapMessageDoc(cleanId, d.id, d.data() as Record<string, unknown>))
        .reverse();
      onUpdate(list);
    },
    (err) => {
      console.error(`Failed to subscribe messages for devices/${cleanId}/messages:`, err);
      onError?.(err);
    },
  );
}

export function subscribeDeviceMessages(
  deviceId: string,
  onUpdate: (messages: DeviceMessage[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  return subscribeDeviceMessagesWithLimit(deviceId, 50, onUpdate, onError);
}

export function subscribeLatestDeviceMessages(
  deviceId: string,
  onUpdate: (messages: DeviceMessage[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  return subscribeDeviceMessagesWithLimit(deviceId, 5, onUpdate, onError);
}

export async function sendDeviceTextMessage(
  deviceId: string,
  sender: DeviceMessageSender,
  rawText: string,
  _senderDeviceName?: string,
): Promise<string> {
  const trimmed = truncateUtf8(rawText.trim(), MAX_MESSAGE_TEXT_LENGTH);
  if (!trimmed) {
    throw new Error('Message text cannot be empty.');
  }

  const cleanDeviceId = deviceId.trim();
  const messageId = generateId();
  const path = `devices/${cleanDeviceId}/messages/${messageId}`;
  const msgRef = doc(db, 'devices', cleanDeviceId, 'messages', messageId);

  await runFirestoreWrite(
    setDoc(msgRef, {
      messageId,
      deviceId: cleanDeviceId,
      sender,
      kind: 'text',
      status: 'sent',
      text: trimmed,
      chunkCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    OperationType.CREATE,
    path,
  );

  return messageId;
}

export async function sendDeviceMediaMessage(
  deviceId: string,
  sender: DeviceMessageSender,
  file: File,
  rawCaption?: string,
  onProgress?: (percent: number) => void,
  _senderDeviceName?: string,
): Promise<string> {
  const prepared = await maybeOptimizeLargeImage(file);
  if (prepared.blob.size <= 0) {
    throw new Error('Selected file is empty.');
  }
  if (prepared.blob.size > MAX_MEDIA_FILE_BYTES) {
    throw new Error(
      `File is too large (${formatFileSize(prepared.blob.size)}). Maximum allowed size is 250 MB.`,
    );
  }

  const headBuffer = await prepared.blob.slice(0, 512).arrayBuffer();
  const headSlice = new Uint8Array(headBuffer);
  const container: MediaContainerFormat = isMpegTsBytes(headSlice) ? 'mpegts' : 'standard';
  const totalBytesLen = prepared.blob.size;

  const safeFileName =
    truncateUtf8((prepared.fileName || 'attachment').trim(), MAX_FILENAME_LENGTH) || 'attachment';
  const normalizedMime = normalizeMediaMimeType(
    safeFileName,
    prepared.mimeType || 'application/octet-stream',
    container,
  );
  const safeMimeType =
    truncateUtf8(normalizedMime, MAX_MIMETYPE_LENGTH) || 'application/octet-stream';
  const kind = container === 'mpegts' ? 'video' : classifyFileKind(safeFileName, safeMimeType);
  const caption = rawCaption ? truncateUtf8(rawCaption.trim(), MAX_MESSAGE_TEXT_LENGTH) : '';

  const cleanDeviceId = deviceId.trim();
  const messageId = generateId();
  const msgPath = `devices/${cleanDeviceId}/messages/${messageId}`;
  const msgRef = doc(db, 'devices', cleanDeviceId, 'messages', messageId);

  onProgress?.(5);

  // Primary path: Telegram Bot Storage (chunked above 16 MB, 1 Firestore write total!)
  let uploaded: Awaited<ReturnType<typeof uploadTelegramStream>> | null = null;
  let uploadFailureMessage: string | null = null;
  try {
    uploaded = await uploadTelegramStream(prepared.blob, {
      deviceId: cleanDeviceId,
      fileName: safeFileName,
      mimeType: safeMimeType,
      onProgress: (pct) => onProgress?.(Math.min(95, pct)),
      timeoutMs: isNativeAndroidCapacitor() ? 60_000 : 120_000,
    });
  } catch (err) {
    uploadFailureMessage =
      err instanceof Error ? err.message : 'Unable to upload media to Telegram Storage.';
  }

  if (uploaded?.streamUrl) {
    const tgPayload: Record<string, unknown> = {
      messageId,
      deviceId: cleanDeviceId,
      sender,
      kind: uploaded.kind || kind,
      status: 'sent',
      fileName: safeFileName,
      mimeType: safeMimeType,
      fileSize: totalBytesLen,
      chunkCount: 0,
      streamUrl: uploaded.streamUrl.slice(0, 1024),
      container: uploaded.container || container,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (uploaded.telegramFileId) {
      tgPayload.telegramFileId = uploaded.telegramFileId.slice(0, 256);
    }
    if (caption) {
      tgPayload.text = caption;
    }

    await runFirestoreWrite(setDoc(msgRef, tgPayload), OperationType.CREATE, msgPath);

    mediaAssetCache.set(`${cleanDeviceId}/${messageId}`, {
      url: resolveApiUrl(uploaded.streamUrl),
      container: uploaded.container || container,
      mimeType: safeMimeType,
    });
    onProgress?.(100);
    return messageId;
  }

  if (totalBytesLen > MAX_CHUNK_FALLBACK_BYTES) {
    throw new Error(
      uploadFailureMessage ||
        'Unable to reach Telegram Storage server for files larger than 15 MB. Please check your connection or server URL.',
    );
  }

  const buffer = await prepared.blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkCount = Math.ceil(bytes.length / CHUNK_RAW_BYTES);
  if (chunkCount < 1 || chunkCount > MAX_CHUNKS) {
    throw new Error('File exceeds maximum allowed chunk count (15 MB limit).');
  }

  const msgPayload: Record<string, unknown> = {
    messageId,
    deviceId: cleanDeviceId,
    sender,
    kind,
    status: 'uploading',
    fileName: safeFileName,
    mimeType: safeMimeType,
    fileSize: bytes.length,
    chunkCount,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (caption) {
    msgPayload.text = caption;
  }

  await runFirestoreWrite(setDoc(msgRef, msgPayload), OperationType.CREATE, msgPath);

  try {
    const CHUNKS_PER_BATCH = 2;
    for (let i = 0; i < chunkCount; i += CHUNKS_PER_BATCH) {
      const batch = writeBatch(db);
      const endIdx = Math.min(i + CHUNKS_PER_BATCH, chunkCount);
      for (let idx = i; idx < endIdx; idx++) {
        const start = idx * CHUNK_RAW_BYTES;
        const end = Math.min(start + CHUNK_RAW_BYTES, bytes.length);
        const chunkData = uint8ToBase64(bytes.subarray(start, end));
        const chunkId = `chunk_${String(idx).padStart(4, '0')}`;
        const chunkRef = doc(
          db,
          'devices',
          cleanDeviceId,
          'messages',
          messageId,
          'chunks',
          chunkId,
        );
        batch.set(chunkRef, {
          messageId,
          chunkIndex: idx,
          data: chunkData,
          createdAt: serverTimestamp(),
        });
      }

      await runFirestoreWrite(
        batch.commit(),
        OperationType.WRITE,
        `${msgPath}/chunks`,
      );
      const pct = Math.min(94, Math.max(10, Math.round((endIdx / chunkCount) * 84) + 10));
      onProgress?.(pct);
    }

    await runFirestoreWrite(
      updateDoc(msgRef, {
        status: 'sent',
        updatedAt: serverTimestamp(),
      }),
      OperationType.UPDATE,
      msgPath,
    );
  } catch (err) {
    await deleteDoc(msgRef).catch(() => {});
    throw err;
  }

  const objectUrl = URL.createObjectURL(new Blob([bytes], { type: safeMimeType }));
  mediaAssetCache.set(`${cleanDeviceId}/${messageId}`, {
    url: objectUrl,
    container,
    mimeType: safeMimeType,
  });

  onProgress?.(100);
  return messageId;
}

export async function loadMediaAsset(
  deviceId: string,
  message: DeviceMessage,
): Promise<LoadedMediaAsset> {
  const cleanDeviceId = deviceId.trim();
  const cacheKey = `${cleanDeviceId}/${message.messageId}`;
  const cached = mediaAssetCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  if (message.streamUrl) {
    const container: MediaContainerFormat = message.container === 'mpegts' ? 'mpegts' : 'standard';
    const resolvedMime = normalizeMediaMimeType(message.fileName, message.mimeType, container);
    const asset: LoadedMediaAsset = {
      url: resolveApiUrl(message.streamUrl),
      container,
      mimeType: resolvedMime,
    };
    mediaAssetCache.set(cacheKey, asset);
    return asset;
  }

  const chunksSnap = await getDocs(
    query(
      collection(db, 'devices', cleanDeviceId, 'messages', message.messageId, 'chunks'),
      where('messageId', '==', message.messageId),
      orderBy('chunkIndex', 'asc'),
      limit(MAX_CHUNKS),
    ),
  );

  if (chunksSnap.empty) {
    throw new Error('Media chunks not found.');
  }

  const orderedDocs = chunksSnap.docs
    .map((d) => d.data() as { chunkIndex?: number; data?: string })
    .filter((d) => typeof d.data === 'string' && d.data.length > 0)
    .sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0));

  if (message.chunkCount > 0 && orderedDocs.length < message.chunkCount) {
    throw new Error('Media attachment is incomplete.');
  }

  const decodedParts: Uint8Array<ArrayBuffer>[] = orderedDocs.map((c) => base64ToUint8(c.data!));
  const firstPart = decodedParts[0];
  const detectedTs = firstPart ? isMpegTsBytes(firstPart) : false;
  const container: MediaContainerFormat =
    message.container === 'mpegts' || detectedTs ? 'mpegts' : 'standard';
  const resolvedMime = normalizeMediaMimeType(
    message.fileName,
    message.mimeType,
    container,
  );

  const blob = new Blob(decodedParts, { type: resolvedMime });
  const objectUrl = URL.createObjectURL(blob);
  const asset: LoadedMediaAsset = {
    url: objectUrl,
    container,
    mimeType: resolvedMime,
  };
  mediaAssetCache.set(cacheKey, asset);
  return asset;
}

export async function loadMediaObjectUrl(
  deviceId: string,
  message: DeviceMessage,
): Promise<string> {
  const asset = await loadMediaAsset(deviceId, message);
  return asset.url;
}

export async function deleteDeviceMessage(deviceId: string, messageId: string): Promise<void> {
  const cleanDeviceId = deviceId.trim();
  const chunksSnap = await getDocs(
    query(
      collection(db, 'devices', cleanDeviceId, 'messages', messageId, 'chunks'),
      where('messageId', '==', messageId),
      limit(100),
    ),
  );

  const refs = [...chunksSnap.docs.map((d) => d.ref), doc(db, 'devices', cleanDeviceId, 'messages', messageId)];
  const BATCH_SIZE = 350;
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + BATCH_SIZE)) {
      batch.delete(ref);
    }
    await runFirestoreWrite(
      batch.commit(),
      OperationType.DELETE,
      `devices/${cleanDeviceId}/messages/${messageId}`,
    );
  }

  const cacheKey = `${cleanDeviceId}/${messageId}`;
  const cached = mediaAssetCache.get(cacheKey);
  if (cached?.url.startsWith('blob:')) {
    URL.revokeObjectURL(cached.url);
  }
  mediaAssetCache.delete(cacheKey);
}

export async function clearDeviceInbox(deviceId: string): Promise<void> {
  const cleanDeviceId = deviceId.trim();
  const messagesSnap = await getDocs(
    query(
      collection(db, 'devices', cleanDeviceId, 'messages'),
      where('deviceId', '==', cleanDeviceId),
      limit(200),
    ),
  );

  const refs = [];
  for (const msgDoc of messagesSnap.docs) {
    const chunksSnap = await getDocs(
      query(
        collection(db, 'devices', cleanDeviceId, 'messages', msgDoc.id, 'chunks'),
        where('messageId', '==', msgDoc.id),
        limit(100),
      ),
    );
    for (const chunkDoc of chunksSnap.docs) {
      refs.push(chunkDoc.ref);
    }
    refs.push(msgDoc.ref);
  }

  const BATCH_SIZE = 350;
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + BATCH_SIZE)) {
      batch.delete(ref);
    }
    await runFirestoreWrite(
      batch.commit(),
      OperationType.DELETE,
      `devices/${cleanDeviceId}/messages`,
    );
  }

  for (const [key, cached] of mediaAssetCache.entries()) {
    if (key.startsWith(`${cleanDeviceId}/`)) {
      if (cached.url.startsWith('blob:')) {
        URL.revokeObjectURL(cached.url);
      }
      mediaAssetCache.delete(key);
    }
  }
}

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
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { generatePeerId } from './firebaseWebRtc';

export type DeviceMessageSender = 'web' | 'device';
export type DeviceMessageKind = 'text' | 'image' | 'video' | 'audio' | 'file';
export type DeviceMessageStatus = 'uploading' | 'sent';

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
  createdAtMs: number;
  updatedAtMs: number;
}

export const MAX_MESSAGE_TEXT_LENGTH = 4000;
export const MAX_FILENAME_LENGTH = 255;
export const MAX_MIMETYPE_LENGTH = 128;
export const MAX_MEDIA_FILE_BYTES = 15 * 1024 * 1024;
const RAW_CHUNK_BYTES = 210_000;
const MAX_CHUNKS = 80;

const mediaUrlCache = new Map<string, string>();
const pendingMediaLoads = new Map<string, Promise<string>>();

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function classifyFileKind(fileName: string, mimeType: string): Exclude<DeviceMessageKind, 'text'> {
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
    /\.(mp4|webm|mov|m4v|3gp|mkv|avi)$/i.test(lower)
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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const sliceSize = 8192;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    const chunk = bytes.subarray(i, Math.min(i + sliceSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function maybeOptimizeLargeImage(
  file: File,
): Promise<{ blob: Blob; fileName: string; mimeType: string }> {
  const mime = file.type || 'application/octet-stream';
  const isCompressibleImage =
    mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';

  if (!isCompressibleImage || file.size <= 2_200_000) {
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

      const maxDim = 1920;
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
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.88),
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

export function subscribeDeviceMessages(
  deviceId: string,
  onUpdate: (messages: DeviceMessage[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const path = `devices/${deviceId}/messages`;
  const messagesRef = collection(db, 'devices', deviceId, 'messages');
  const q = query(messagesRef, orderBy('createdAt', 'desc'), limit(50));

  return onSnapshot(
    q,
    (snap) => {
      const list: DeviceMessage[] = snap.docs.map((docSnap) => {
        const d = docSnap.data() as {
          messageId?: string;
          deviceId?: string;
          sender?: DeviceMessageSender;
          kind?: DeviceMessageKind;
          status?: DeviceMessageStatus;
          text?: string;
          fileName?: string;
          mimeType?: string;
          fileSize?: number;
          chunkCount?: number;
          createdAt?: { toMillis?: () => number } | null;
          updatedAt?: { toMillis?: () => number } | null;
        };

        return {
          messageId: d.messageId || docSnap.id,
          deviceId: d.deviceId || deviceId,
          sender: d.sender === 'device' ? 'device' : 'web',
          kind: d.kind || 'text',
          status: d.status === 'uploading' ? 'uploading' : 'sent',
          text: d.text || '',
          fileName: d.fileName || '',
          mimeType: d.mimeType || 'application/octet-stream',
          fileSize: typeof d.fileSize === 'number' ? d.fileSize : 0,
          chunkCount: typeof d.chunkCount === 'number' ? d.chunkCount : 0,
          createdAtMs: d.createdAt?.toMillis?.() ?? Date.now(),
          updatedAtMs: d.updatedAt?.toMillis?.() ?? Date.now(),
        };
      });

      list.reverse();
      onUpdate(list);
    },
    (err) => {
      onError?.(err);
      handleFirestoreError(err, OperationType.LIST, path);
    },
  );
}

export async function sendDeviceTextMessage(
  deviceId: string,
  sender: DeviceMessageSender,
  rawText: string,
): Promise<string> {
  const trimmed = rawText.trim().slice(0, MAX_MESSAGE_TEXT_LENGTH);
  if (!trimmed) {
    throw new Error('Message text cannot be empty.');
  }

  const messageId = generatePeerId();
  const path = `devices/${deviceId}/messages/${messageId}`;
  const msgRef = doc(db, 'devices', deviceId, 'messages', messageId);

  try {
    await setDoc(msgRef, {
      messageId,
      deviceId,
      sender,
      kind: 'text',
      status: 'sent',
      text: trimmed,
      chunkCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  return messageId;
}

export async function sendDeviceMediaMessage(
  deviceId: string,
  sender: DeviceMessageSender,
  file: File,
  rawCaption?: string,
  onProgress?: (percent: number) => void,
): Promise<string> {
  const prepared = await maybeOptimizeLargeImage(file);
  if (prepared.blob.size <= 0) {
    throw new Error('Selected file is empty.');
  }
  if (prepared.blob.size > MAX_MEDIA_FILE_BYTES) {
    throw new Error(
      `File is too large (${formatFileSize(prepared.blob.size)}). Maximum allowed size is 15 MB.`,
    );
  }

  const buffer = await prepared.blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const totalChunks = Math.max(1, Math.ceil(bytes.length / RAW_CHUNK_BYTES));
  if (totalChunks > MAX_CHUNKS) {
    throw new Error('File exceeds maximum chunk count.');
  }

  const messageId = generatePeerId();
  const msgPath = `devices/${deviceId}/messages/${messageId}`;
  const msgRef = doc(db, 'devices', deviceId, 'messages', messageId);

  const safeFileName = (prepared.fileName || 'attachment').slice(0, MAX_FILENAME_LENGTH);
  const safeMimeType = (prepared.mimeType || 'application/octet-stream').slice(0, MAX_MIMETYPE_LENGTH);
  const kind = classifyFileKind(safeFileName, safeMimeType);
  const caption = rawCaption ? rawCaption.trim().slice(0, MAX_MESSAGE_TEXT_LENGTH) : '';

  onProgress?.(5);

  try {
    await setDoc(msgRef, {
      messageId,
      deviceId,
      sender,
      kind,
      status: 'uploading',
      ...(caption ? { text: caption } : {}),
      fileName: safeFileName,
      mimeType: safeMimeType,
      fileSize: bytes.length,
      chunkCount: totalChunks,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, msgPath);
  }

  const chunksColRef = collection(db, 'devices', deviceId, 'messages', messageId, 'chunks');
  const chunksColPath = `${msgPath}/chunks`;
  let completed = 0;

  const batchSize = 4;
  for (let start = 0; start < totalChunks; start += batchSize) {
    const end = Math.min(totalChunks, start + batchSize);
    const promises: Promise<void>[] = [];
    for (let idx = start; idx < end; idx++) {
      const slice = bytes.subarray(idx * RAW_CHUNK_BYTES, Math.min((idx + 1) * RAW_CHUNK_BYTES, bytes.length));
      const chunkId = `chunk_${String(idx).padStart(4, '0')}`;
      const base64Data = bytesToBase64(slice);
      promises.push(
        setDoc(doc(chunksColRef, chunkId), {
          messageId,
          chunkIndex: idx,
          data: base64Data,
          createdAt: serverTimestamp(),
        })
          .then(() => {
            completed += 1;
            onProgress?.(Math.min(95, Math.round(10 + (completed / totalChunks) * 85)));
          })
          .catch((err) => handleFirestoreError(err, OperationType.CREATE, `${chunksColPath}/${chunkId}`)),
      );
    }
    await Promise.all(promises);
  }

  try {
    await updateDoc(msgRef, {
      status: 'sent',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, msgPath);
  }

  // Pre-warm local object URL cache on the sender so preview renders instantaneously
  const cacheKey = `${deviceId}/${messageId}`;
  if (!mediaUrlCache.has(cacheKey)) {
    mediaUrlCache.set(cacheKey, URL.createObjectURL(prepared.blob));
  }

  onProgress?.(100);
  return messageId;
}

export async function loadMediaObjectUrl(
  deviceId: string,
  message: DeviceMessage,
): Promise<string> {
  const cacheKey = `${deviceId}/${message.messageId}`;
  const cached = mediaUrlCache.get(cacheKey);
  if (cached) return cached;

  const existingLoad = pendingMediaLoads.get(cacheKey);
  if (existingLoad) return existingLoad;

  const loadPromise = (async () => {
    const chunksPath = `devices/${deviceId}/messages/${message.messageId}/chunks`;
    const chunksRef = collection(db, 'devices', deviceId, 'messages', message.messageId, 'chunks');
    const q = query(chunksRef, orderBy('chunkIndex', 'asc'), limit(MAX_CHUNKS));

    let snap;
    try {
      snap = await getDocs(q);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, chunksPath);
    }

    const parts: BlobPart[] = [];
    const sortedDocs = [...snap.docs].sort((a, b) => {
      const idxA = (a.data() as { chunkIndex?: number }).chunkIndex ?? 0;
      const idxB = (b.data() as { chunkIndex?: number }).chunkIndex ?? 0;
      return idxA - idxB;
    });

    for (const docSnap of sortedDocs) {
      const d = docSnap.data() as { data?: string };
      if (d.data) {
        parts.push(base64ToBytes(d.data).buffer as ArrayBuffer);
      }
    }

    const blob = new Blob(parts, {
      type: message.mimeType || 'application/octet-stream',
    });
    const url = URL.createObjectURL(blob);
    mediaUrlCache.set(cacheKey, url);
    return url;
  })().finally(() => {
    pendingMediaLoads.delete(cacheKey);
  });

  pendingMediaLoads.set(cacheKey, loadPromise);
  return loadPromise;
}

export async function deleteDeviceMessage(deviceId: string, messageId: string): Promise<void> {
  const msgPath = `devices/${deviceId}/messages/${messageId}`;
  const chunksPath = `${msgPath}/chunks`;
  const chunksRef = collection(db, 'devices', deviceId, 'messages', messageId, 'chunks');

  try {
    const chunkSnap = await getDocs(query(chunksRef, limit(MAX_CHUNKS)));
    if (!chunkSnap.empty) {
      const batch = writeBatch(db);
      for (const chunkDoc of chunkSnap.docs) {
        batch.delete(chunkDoc.ref);
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, chunksPath);
  }

  try {
    await deleteDoc(doc(db, 'devices', deviceId, 'messages', messageId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, msgPath);
  }

  const cacheKey = `${deviceId}/${messageId}`;
  const cachedUrl = mediaUrlCache.get(cacheKey);
  if (cachedUrl) {
    URL.revokeObjectURL(cachedUrl);
    mediaUrlCache.delete(cacheKey);
  }
}

export async function clearDeviceInbox(deviceId: string): Promise<void> {
  const messagesPath = `devices/${deviceId}/messages`;
  const messagesRef = collection(db, 'devices', deviceId, 'messages');

  for (let round = 0; round < 20; round++) {
    let snap;
    try {
      snap = await getDocs(query(messagesRef, limit(25)));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, messagesPath);
    }

    if (snap.empty) {
      break;
    }

    await Promise.all(snap.docs.map((msgDoc) => deleteDeviceMessage(deviceId, msgDoc.id)));
  }
}

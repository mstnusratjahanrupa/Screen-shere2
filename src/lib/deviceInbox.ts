import { apiFetchJson, resolveApiUrl, uploadMediaStream } from './apiBase';
import { subscribeRealtimeEvents } from './realtimeClient';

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
  container?: MediaContainerFormat;
  createdAtMs: number;
  updatedAtMs: number;
}

export const MAX_MESSAGE_TEXT_LENGTH = 4000;
export const MAX_FILENAME_LENGTH = 255;
export const MAX_MIMETYPE_LENGTH = 128;
export const MAX_MEDIA_FILE_BYTES = 50 * 1024 * 1024;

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

  if (!isCompressibleImage || file.size <= 350_000) {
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

      const maxDim = 1440;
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
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.82),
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

function subscribeDeviceMessagesWithLimit(
  deviceId: string,
  limitCount: number,
  onUpdate: (messages: DeviceMessage[]) => void,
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
      const data = await apiFetchJson<{ messages: DeviceMessage[] }>(
        `/api/devices/${encodeURIComponent(deviceId)}/messages?limit=${limitCount}`,
      );
      if (!cancelled) {
        onUpdate(Array.isArray(data.messages) ? data.messages : []);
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
      if (
        evt.type === 'messages:changed' &&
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
  senderDeviceName?: string,
): Promise<string> {
  const trimmed = truncateUtf8(rawText.trim(), MAX_MESSAGE_TEXT_LENGTH);
  if (!trimmed) {
    throw new Error('Message text cannot be empty.');
  }

  const res = await apiFetchJson<{ message: DeviceMessage }>(
    `/api/devices/${encodeURIComponent(deviceId)}/messages/text`,
    {
      method: 'POST',
      body: JSON.stringify({
        sender,
        text: trimmed,
        senderDeviceName,
      }),
    },
  );
  return res.message.messageId;
}

export async function sendDeviceMediaMessage(
  deviceId: string,
  sender: DeviceMessageSender,
  file: File,
  rawCaption?: string,
  onProgress?: (percent: number) => void,
  senderDeviceName?: string,
): Promise<string> {
  const prepared = await maybeOptimizeLargeImage(file);
  if (prepared.blob.size <= 0) {
    throw new Error('Selected file is empty.');
  }
  if (prepared.blob.size > MAX_MEDIA_FILE_BYTES) {
    throw new Error(
      `File is too large (${formatFileSize(prepared.blob.size)}). Maximum allowed size is 50 MB.`,
    );
  }

  const safeFileName =
    truncateUtf8((prepared.fileName || 'attachment').trim(), MAX_FILENAME_LENGTH) || 'attachment';
  const safeMimeType =
    truncateUtf8((prepared.mimeType || 'application/octet-stream').trim(), MAX_MIMETYPE_LENGTH) ||
    'application/octet-stream';
  const caption = rawCaption ? truncateUtf8(rawCaption.trim(), MAX_MESSAGE_TEXT_LENGTH) : '';

  onProgress?.(5);

  const uploaded = await uploadMediaStream(prepared.blob, {
    deviceId,
    fileName: safeFileName,
    mimeType: safeMimeType,
    onProgress,
  });

  onProgress?.(96);

  const res = await apiFetchJson<{ message: DeviceMessage }>(
    `/api/devices/${encodeURIComponent(deviceId)}/messages/media`,
    {
      method: 'POST',
      body: JSON.stringify({
        sender,
        mediaId: uploaded.mediaId,
        text: caption,
        senderDeviceName,
      }),
    },
  );

  const cacheKey = `${deviceId}/${res.message.messageId}`;
  mediaAssetCache.set(cacheKey, {
    url: resolveApiUrl(uploaded.streamUrl),
    container: uploaded.container,
    mimeType: uploaded.mimeType,
  });

  onProgress?.(100);
  return res.message.messageId;
}

export async function loadMediaAsset(
  deviceId: string,
  message: DeviceMessage,
): Promise<LoadedMediaAsset> {
  const cacheKey = `${deviceId}/${message.messageId}`;
  const cached = mediaAssetCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const rawStreamPath =
    message.streamUrl || (message.mediaId ? `/api/media/${message.mediaId}` : '');
  if (!rawStreamPath) {
    throw new Error('Stream URL is unavailable for this attachment.');
  }

  const container: MediaContainerFormat = message.container === 'mpegts' ? 'mpegts' : 'standard';
  const resolvedMime = normalizeMediaMimeType(
    message.fileName,
    message.mimeType,
    container,
  );
  const asset: LoadedMediaAsset = {
    url: resolveApiUrl(rawStreamPath),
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
  await apiFetchJson<{ deleted: boolean }>(
    `/api/devices/${encodeURIComponent(deviceId)}/messages/${encodeURIComponent(messageId)}`,
    { method: 'DELETE' },
  );

  const cacheKey = `${deviceId}/${messageId}`;
  const cached = mediaAssetCache.get(cacheKey);
  if (cached?.url.startsWith('blob:')) {
    URL.revokeObjectURL(cached.url);
  }
  mediaAssetCache.delete(cacheKey);
}

export async function clearDeviceInbox(deviceId: string): Promise<void> {
  await apiFetchJson<{ cleared: boolean }>(
    `/api/devices/${encodeURIComponent(deviceId)}/messages`,
    { method: 'DELETE' },
  );
  for (const [key, cached] of mediaAssetCache.entries()) {
    if (key.startsWith(`${deviceId}/`)) {
      if (cached.url.startsWith('blob:')) {
        URL.revokeObjectURL(cached.url);
      }
      mediaAssetCache.delete(key);
    }
  }
}

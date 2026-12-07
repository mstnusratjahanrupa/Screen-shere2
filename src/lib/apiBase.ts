import { isNativeAndroidCapacitor } from './capacitorScreenBridge';

const DEFAULT_PUBLIC_APP_URL =
  'https://ais-pre-k637phfnhndwhd3oo6wocg-50543716192.asia-southeast1.run.app';

export const MAX_TELEGRAM_UPLOAD_BYTES = 250 * 1024 * 1024;
const SINGLE_TELEGRAM_UPLOAD_LIMIT_BYTES = 16 * 1024 * 1024;
const TELEGRAM_CHUNK_SIZE_BYTES = 12 * 1024 * 1024;

let cachedResolvedApiBase: string | null = null;

export function getConfiguredPublicAppUrl(): string {
  const configured =
    (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined)?.trim() ||
    DEFAULT_PUBLIC_APP_URL;
  return configured.replace(/\/+$/, '');
}

export function getApiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  if (isNativeAndroidCapacitor()) {
    return getConfiguredPublicAppUrl();
  }
  if (cachedResolvedApiBase !== null) {
    return cachedResolvedApiBase;
  }
  return '';
}

export function resolveApiUrl(path: string, baseOverride?: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const base = baseOverride !== undefined ? baseOverride : getApiBaseUrl();
  return `${base}${normalized}`;
}

export function getWebSocketUrl(): string {
  const base = getApiBaseUrl();
  if (base) {
    const wsBase = base.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    return `${wsBase}/api/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/ws`;
}

function getFallbackBackendCandidates(): string[] {
  const primary = getApiBaseUrl();
  const publicUrl = getConfiguredPublicAppUrl();
  const candidates: string[] = [primary];
  if (
    typeof window !== 'undefined' &&
    publicUrl &&
    publicUrl !== primary &&
    publicUrl !== window.location.origin
  ) {
    candidates.push(publicUrl);
  }
  return candidates;
}

export async function apiFetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveApiUrl(path), {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  return (parsed ?? {}) as T;
}

export interface UploadedStreamMedia {
  mediaId: string;
  streamUrl: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  container: 'standard' | 'mpegts';
  kind: 'image' | 'video' | 'audio' | 'file';
}

export function uploadMediaStream(
  blob: Blob,
  options: {
    deviceId: string;
    fileName: string;
    mimeType: string;
    onProgress?: (percent: number) => void;
  },
): Promise<UploadedStreamMedia> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveApiUrl('/api/media/upload'), true);
    xhr.setRequestHeader('X-Device-Id', options.deviceId);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(options.fileName || 'attachment'));
    xhr.setRequestHeader('X-Mime-Type', options.mimeType || 'application/octet-stream');
    xhr.setRequestHeader('Content-Type', options.mimeType || 'application/octet-stream');

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        const pct = Math.min(92, Math.max(8, Math.round((evt.loaded / evt.total) * 85) + 8));
        options.onProgress?.(pct);
      }
    };

    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data && typeof data === 'object') {
        resolve(data as UploadedStreamMedia);
        return;
      }
      const errMsg =
        data &&
        typeof data === 'object' &&
        'error' in data &&
        typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `Media upload failed (${xhr.status})`;
      reject(new Error(errMsg));
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading media stream.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Media upload timed out.'));
    };

    xhr.timeout = 120_000;
    xhr.send(blob);
  });
}

export interface TelegramStorageStatus {
  configured: boolean;
  botUsername: string;
  hasChatId: boolean;
  ready: boolean;
  needsStartMessage: boolean;
  maxUploadBytes?: number;
  chunkSizeBytes?: number;
  singleUploadLimitBytes?: number;
}

export interface UploadedTelegramMedia {
  storage: 'telegram' | 'local';
  telegramReady: boolean;
  reason?: string;
  telegramFileId?: string;
  mediaId: string;
  streamUrl: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  container: 'standard' | 'mpegts';
  kind: 'image' | 'video' | 'audio' | 'file';
}

export async function fetchTelegramStorageStatus(): Promise<TelegramStorageStatus | null> {
  const candidates = getFallbackBackendCandidates();
  for (const base of candidates) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(resolveApiUrl('/api/telegram/status', base), {
          signal: controller.signal,
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
          continue;
        }
        const json = (await res.json()) as TelegramStorageStatus;
        if (base && !isNativeAndroidCapacitor()) {
          cachedResolvedApiBase = base;
        }
        return json;
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

class HttpStatusError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendXhrBinaryPost<T>(
  url: string,
  blob: Blob,
  headers: Record<string, string>,
  timeoutMs: number,
  onProgress?: (loadedRatio: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        onProgress?.(Math.min(1, Math.max(0, evt.loaded / evt.total)));
      }
    };

    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data && typeof data === 'object') {
        resolve(data as T);
        return;
      }
      const errMsg =
        data &&
        typeof data === 'object' &&
        'error' in data &&
        typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : xhr.status === 405
            ? 'Telegram upload failed (405): Static host rejected POST upload. Open the Node server app URL.'
            : `Telegram upload failed (${xhr.status})`;
      reject(new HttpStatusError(xhr.status, errMsg));
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading to Telegram storage.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Telegram storage upload timed out.'));
    };

    xhr.timeout = timeoutMs;
    xhr.send(blob);
  });
}

async function uploadTelegramSingleWithBase(
  base: string,
  blob: Blob,
  options: {
    deviceId?: string;
    fileName: string;
    mimeType: string;
    onProgress?: (percent: number) => void;
    timeoutMs?: number;
  },
): Promise<UploadedTelegramMedia> {
  const headers: Record<string, string> = {
    'X-File-Name': encodeURIComponent(options.fileName || 'attachment'),
    'X-Mime-Type': options.mimeType || 'application/octet-stream',
    'Content-Type': options.mimeType || 'application/octet-stream',
  };
  if (options.deviceId) {
    headers['X-Device-Id'] = options.deviceId;
  }

  return sendXhrBinaryPost<UploadedTelegramMedia>(
    resolveApiUrl('/api/telegram/upload', base),
    blob,
    headers,
    options.timeoutMs ?? 120_000,
    (ratio) => {
      const pct = Math.min(95, Math.max(8, Math.round(ratio * 87) + 8));
      options.onProgress?.(pct);
    },
  );
}

async function uploadTelegramChunkedWithBase(
  base: string,
  blob: Blob,
  options: {
    deviceId?: string;
    fileName: string;
    mimeType: string;
    onProgress?: (percent: number) => void;
    timeoutMs?: number;
  },
): Promise<UploadedTelegramMedia> {
  const totalChunks = Math.ceil(blob.size / TELEGRAM_CHUNK_SIZE_BYTES);
  const initRes = await fetch(resolveApiUrl('/api/telegram/upload/init', base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: options.deviceId,
      fileName: options.fileName || 'attachment',
      mimeType: options.mimeType || 'application/octet-stream',
      fileSize: blob.size,
      totalChunks,
    }),
  });

  if (!initRes.ok) {
    const errJson = (await initRes.json().catch(() => null)) as { error?: string } | null;
    const msg =
      errJson?.error ||
      (initRes.status === 405
        ? 'Telegram upload failed (405): Static host rejected POST upload.'
        : `Telegram upload init failed (${initRes.status})`);
    throw new HttpStatusError(initRes.status, msg);
  }

  const { uploadId, chunkSize } = (await initRes.json()) as {
    uploadId: string;
    chunkSize: number;
  };
  const partSize = chunkSize > 0 ? chunkSize : TELEGRAM_CHUNK_SIZE_BYTES;
  const partCount = Math.ceil(blob.size / partSize);

  for (let i = 0; i < partCount; i++) {
    const start = i * partSize;
    const end = Math.min(blob.size, start + partSize);
    const slice = blob.slice(start, end, 'application/octet-stream');
    await sendXhrBinaryPost(
      resolveApiUrl(
        `/api/telegram/upload/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${i}`,
        base,
      ),
      slice,
      { 'Content-Type': 'application/octet-stream' },
      options.timeoutMs ?? 120_000,
      (ratio) => {
        const overall = (i + ratio) / partCount;
        const pct = Math.min(94, Math.max(5, Math.round(overall * 89) + 5));
        options.onProgress?.(pct);
      },
    );
  }

  options.onProgress?.(96);
  const completeRes = await fetch(resolveApiUrl('/api/telegram/upload/complete', base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId }),
  });

  if (!completeRes.ok) {
    const errJson = (await completeRes.json().catch(() => null)) as { error?: string } | null;
    throw new HttpStatusError(
      completeRes.status,
      errJson?.error || `Telegram upload finalize failed (${completeRes.status})`,
    );
  }

  return (await completeRes.json()) as UploadedTelegramMedia;
}

export async function uploadTelegramStream(
  blob: Blob,
  options: {
    deviceId?: string;
    fileName: string;
    mimeType: string;
    onProgress?: (percent: number) => void;
    timeoutMs?: number;
  },
): Promise<UploadedTelegramMedia> {
  if (blob.size <= 0) {
    throw new Error('Selected file is empty.');
  }
  if (blob.size > MAX_TELEGRAM_UPLOAD_BYTES) {
    throw new Error(
      `File is too large (${(blob.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 250 MB.`,
    );
  }

  const candidates = getFallbackBackendCandidates();
  let lastError: unknown = null;

  for (let i = 0; i < candidates.length; i++) {
    const base = candidates[i];
    try {
      const result =
        blob.size > SINGLE_TELEGRAM_UPLOAD_LIMIT_BYTES
          ? await uploadTelegramChunkedWithBase(base, blob, options)
          : await uploadTelegramSingleWithBase(base, blob, options);

      if (base && !isNativeAndroidCapacitor()) {
        cachedResolvedApiBase = base;
      }
      return result;
    } catch (err) {
      lastError = err;
      const isRouteMissing =
        err instanceof HttpStatusError && (err.status === 405 || err.status === 404);
      if (isRouteMissing && i < candidates.length - 1) {
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Failed to upload file to Telegram storage.');
}



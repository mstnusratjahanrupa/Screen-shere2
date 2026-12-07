import { isNativeAndroidCapacitor } from './capacitorScreenBridge';

const DEFAULT_PUBLIC_APP_URL =
  'https://ais-pre-k637phfnhndwhd3oo6wocg-50543716192.asia-southeast1.run.app';

export function getApiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  if (isNativeAndroidCapacitor()) {
    const configured =
      (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined)?.trim() ||
      DEFAULT_PUBLIC_APP_URL;
    return configured.replace(/\/+$/, '');
  }
  return '';
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${getApiBaseUrl()}${normalized}`;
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
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(resolveApiUrl('/api/telegram/status'), {
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as TelegramStorageStatus;
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export function uploadTelegramStream(
  blob: Blob,
  options: {
    deviceId?: string;
    fileName: string;
    mimeType: string;
    onProgress?: (percent: number) => void;
    timeoutMs?: number;
  },
): Promise<UploadedTelegramMedia> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveApiUrl('/api/telegram/upload'), true);
    if (options.deviceId) {
      xhr.setRequestHeader('X-Device-Id', options.deviceId);
    }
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
        resolve(data as UploadedTelegramMedia);
        return;
      }
      const errMsg =
        data &&
        typeof data === 'object' &&
        'error' in data &&
        typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `Telegram upload failed (${xhr.status})`;
      reject(new Error(errMsg));
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading to Telegram storage.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Telegram storage upload timed out.'));
    };

    xhr.timeout = options.timeoutMs ?? 120_000;
    xhr.send(blob);
  });
}


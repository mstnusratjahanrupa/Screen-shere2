import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  MAX_TELEGRAM_UPLOAD_BYTES,
  uploadTelegramStream,
  type UploadedTelegramMedia,
} from './apiBase';
import { type ProfileOverride } from './discoverProfiles';
import { db, OperationType, runFirestoreWrite } from './firebase';

export type Unsubscribe = () => void;

export type DeviceAdKind = 'image' | 'video' | 'html';

export interface DeviceAd {
  adId: string;
  deviceId: string;
  targetProfileId: string;
  kind: DeviceAdKind;
  title: string;
  mediaUrl: string;
  telegramFileId: string;
  inlineContent: string;
  clickUrl: string;
  active: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export { MAX_TELEGRAM_UPLOAD_BYTES };
const MAX_INLINE_IMAGE_CHARS = 220_000;
const MAX_INLINE_HTML_CHARS = 350_000;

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

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read compressed image data.'));
    reader.readAsDataURL(blob);
  });
}

export async function compressImageToCompactDataUri(
  file: File,
  maxDim = 420,
  maxChars = MAX_INLINE_IMAGE_CHARS,
): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode selected image.'));
      el.src = objectUrl;
    });

    let dim = maxDim;
    let quality = 0.82;
    for (let attempt = 0; attempt < 4; attempt++) {
      const scale = Math.min(1, dim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Image processing is unavailable in this browser.');
      }
      ctx.drawImage(img, 0, 0, w, h);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', quality),
      );
      if (blob) {
        const dataUri = await readBlobAsDataUrl(blob);
        if (dataUri.length <= maxChars) {
          return dataUri;
        }
      }
      dim = Math.round(dim * 0.72);
      quality = Math.max(0.5, quality - 0.12);
    }
    throw new Error('Selected image is too large after compression.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function subscribeProfileOverrides(
  onUpdate: (overrides: Record<string, ProfileOverride>) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'profile_overrides'),
    where('scope', '==', 'chatmeet'),
    limit(1000),
  );

  return onSnapshot(
    q,
    (snap) => {
      const next: Record<string, ProfileOverride> = {};
      for (const d of snap.docs) {
        const raw = d.data() as Record<string, unknown>;
        const profileId = String(raw.profileId || d.id);
        next[profileId] = {
          profileId,
          scope: 'chatmeet',
          name: String(raw.name || ''),
          caption: String(raw.caption || ''),
          avatarUrl: String(raw.avatarUrl || ''),
          avatarTelegramFileId: String(raw.avatarTelegramFileId || ''),
          videoUrl: String(raw.videoUrl || ''),
          videoTelegramFileId: String(raw.videoTelegramFileId || ''),
          videoFileName: String(raw.videoFileName || ''),
          updatedAtMs: timestampToMs(raw.updatedAt),
        };
      }
      onUpdate(next);
    },
    (err) => {
      onError?.(err);
    },
  );
}

export async function saveProfileOverride(params: {
  profileId: string;
  name: string;
  caption?: string;
  avatarUrl?: string;
  avatarTelegramFileId?: string;
  videoUrl?: string;
  videoTelegramFileId?: string;
  videoFileName?: string;
}): Promise<void> {
  const cleanId = params.profileId.trim();
  const cleanName = params.name.trim().slice(0, 80);
  if (!cleanName) {
    throw new Error('Profile name cannot be empty.');
  }

  const payload: Record<string, unknown> = {
    profileId: cleanId,
    scope: 'chatmeet',
    name: cleanName,
    updatedAt: serverTimestamp(),
  };

  if (typeof params.caption === 'string') {
    payload.caption = params.caption.trim().slice(0, 160);
  }
  if (typeof params.avatarUrl === 'string') {
    payload.avatarUrl = params.avatarUrl.slice(0, 260000);
  }
  if (typeof params.avatarTelegramFileId === 'string') {
    payload.avatarTelegramFileId = params.avatarTelegramFileId.slice(0, 256);
  }
  if (typeof params.videoUrl === 'string') {
    payload.videoUrl = params.videoUrl.slice(0, 1024);
  }
  if (typeof params.videoTelegramFileId === 'string') {
    payload.videoTelegramFileId = params.videoTelegramFileId.slice(0, 256);
  }
  if (typeof params.videoFileName === 'string') {
    payload.videoFileName = params.videoFileName.slice(0, 255);
  }

  await runFirestoreWrite(
    setDoc(doc(db, 'profile_overrides', cleanId), payload),
    OperationType.WRITE,
    `profile_overrides/${cleanId}`,
  );
}

export async function resetProfileOverride(profileId: string): Promise<void> {
  const cleanId = profileId.trim();
  await runFirestoreWrite(
    deleteDoc(doc(db, 'profile_overrides', cleanId)),
    OperationType.DELETE,
    `profile_overrides/${cleanId}`,
  );
}

export async function uploadProfileAvatarAsset(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<{
  avatarUrl: string;
  avatarTelegramFileId: string;
  storage: 'telegram' | 'inline';
  reason?: string;
}> {
  onProgress?.(10);
  const compactDataUri = await compressImageToCompactDataUri(file, 420, MAX_INLINE_IMAGE_CHARS);
  onProgress?.(55);

  let telegramFileId = '';
  let storage: 'telegram' | 'inline' = 'inline';
  let reason: string | undefined;

  try {
    const tg = await uploadTelegramStream(file, {
      deviceId: 'admin_panel',
      fileName: file.name || 'avatar.jpg',
      mimeType: file.type || 'image/jpeg',
      onProgress: (p) => onProgress?.(Math.max(55, p)),
    });
    if (tg.storage === 'telegram' && tg.telegramFileId) {
      telegramFileId = tg.telegramFileId;
      storage = 'telegram';
    } else {
      reason = tg.reason;
    }
  } catch (err) {
    reason = err instanceof Error ? err.message : undefined;
  }

  onProgress?.(100);
  // Keep compact data URI in avatarUrl so both Web and un-published Android APK render immediately
  return {
    avatarUrl: compactDataUri,
    avatarTelegramFileId: telegramFileId,
    storage,
    reason,
  };
}

export async function uploadProfileVideoAsset(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<UploadedTelegramMedia> {
  if (file.size <= 0) {
    throw new Error('Selected video file is empty.');
  }
  if (file.size > MAX_TELEGRAM_UPLOAD_BYTES) {
    throw new Error('Video file must be 250 MB or smaller for Telegram Bot Storage streaming.');
  }
  return uploadTelegramStream(file, {
    deviceId: 'admin_panel',
    fileName: file.name || 'profile-video.mp4',
    mimeType: file.type || 'video/mp4',
    onProgress,
  });
}

export function subscribeDeviceAds(
  deviceId: string,
  onUpdate: (ads: DeviceAd[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const cleanId = deviceId.trim();
  const q = query(
    collection(db, 'devices', cleanId, 'ads'),
    where('deviceId', '==', cleanId),
    orderBy('createdAt', 'desc'),
    limit(10),
  );

  return onSnapshot(
    q,
    (snap) => {
      const list: DeviceAd[] = snap.docs.map((d) => {
        const raw = d.data() as Record<string, unknown>;
        const kind =
          raw.kind === 'video' ? 'video' : raw.kind === 'html' ? 'html' : 'image';
        return {
          adId: String(raw.adId || d.id),
          deviceId: String(raw.deviceId || cleanId),
          targetProfileId: String(raw.targetProfileId || ''),
          kind,
          title: String(raw.title || ''),
          mediaUrl: String(raw.mediaUrl || ''),
          telegramFileId: String(raw.telegramFileId || ''),
          inlineContent: String(raw.inlineContent || ''),
          clickUrl: String(raw.clickUrl || ''),
          active: raw.active !== false,
          createdAtMs: timestampToMs(raw.createdAt),
          updatedAtMs: timestampToMs(raw.updatedAt),
        };
      });
      onUpdate(list);
    },
    (err) => {
      onError?.(err);
    },
  );
}

export async function pushDeviceAd(params: {
  deviceId: string;
  targetProfileId?: string;
  kind: DeviceAdKind;
  title?: string;
  mediaFile?: File | null;
  htmlMarkup?: string;
  clickUrl?: string;
  onProgress?: (percent: number) => void;
}): Promise<{ adId: string; storage: 'telegram' | 'local' | 'inline'; reason?: string }> {
  const cleanDeviceId = params.deviceId.trim();
  const adId = generateId();
  const cleanTitle = (params.title || '').trim().slice(0, 120);
  const cleanTargetProfile = (params.targetProfileId || '').trim().slice(0, 64);
  const rawClick = (params.clickUrl || '').trim();
  if (rawClick && !/^https?:\/\/.+/i.test(rawClick)) {
    throw new Error('Click URL must start with https:// or http://');
  }
  const cleanClickUrl = rawClick.slice(0, 512);

  let mediaUrl = '';
  let telegramFileId = '';
  let inlineContent = '';
  let storage: 'telegram' | 'local' | 'inline' = 'inline';
  let reason: string | undefined;

  if (params.kind === 'html') {
    const markup = (params.htmlMarkup || '').trim();
    if (!markup) {
      throw new Error('Provide an HTML file or HTML markup for the ad.');
    }
    if (markup.length > MAX_INLINE_HTML_CHARS) {
      throw new Error('HTML ad markup must be under 350 KB.');
    }
    inlineContent = markup;
  } else if (params.kind === 'image') {
    const file = params.mediaFile;
    if (!file) {
      throw new Error('Select an image file for this ad.');
    }
    params.onProgress?.(10);
    inlineContent = await compressImageToCompactDataUri(file, 720, MAX_INLINE_IMAGE_CHARS);
    params.onProgress?.(55);

    try {
      const uploaded = await uploadTelegramStream(file, {
        deviceId: cleanDeviceId,
        fileName: file.name || 'ad-image.jpg',
        mimeType: file.type || 'image/jpeg',
        onProgress: (p) => params.onProgress?.(Math.max(55, p)),
      });
      mediaUrl = uploaded.streamUrl;
      telegramFileId = uploaded.telegramFileId || '';
      storage = uploaded.storage;
      reason = uploaded.reason;
    } catch (err) {
      reason = err instanceof Error ? err.message : undefined;
    }
  } else {
    const file = params.mediaFile;
    if (!file) {
      throw new Error('Select a video file for this ad.');
    }
    if (file.size > MAX_TELEGRAM_UPLOAD_BYTES) {
      throw new Error('Video ad must be 250 MB or smaller for Telegram Bot Storage streaming.');
    }
    const uploaded = await uploadTelegramStream(file, {
      deviceId: cleanDeviceId,
      fileName: file.name || 'ad-video.mp4',
      mimeType: file.type || 'video/mp4',
      onProgress: params.onProgress,
    });
    mediaUrl = uploaded.streamUrl;
    telegramFileId = uploaded.telegramFileId || '';
    storage = uploaded.storage;
    reason = uploaded.reason;
  }

  const payload: Record<string, unknown> = {
    adId,
    deviceId: cleanDeviceId,
    kind: params.kind,
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (cleanTargetProfile) payload.targetProfileId = cleanTargetProfile;
  if (cleanTitle) payload.title = cleanTitle;
  if (mediaUrl) payload.mediaUrl = mediaUrl.slice(0, 1024);
  if (telegramFileId) payload.telegramFileId = telegramFileId.slice(0, 256);
  if (inlineContent) payload.inlineContent = inlineContent;
  if (cleanClickUrl) payload.clickUrl = cleanClickUrl;

  await runFirestoreWrite(
    setDoc(doc(db, 'devices', cleanDeviceId, 'ads', adId), payload),
    OperationType.CREATE,
    `devices/${cleanDeviceId}/ads/${adId}`,
  );

  params.onProgress?.(100);
  return { adId, storage, reason };
}

export async function setDeviceAdActive(
  deviceId: string,
  adId: string,
  active: boolean,
): Promise<void> {
  const cleanDeviceId = deviceId.trim();
  const cleanAdId = adId.trim();
  await runFirestoreWrite(
    updateDoc(doc(db, 'devices', cleanDeviceId, 'ads', cleanAdId), {
      active,
      updatedAt: serverTimestamp(),
    }),
    OperationType.UPDATE,
    `devices/${cleanDeviceId}/ads/${cleanAdId}`,
  );
}

export async function deleteDeviceAd(deviceId: string, adId: string): Promise<void> {
  const cleanDeviceId = deviceId.trim();
  const cleanAdId = adId.trim();
  await runFirestoreWrite(
    deleteDoc(doc(db, 'devices', cleanDeviceId, 'ads', cleanAdId)),
    OperationType.DELETE,
    `devices/${cleanDeviceId}/ads/${cleanAdId}`,
  );
}

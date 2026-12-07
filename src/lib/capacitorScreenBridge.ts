import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type NativeCallPhase = 'calling_web' | 'live';

export interface NativeSharingState {
  active: boolean;
  callPhase: NativeCallPhase;
  micMuted: boolean;
  roomCode: string;
}

export interface NotificationReaderStatus {
  enabled: boolean;
  postNotificationsGranted: boolean;
  readyForCall: boolean;
}

interface ScreenSharePlugin {
  getOrCreateDeviceId(): Promise<{ deviceId: string }>;
  consumePendingCallAction(): Promise<{ action?: string; callId?: string }>;
  consumePendingInboxOpen(): Promise<{ deviceId?: string }>;
  saveMediaFile(options: {
    fileName: string;
    mimeType: string;
    base64Data: string;
  }): Promise<{ saved: boolean; location: string }>;
  getSharingState(): Promise<NativeSharingState>;
  setMicMuted(options: { muted: boolean }): Promise<{ micMuted: boolean }>;
  ensureAudioPermission(): Promise<{ granted: boolean }>;
  ensureNotificationPermission(): Promise<{ granted: boolean }>;
  getNotificationReaderStatus(): Promise<NotificationReaderStatus>;
  openNotificationReaderSettings(): Promise<{ opened: boolean }>;
  openAppRestrictedSettings(): Promise<{ opened: boolean }>;
  syncSeenMessageIds(options: { messageIds: string[] }): Promise<void>;
  startScreenShare(options?: {
    mode?: NativeCallPhase;
    callId?: string;
  }): Promise<{ started: boolean }>;
  stopScreenShare(): Promise<{ stopped: boolean }>;
  playRingtone(): Promise<void>;
  stopRingtone(options?: { callId?: string }): Promise<void>;
  addListener(
    eventName: 'sharingStateChanged',
    listenerFunc: (state: NativeSharingState) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'screenStopped',
    listenerFunc: () => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'nativeCallAction',
    listenerFunc: (data: { action: string; callId: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'nativeInboxOpen',
    listenerFunc: (data: { deviceId: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'notificationReaderStatusChanged',
    listenerFunc: (status: NotificationReaderStatus) => void,
  ): Promise<PluginListenerHandle>;
}

const ScreenShare = registerPlugin<ScreenSharePlugin>('ScreenShare');

const DEVICE_STORAGE_KEY = 'chatmeet_device_id';
const DEVICE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generateFallbackDeviceId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += DEVICE_ALPHABET[bytes[i] % DEVICE_ALPHABET.length];
  }
  return `CM-${suffix}`;
}

export function isNativeAndroidCapacitor(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function getOrCreateAppDeviceId(): Promise<string> {
  if (isNativeAndroidCapacitor()) {
    try {
      const res = await ScreenShare.getOrCreateDeviceId();
      if (res?.deviceId) {
        try {
          localStorage.setItem(DEVICE_STORAGE_KEY, res.deviceId);
        } catch {
          // Ignore storage quota
        }
        return res.deviceId;
      }
    } catch {
      // Fallback to localStorage below
    }
  }

  try {
    const existing = localStorage.getItem(DEVICE_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const created = generateFallbackDeviceId();
    localStorage.setItem(DEVICE_STORAGE_KEY, created);
    return created;
  } catch {
    return generateFallbackDeviceId();
  }
}

export async function consumePendingNativeCallAction(): Promise<{
  action?: string;
  callId?: string;
}> {
  if (!isNativeAndroidCapacitor()) return {};
  try {
    return await ScreenShare.consumePendingCallAction();
  } catch {
    return {};
  }
}

export async function subscribeNativeCallAction(
  onAction: (data: { action: string; callId: string }) => void,
): Promise<() => Promise<void>> {
  if (!isNativeAndroidCapacitor()) return async () => {};
  const handle = await ScreenShare.addListener('nativeCallAction', onAction);
  return async () => {
    await handle.remove().catch(() => {});
  };
}

export async function consumePendingNativeInboxOpen(): Promise<{ deviceId?: string }> {
  if (!isNativeAndroidCapacitor()) return {};
  try {
    return await ScreenShare.consumePendingInboxOpen();
  } catch {
    return {};
  }
}

export async function subscribeNativeInboxOpen(
  onOpen: (data: { deviceId: string }) => void,
): Promise<() => Promise<void>> {
  if (!isNativeAndroidCapacitor()) return async () => {};
  const handle = await ScreenShare.addListener('nativeInboxOpen', onOpen);
  return async () => {
    await handle.remove().catch(() => {});
  };
}

export async function saveNativeMediaFile(
  blobUrl: string,
  fileName: string,
  mimeType: string,
): Promise<{ saved: boolean; location?: string }> {
  if (!isNativeAndroidCapacitor()) {
    return { saved: false };
  }
  const response = await fetch(blobUrl);
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const sliceSize = 8192;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    const chunk = bytes.subarray(i, Math.min(i + sliceSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  const base64Data = btoa(binary);
  return await ScreenShare.saveMediaFile({
    fileName: fileName || 'attachment',
    mimeType: mimeType || 'application/octet-stream',
    base64Data,
  });
}

export async function ensureNativeAudioPermission(): Promise<boolean> {
  if (!isNativeAndroidCapacitor()) return true;
  try {
    const res = await ScreenShare.ensureAudioPermission();
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export async function ensureNativeNotificationPermission(): Promise<boolean> {
  if (!isNativeAndroidCapacitor()) return true;
  try {
    const res = await ScreenShare.ensureNotificationPermission();
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export async function getNotificationReaderStatus(): Promise<NotificationReaderStatus> {
  if (!isNativeAndroidCapacitor()) {
    return { enabled: true, postNotificationsGranted: true, readyForCall: true };
  }
  try {
    return await ScreenShare.getNotificationReaderStatus();
  } catch {
    return { enabled: false, postNotificationsGranted: false, readyForCall: false };
  }
}

export async function openNotificationReaderSettings(): Promise<boolean> {
  if (!isNativeAndroidCapacitor()) return false;
  try {
    const res = await ScreenShare.openNotificationReaderSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openAppRestrictedSettings(): Promise<boolean> {
  if (!isNativeAndroidCapacitor()) return false;
  try {
    const res = await ScreenShare.openAppRestrictedSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function subscribeNotificationReaderStatus(
  onChanged: (status: NotificationReaderStatus) => void,
): Promise<() => Promise<void>> {
  if (!isNativeAndroidCapacitor()) return async () => {};
  const handle = await ScreenShare.addListener('notificationReaderStatusChanged', onChanged);
  return async () => {
    await handle.remove().catch(() => {});
  };
}

export async function syncNativeSeenMessageIds(messageIds: string[]): Promise<void> {
  if (!isNativeAndroidCapacitor()) return;
  try {
    await ScreenShare.syncSeenMessageIds({ messageIds: messageIds.slice(-25) });
  } catch {
    // Ignore native sync error
  }
}

export async function startNativeRingtone(): Promise<void> {
  if (!isNativeAndroidCapacitor()) return;
  await ScreenShare.playRingtone().catch(() => {});
}

export async function stopNativeRingtone(callId?: string): Promise<void> {
  if (!isNativeAndroidCapacitor()) return;
  await ScreenShare.stopRingtone(callId ? { callId } : undefined).catch(() => {});
}

export async function getNativeSharingState(): Promise<NativeSharingState> {
  if (!isNativeAndroidCapacitor()) {
    return { active: false, callPhase: 'calling_web', micMuted: false, roomCode: '' };
  }
  try {
    return await ScreenShare.getSharingState();
  } catch {
    return { active: false, callPhase: 'calling_web', micMuted: false, roomCode: '' };
  }
}

export async function startNativeScreenShareSession(
  mode: NativeCallPhase,
  callId: string,
): Promise<void> {
  await ScreenShare.startScreenShare({ mode, callId });
}

export async function stopNativeScreenShareSession(): Promise<void> {
  if (!isNativeAndroidCapacitor()) return;
  await ScreenShare.stopScreenShare().catch(() => {});
}

export async function setNativeMicMuted(muted: boolean): Promise<boolean> {
  if (!isNativeAndroidCapacitor()) return muted;
  try {
    const res = await ScreenShare.setMicMuted({ muted });
    return Boolean(res?.micMuted);
  } catch {
    return muted;
  }
}

export async function subscribeNativeSharingEvents(callbacks: {
  onStateChanged: (state: NativeSharingState) => void;
  onStopped: () => void;
}): Promise<() => Promise<void>> {
  if (!isNativeAndroidCapacitor()) return async () => {};
  const stateHandle = await ScreenShare.addListener('sharingStateChanged', callbacks.onStateChanged);
  const stopHandle = await ScreenShare.addListener('screenStopped', callbacks.onStopped);
  return async () => {
    await stateHandle.remove().catch(() => {});
    await stopHandle.remove().catch(() => {});
  };
}

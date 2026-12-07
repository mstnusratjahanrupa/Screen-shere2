import type { DeviceMessage } from './deviceInbox';

let sharedAudioCtx: AudioContext | null = null;
let audioUnlockAttached = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

export function initAudioUnlock(): void {
  if (typeof window === 'undefined' || audioUnlockAttached) return;
  audioUnlockAttached = true;

  const unlock = () => {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  };

  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

export function playMessageNotificationSound(): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([140, 70, 140]);
    } catch {
      // Ignore vibration errors
    }
  }

  const ctx = getAudioContext();
  if (!ctx) return;

  const triggerTone = () => {
    try {
      const now = ctx.currentTime;
      const notes = [
        { freq: 880, start: 0, dur: 0.09 },
        { freq: 1174.66, start: 0.095, dur: 0.14 },
      ];

      for (const note of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, now + note.start);

        gain.gain.setValueAtTime(0.0001, now + note.start);
        gain.gain.exponentialRampToValueAtTime(0.18, now + note.start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + note.start);
        osc.stop(now + note.start + note.dur + 0.02);
      }
    } catch {
      // Ignore audio errors
    }
  };

  if (ctx.state === 'suspended') {
    void ctx.resume().then(triggerTone).catch(() => {});
  } else {
    triggerTone();
  }
}

export function playInboxPopSound(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const triggerTone = () => {
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.exponentialRampToValueAtTime(987.77, now + 0.06);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.1, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.11);
    } catch {
      // Ignore audio errors
    }
  };

  if (ctx.state === 'suspended') {
    void ctx.resume().then(triggerTone).catch(() => {});
  } else {
    triggerTone();
  }
}

export function startOutgoingRingbackTone(): () => void {
  const ctx = getAudioContext();
  if (!ctx) return () => {};

  let active = true;
  let timerId: number | null = null;
  const activeNodes: Array<{ stop: () => void }> = [];

  const playBurst = () => {
    if (!active) return;
    const run = () => {
      if (!active) return;
      try {
        const now = ctx.currentTime;
        const dur = 1.15;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.11, now + 0.04);
        gain.gain.setValueAtTime(0.11, now + dur - 0.06);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        gain.connect(ctx.destination);

        for (const freq of [440, 480]) {
          const osc = ctx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now);
          osc.connect(gain);
          osc.start(now);
          osc.stop(now + dur + 0.02);
          activeNodes.push({
            stop: () => {
              try {
                osc.stop();
                osc.disconnect();
              } catch {
                // Ignore already stopped
              }
            },
          });
        }
      } catch {
        // Ignore audio errors
      }
    };

    if (ctx.state === 'suspended') {
      void ctx.resume().then(run).catch(() => {});
    } else {
      run();
    }
  };

  playBurst();
  timerId = window.setInterval(playBurst, 3000);

  return () => {
    active = false;
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    while (activeNodes.length > 0) {
      activeNodes.pop()?.stop();
    }
  };
}

export function startIncomingRingtone(): () => void {
  const ctx = getAudioContext();
  if (!ctx) return () => {};

  let active = true;
  let timerId: number | null = null;
  const activeNodes: Array<{ stop: () => void }> = [];

  const playRingCycle = () => {
    if (!active) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([320, 180, 320]);
      } catch {
        // Ignore vibration errors
      }
    }

    const run = () => {
      if (!active) return;
      try {
        const now = ctx.currentTime;
        const notes = [
          { freq: 659.25, start: 0, dur: 0.16 },
          { freq: 880, start: 0.17, dur: 0.18 },
          { freq: 987.77, start: 0.36, dur: 0.24 },
          { freq: 659.25, start: 0.72, dur: 0.16 },
          { freq: 880, start: 0.89, dur: 0.18 },
          { freq: 987.77, start: 1.08, dur: 0.28 },
        ];

        for (const n of notes) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(n.freq, now + n.start);

          gain.gain.setValueAtTime(0.0001, now + n.start);
          gain.gain.exponentialRampToValueAtTime(0.22, now + n.start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);

          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + n.start);
          osc.stop(now + n.start + n.dur + 0.02);

          activeNodes.push({
            stop: () => {
              try {
                osc.stop();
                osc.disconnect();
              } catch {
                // Ignore already stopped
              }
            },
          });
        }
      } catch {
        // Ignore audio errors
      }
    };

    if (ctx.state === 'suspended') {
      void ctx.resume().then(run).catch(() => {});
    } else {
      run();
    }
  };

  playRingCycle();
  timerId = window.setInterval(playRingCycle, 2200);

  return () => {
    active = false;
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    while (activeNodes.length > 0) {
      activeNodes.pop()?.stop();
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(0);
      } catch {
        // Ignore vibration errors
      }
    }
  };
}

export function formatSmsPreview(msg: DeviceMessage): string {
  const cleanText = msg.text.trim();
  if (cleanText) {
    return cleanText.length > 120 ? `${cleanText.slice(0, 120)}...` : cleanText;
  }
  switch (msg.kind) {
    case 'image':
      return msg.fileName ? `Photo: ${msg.fileName}` : 'Sent a photo';
    case 'video':
      return msg.fileName ? `Video: ${msg.fileName}` : 'Sent a video';
    case 'audio':
      return msg.fileName ? `Audio: ${msg.fileName}` : 'Sent an audio message';
    default:
      return msg.fileName ? `File: ${msg.fileName}` : 'Sent an attachment';
  }
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export async function showBrowserSmsNotification(options: {
  title: string;
  body: string;
  deviceId: string;
  onClick?: () => void;
}): Promise<void> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;

  const title = options.title;
  const notifOptions: NotificationOptions = {
    body: options.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: `chatmeet-sms-${options.deviceId}`,
  };

  try {
    const n = new Notification(title, notifOptions);
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore
      }
      options.onClick?.();
      n.close();
    };
    return;
  } catch {
    // Mobile Chrome requires ServiceWorkerRegistration.showNotification
  }

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          ...notifOptions,
          renotify: true,
          data: { deviceId: options.deviceId },
        } as NotificationOptions);
      }
    }
  } catch {
    // Ignore unsupported notification fallback errors
  }
}

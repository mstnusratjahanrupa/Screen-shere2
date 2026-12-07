import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  ChevronRight,
  Compass,
  Copy,
  Crown,
  Lock,
  Maximize2,
  Megaphone,
  MessageCircle,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneOff,
  Radio,
  Search,
  Trash2,
  User,
  Users,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { DeviceAdOverlay, ProfileManagerPanel, TargetAdModal } from './components/AdminPanels';
import { DeviceInbox } from './components/DeviceInbox';
import { SmsToastBanner } from './components/SmsToastBanner';
import profileAvatar from './assets/images/profile_avatar_1796412221580.jpg';
import {
  setDeviceAdActive,
  subscribeDeviceAds,
  subscribeProfileOverrides,
  type DeviceAd,
} from './lib/adminFeatures';
import {
  fetchTelegramStorageStatus,
  getWebSocketUrl,
  resolveApiUrl,
  type TelegramStorageStatus,
} from './lib/apiBase';
import {
  applyProfileOverrides,
  DISCOVER_PERSONAS,
  TOTAL_DISCOVER_PROFILES,
  type DiscoverFeedTab,
  type DiscoverPersona,
  type ProfileOverride,
} from './lib/discoverProfiles';
import {
  consumePendingNativeCallAction,
  consumePendingNativeInboxOpen,
  ensureNativeAudioPermission,
  ensureNativeNotificationPermission,
  getNativeSharingState,
  getNotificationReaderStatus,
  getOrCreateAppDeviceId,
  isNativeAndroidCapacitor,
  openAppRestrictedSettings,
  openNotificationReaderSettings,
  setNativeMicMuted,
  startNativeRingtone,
  startNativeScreenShareSession,
  stopNativeRingtone,
  stopNativeScreenShareSession,
  subscribeNativeCallAction,
  subscribeNativeInboxOpen,
  subscribeNativeSharingEvents,
  subscribeNotificationReaderStatus,
  syncNativeSeenMessageIds,
  type NotificationReaderStatus,
} from './lib/capacitorScreenBridge';
import {
  connectFirestoreViewer,
  deleteDeviceProfile,
  generatePeerId,
  registerDeviceProfile,
  startFirestoreBroadcast,
  subscribeAllDevices,
  subscribeDeviceProfile,
  updateDeviceCallState,
  updateDevicePresence,
  type BroadcasterSession,
  type DeviceProfile,
  type ViewerConnection,
} from './lib/firebaseWebRtc';
import {
  subscribeDeviceMessages,
  subscribeLatestDeviceMessages,
  type DeviceMessage,
} from './lib/deviceInbox';
import {
  formatSmsPreview,
  initAudioUnlock,
  playMessageNotificationSound,
  requestBrowserNotificationPermission,
  showBrowserSmsNotification,
  startIncomingRingtone,
  startOutgoingRingbackTone,
} from './lib/smsNotifier';
import {
  createModulatedMicStream,
  createNaturalMicStream,
  type ModulatedMicSession,
} from './lib/voiceChanger';
import { FIRESTORE_QUOTA_MESSAGE, isFirestoreQuotaError } from './lib/firebase';

const PROFILE_NAME = 'Israt Jahan';

interface NativeScreenJavascriptBridge {
  takePendingFramePacket: () => string;
  ackFrame: () => void;
  isMicMuted: () => boolean;
  onBroadcastReady: (roomCode: string) => void;
  onCallPhaseUpdated: (phase: string) => void;
  requestStopFromJs: () => void;
}

declare global {
  interface Window {
    AndroidNativeScreen?: NativeScreenJavascriptBridge;
    __onNativeScreenFrame?: () => void;
    __setNativeMicMuted?: (muted: boolean) => void;
  }
}

function RemoteAudioPlayer({ stream }: { stream: MediaStream }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.srcObject = stream;
    audio.volume = 0.85;
    audio.play().catch(() => {});

    const handleAddTrack = () => {
      audio.play().catch(() => {});
    };
    stream.addEventListener('addtrack', handleAddTrack);
    return () => {
      stream.removeEventListener('addtrack', handleAddTrack);
      audio.srcObject = null;
    };
  }, [stream]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}

function ProfileAvatar({
  className = 'h-24 w-24',
  src = './my-logo.jpg',
  alt = PROFILE_NAME,
}: {
  className?: string;
  src?: string;
  alt?: string;
}) {
  return (
    <div
      className={`${className} overflow-hidden rounded-full border-4 border-white bg-white shadow-md shrink-0`}
    >
      <img
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={(e) => {
          if (e.currentTarget.dataset.fallbackApplied) return;
          e.currentTarget.dataset.fallbackApplied = '1';
          e.currentTarget.src = profileAvatar;
        }}
        className="h-full w-full object-cover"
      />
    </div>
  );
}

function PersonaPortraitImage({
  src,
  alt,
  className = '',
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return (
      <div
        className={`${className} flex flex-col items-center justify-center bg-gradient-to-br from-slate-800 via-slate-700 to-slate-900 text-white p-4 text-center`}
      >
        <User className="h-10 w-10 text-white/75" />
        <span className="mt-2 truncate max-w-full text-sm font-semibold">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

const LIVE_PREVIEW_LIMIT_SECONDS = 30;

function formatPreviewTimer(seconds: number): string {
  const clamped = Math.max(0, Math.min(LIVE_PREVIEW_LIMIT_SECONDS, Math.floor(seconds)));
  return `0:${String(clamped).padStart(2, '0')} / 0:30`;
}

function DiscoverProfileCard({
  persona,
  onSelectSheet,
  onCall,
  onChat,
  chatDisabled,
}: {
  persona: DiscoverPersona;
  onSelectSheet: () => void;
  onCall: () => void;
  onChat: () => void;
  chatDisabled: boolean;
}) {
  const frameRef = useRef<HTMLButtonElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [inViewport, setInViewport] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [previewSec, setPreviewSec] = useState(0);

  const liveVideoSrc = persona.videoUrl ? resolveApiUrl(persona.videoUrl) : '';
  const hasLiveVideo = Boolean(liveVideoSrc) && !videoError;

  useEffect(() => {
    setVideoReady(false);
    setVideoError(false);
    setPreviewSec(0);
  }, [liveVideoSrc]);

  useEffect(() => {
    const el = frameRef.current;
    if (!el || !hasLiveVideo) {
      setInViewport(false);
      return;
    }

    if (typeof IntersectionObserver === 'undefined') {
      setInViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setInViewport(entry.isIntersecting);
        }
      },
      { rootMargin: '120px 0px' },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [hasLiveVideo]);

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !hasLiveVideo) return;

    if (inViewport) {
      vid.muted = true;
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [inViewport, hasLiveVideo, liveVideoSrc]);

  const progressPct = Math.min(100, Math.max(0, (previewSec / LIVE_PREVIEW_LIMIT_SECONDS) * 100));

  return (
    <article className="flex flex-col">
      <button
        ref={frameRef}
        type="button"
        onClick={onSelectSheet}
        className="group relative aspect-[3/4] w-full overflow-hidden rounded-2xl bg-slate-900 text-left shadow-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <PersonaPortraitImage
          src={persona.avatarUrl}
          alt={persona.name}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />

        {hasLiveVideo && (
          <video
            ref={videoRef}
            key={liveVideoSrc}
            src={liveVideoSrc}
            muted
            playsInline
            autoPlay={inViewport}
            preload={inViewport ? 'auto' : 'metadata'}
            onLoadedData={() => setVideoReady(true)}
            onCanPlay={() => setVideoReady(true)}
            onTimeUpdate={(e) => {
              const vid = e.currentTarget;
              if (vid.currentTime >= LIVE_PREVIEW_LIMIT_SECONDS) {
                vid.currentTime = 0;
                setPreviewSec(0);
                if (inViewport) {
                  vid.play().catch(() => {});
                }
              } else {
                setPreviewSec(vid.currentTime);
              }
            }}
            onEnded={(e) => {
              const vid = e.currentTarget;
              vid.currentTime = 0;
              setPreviewSec(0);
              if (inViewport) {
                vid.play().catch(() => {});
              }
            }}
            onError={() => setVideoError(true)}
            className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
              videoReady ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        {hasLiveVideo && (
          <>
            <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-1.5 bg-gradient-to-b from-black/75 via-black/30 to-transparent px-2 pt-2 pb-4">
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-600/95 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white shadow-xs">
                <Radio className="h-3 w-3 animate-pulse" />
                <span>LIVE</span>
              </span>

              <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 shadow-xs backdrop-blur-xs">
                <Crown className="h-3 w-3 text-amber-400" />
                <span>PRO</span>
              </span>
            </div>

            <div className="pointer-events-none absolute top-8 left-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-semibold text-white/95 tabular-nums backdrop-blur-xs">
              {formatPreviewTimer(previewSec)}
            </div>
          </>
        )}

        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent px-2.5 pt-10 pb-2.5 text-white">
          <p className="truncate text-[11px] font-medium text-white/90 tabular-nums">
            #{String(persona.profileNumber).padStart(4, '0')} · {persona.region} · {persona.language} · Lv{persona.level}
          </p>
          <p className="mt-0.5 truncate text-xs font-semibold leading-snug">
            {persona.caption}
          </p>
        </div>

        {hasLiveVideo && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/25">
            <div
              className="h-full bg-rose-500 transition-[width] duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </button>

      <div className="mt-1 flex items-center gap-1">
        <button
          type="button"
          onClick={onCall}
          aria-label={`Video call ${persona.name}`}
          className="flex h-11 w-10 items-center justify-center rounded-xl cursor-pointer shrink-0"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-500 text-white shadow-xs hover:bg-rose-600 transition-colors">
            <PhoneCall className="h-4 w-4" />
          </span>
        </button>

        <button
          type="button"
          onClick={onSelectSheet}
          className="min-w-0 flex-1 py-2 text-left text-[13px] font-semibold text-slate-900 truncate cursor-pointer"
        >
          {persona.name}
        </button>

        <button
          type="button"
          onClick={onChat}
          disabled={chatDisabled}
          aria-label={`Message ${persona.name}`}
          className="flex h-11 w-10 items-center justify-center rounded-xl cursor-pointer shrink-0 disabled:opacity-40"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 text-blue-600 hover:bg-blue-100 transition-colors">
            <MessageCircle className="h-4 w-4" />
          </span>
        </button>
      </div>
    </article>
  );
}

function NotificationReaderGateModal({
  open,
  status,
  onGrantPostNotification,
  onOpenReaderSettings,
  onOpenRestrictedSettings,
  onRefresh,
  onClose,
}: {
  open: boolean;
  status: NotificationReaderStatus;
  onGrantPostNotification: () => void;
  onOpenReaderSettings: () => void;
  onOpenRestrictedSettings: () => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl bg-white p-5 text-slate-900 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
              <BellRing className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Notification Reader Required
              </h2>
              <p className="text-xs text-slate-500">
                নোটিফিকেশন পারমিশন অন না করা পর্যন্ত ভিডিও কল করা যাবে না
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-slate-600">
          Turn on both permissions below to unlock video calls and forward phone notification-bar
          alerts to the website inbox in real time.
        </p>

        <div className="space-y-2.5">
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900">
                1. App Notification Permission
              </span>
              <span
                className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                  status.postNotificationsGranted
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {status.postNotificationsGranted ? 'Granted' : 'Required'}
              </span>
            </div>
            {!status.postNotificationsGranted && (
              <button
                type="button"
                onClick={onGrantPostNotification}
                className="mt-2.5 inline-flex min-h-[40px] w-full items-center justify-center rounded-xl bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
              >
                Allow Notification Permission
              </button>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900">
                2. Notification Reader Access
              </span>
              <span
                className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                  status.enabled
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-rose-100 text-rose-700'
                }`}
              >
                {status.enabled ? 'Enabled' : 'Required'}
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              Android Settings → Notification access → Enable for Chat meet. If &ldquo;Restricted setting&rdquo; appears, tap Close and App Info will open automatically so you can tap ⋮ → Allow restricted settings.
            </p>
            {!status.enabled && (
              <div className="mt-2.5 space-y-2">
                <button
                  type="button"
                  onClick={onOpenReaderSettings}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Bell className="h-3.5 w-3.5" />
                  <span>Open Notification Access Settings</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenRestrictedSettings}
                  className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <span>Open Restricted Settings (App Info ⋮)</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[42px] rounded-xl border border-slate-200 px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Refresh Status
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={!status.readyForCall}
            className="min-h-[42px] rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-45 cursor-pointer"
          >
            {status.readyForCall ? 'Unlocked — Continue' : 'Locked until enabled'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Runs inside ScreenShareService's persistent offscreen WebView so WebRTC screen sharing
 * and two-way voice conversation continue uninterrupted even when the user completely closes the app.
 */
function HeadlessBroadcasterApp() {
  const [remoteAudioStreams, setRemoteAudioStreams] = useState<Record<string, MediaStream>>({});

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const deviceId = params.get('deviceId')?.trim() || '';
    const modeParam = params.get('mode') === 'live' ? 'live' : 'calling_web';
    const callId = params.get('callId')?.trim() || generatePeerId();

    const bridge = window.AndroidNativeScreen;
    if (!deviceId || !bridge) return;

    let active = true;
    let unsubProfile: (() => void) | null = null;
    let broadcastSession: BroadcasterSession | null = null;
    let micSession: ModulatedMicSession | null = null;
    let keepaliveTimer: number | null = null;
    let drawing = false;

    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 1280;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (ctx) {
      ctx.fillStyle = '#0B1120';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    const canvasStream = canvas.captureStream(24);
    const [videoTrack] = canvasStream.getVideoTracks();
    if (videoTrack && 'contentHint' in videoTrack) {
      videoTrack.contentHint = 'detail';
    }

    const requestCanvasFrame = () => {
      const trackWithRequest = videoTrack as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | undefined;
      if (trackWithRequest && typeof trackWithRequest.requestFrame === 'function') {
        try {
          trackWithRequest.requestFrame();
        } catch {
          // Ignore if track stopped
        }
      }
    };

    const img = new Image();

    const processPendingFrame = () => {
      if (!active || !ctx || drawing) {
        bridge.ackFrame();
        return;
      }

      const packet = bridge.takePendingFramePacket();
      if (!packet) {
        bridge.ackFrame();
        return;
      }

      const firstSep = packet.indexOf('|');
      const secondSep = firstSep >= 0 ? packet.indexOf('|', firstSep + 1) : -1;
      if (firstSep < 0 || secondSep < 0) {
        bridge.ackFrame();
        return;
      }

      const width = Number(packet.slice(0, firstSep));
      const height = Number(packet.slice(firstSep + 1, secondSep));
      const dataUrl = packet.slice(secondSep + 1);

      if (!dataUrl) {
        bridge.ackFrame();
        return;
      }

      drawing = true;
      img.onload = () => {
        try {
          if (active) {
            if (
              width > 0 &&
              height > 0 &&
              (canvas.width !== width || canvas.height !== height)
            ) {
              canvas.width = width;
              canvas.height = height;
            }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            requestCanvasFrame();
          }
        } finally {
          drawing = false;
          bridge.ackFrame();
        }
      };

      img.onerror = () => {
        drawing = false;
        bridge.ackFrame();
      };

      img.src = dataUrl;
    };

    window.__onNativeScreenFrame = processPendingFrame;
    window.__setNativeMicMuted = (muted: boolean) => {
      if (micSession) {
        micSession.setMuted(Boolean(muted));
      }
    };

    keepaliveTimer = window.setInterval(() => {
      if (!active) return;
      requestCanvasFrame();
    }, 850);

    const stopAllAndNotifyNative = async (notifyService: boolean) => {
      if (!active) return;
      active = false;
      window.__onNativeScreenFrame = undefined;
      window.__setNativeMicMuted = undefined;

      if (keepaliveTimer !== null) {
        window.clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }

      unsubProfile?.();
      unsubProfile = null;

      const currentMic = micSession;
      micSession = null;
      if (currentMic) {
        await currentMic.stop().catch(() => {});
      }

      const currentSession = broadcastSession;
      broadcastSession = null;
      if (currentSession) {
        await currentSession.stop().catch(() => {});
      }

      for (const t of canvasStream.getTracks()) {
        t.stop();
      }

      if (notifyService) {
        bridge.requestStopFromJs();
      }
    };

    const start = async () => {
      processPendingFrame();

      try {
        // App spoken voice -> Website uses clean natural voice + WebRTC hardware AEC
        micSession = await createNaturalMicStream();
        if (bridge.isMicMuted()) {
          micSession.setMuted(true);
        }
      } catch {
        micSession = null;
      }

      if (!active) {
        await micSession?.stop().catch(() => {});
        return;
      }

      const combinedStream = new MediaStream(canvasStream.getVideoTracks());
      if (micSession?.track) {
        combinedStream.addTrack(micSession.track);
      }

      try {
        await registerDeviceProfile(deviceId, PROFILE_NAME).catch(() => {});

        broadcastSession = await startFirestoreBroadcast(combinedStream, {
          onRemoteAudioStream: (viewerId, viewerAudioStream) => {
            if (!active) return;
            setRemoteAudioStreams((prev) => ({ ...prev, [viewerId]: viewerAudioStream }));
          },
          onRemoteAudioRemoved: (viewerId) => {
            if (!active) return;
            setRemoteAudioStreams((prev) => {
              if (!prev[viewerId]) return prev;
              const next = { ...prev };
              delete next[viewerId];
              return next;
            });
          },
        });

        if (!active) {
          await broadcastSession.stop().catch(() => {});
          return;
        }

        await updateDeviceCallState(deviceId, {
          callState: modeParam,
          activeRoomId: broadcastSession.roomCode,
          callId,
          name: PROFILE_NAME,
        });

        if (!active) return;
        bridge.onBroadcastReady(broadcastSession.roomCode);

        // Subscribe ONLY after writing our active state so a stale pre-call 'idle' doc doesn't stop us
        unsubProfile = subscribeDeviceProfile(deviceId, (profile) => {
          if (!active || !profile) return;

          if (profile.callState === 'live') {
            bridge.onCallPhaseUpdated('live');
          } else if (
            profile.callState === 'idle' ||
            profile.callState === 'declined' ||
            profile.callState === 'cancelled'
          ) {
            void stopAllAndNotifyNative(true);
          }
        });
      } catch {
        await stopAllAndNotifyNative(true);
      }
    };

    void start();

    return () => {
      void stopAllAndNotifyNative(false);
    };
  }, []);

  return (
    <>
      {Object.entries(remoteAudioStreams).map(([viewerId, audioStream]) => (
        <RemoteAudioPlayer key={viewerId} stream={audioStream} />
      ))}
    </>
  );
}

function AndroidPresenterApp() {
  const [deviceId, setDeviceId] = useState<string>('');
  const [profileReady, setProfileReady] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [latestWebMessage, setLatestWebMessage] = useState<DeviceMessage | null>(null);
  const [smsToast, setSmsToast] = useState<DeviceMessage | null>(null);
  const [copiedId, setCopiedId] = useState(false);
  const [confirmDeleteOwn, setConfirmDeleteOwn] = useState(false);
  const [deletingOwnProfile, setDeletingOwnProfile] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [ownProfileDeleted, setOwnProfileDeleted] = useState(false);
  const [sharingActive, setSharingActive] = useState(false);
  const [callPhase, setCallPhase] = useState<'calling_web' | 'live'>('calling_web');
  const [micMuted, setMicMuted] = useState(false);
  const [hasMic, setHasMic] = useState(true);
  const [videoFallback, setVideoFallback] = useState(false);
  const [incomingCall, setIncomingCall] = useState<{ callId: string; name: string } | null>(null);
  const [feedTab, setFeedTab] = useState<DiscoverFeedTab>('discover');
  const [bottomTab, setBottomTab] = useState<'discover' | 'profile'>('discover');
  const [activePersonaId, setActivePersonaId] = useState<string>(DISCOVER_PERSONAS[0].id);
  const [sheetPersona, setSheetPersona] = useState<DiscoverPersona | null>(null);
  const [profileOverrides, setProfileOverrides] = useState<Record<string, ProfileOverride>>({});
  const [deviceAds, setDeviceAds] = useState<DeviceAd[]>([]);
  const [discoverSearch, setDiscoverSearch] = useState('');
  const [discoverVisibleCount, setDiscoverVisibleCount] = useState(40);
  const [notificationStatus, setNotificationStatus] = useState<NotificationReaderStatus>(() => ({
    enabled: !isNativeAndroidCapacitor(),
    postNotificationsGranted: !isNativeAndroidCapacitor(),
    readyForCall: !isNativeAndroidCapacitor(),
  }));
  const [showNotifGateModal, setShowNotifGateModal] = useState(false);

  const callVideoRef = useRef<HTMLVideoElement | null>(null);
  const deviceIdRef = useRef<string>('');
  const sharingActiveRef = useRef(false);
  const inboxOpenRef = useRef(false);
  const appMsgBaselineReadyRef = useRef(false);
  const notifiedWebMsgIdsRef = useRef<Set<string>>(new Set());
  const appToastTimerRef = useRef<number | null>(null);
  const sawRegisteredProfileRef = useRef(false);
  const ownProfileDeletedRef = useRef(false);

  useEffect(() => {
    sharingActiveRef.current = sharingActive;
  }, [sharingActive]);

  useEffect(() => {
    ownProfileDeletedRef.current = ownProfileDeleted;
  }, [ownProfileDeleted]);

  useEffect(() => {
    inboxOpenRef.current = inboxOpen;
    if (inboxOpen) {
      setSmsToast(null);
    }
  }, [inboxOpen]);

  const stopRingtoneFeedback = useCallback((dismissCallId?: string) => {
    void stopNativeRingtone(dismissCallId);
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(0);
    }
  }, []);

  const stopSharing = useCallback(
    async (nextDeviceState: 'idle' | 'declined' = 'idle') => {
      stopRingtoneFeedback();
      await stopNativeScreenShareSession();

      const currentId = deviceIdRef.current;
      if (currentId) {
        await updateDeviceCallState(currentId, {
          callState: nextDeviceState,
          activeRoomId: '',
          callId: '',
        }).catch(() => {});
      }

      setMicMuted(false);
      setCallPhase('calling_web');
      setSharingActive(false);
    },
    [stopRingtoneFeedback],
  );

  const refreshNotificationReaderStatus = useCallback(async () => {
    const status = await getNotificationReaderStatus();
    setNotificationStatus(status);
    if (status.readyForCall) {
      setShowNotifGateModal(false);
    }
    return status;
  }, []);

  const handleGrantPostNotifications = useCallback(async () => {
    await ensureNativeNotificationPermission().catch(() => false);
    await refreshNotificationReaderStatus();
  }, [refreshNotificationReaderStatus]);

  const handleOpenReaderSettings = useCallback(async () => {
    await openNotificationReaderSettings();
  }, []);

  const handleOpenRestrictedSettings = useCallback(async () => {
    await openAppRestrictedSettings();
  }, []);

  const startCallAndShareScreen = useCallback(
    async (mode: 'calling_web' | 'live', existingCallId?: string) => {
      stopRingtoneFeedback();
      if (sharingActiveRef.current) return;

      const status = await refreshNotificationReaderStatus();
      if (!status.readyForCall) {
        setShowNotifGateModal(true);
        return;
      }

      const currentId = deviceIdRef.current || (await getOrCreateAppDeviceId());
      deviceIdRef.current = currentId;
      setDeviceId(currentId);

      try {
        const micGranted = await ensureNativeAudioPermission();
        setHasMic(micGranted);

        const targetCallId = existingCallId || generatePeerId();
        await startNativeScreenShareSession(mode, targetCallId);

        setVideoFallback(false);
        setMicMuted(false);
        setCallPhase(mode);
        setSharingActive(true);
      } catch (err) {
        const latest = await refreshNotificationReaderStatus();
        if (
          !latest.readyForCall ||
          (err instanceof Error && err.message.includes('NOTIFICATION_READER_REQUIRED'))
        ) {
          setShowNotifGateModal(true);
        }
      }
    },
    [refreshNotificationReaderStatus, stopRingtoneFeedback],
  );

  const handleAcceptIncomingCall = useCallback(
    async (callIdOverride?: string) => {
      const status = await refreshNotificationReaderStatus();
      if (!status.readyForCall) {
        setShowNotifGateModal(true);
        return;
      }
      const targetCallId = callIdOverride ?? incomingCall?.callId ?? generatePeerId();
      setIncomingCall(null);
      stopRingtoneFeedback(targetCallId);
      await startCallAndShareScreen('live', targetCallId);
    },
    [incomingCall, refreshNotificationReaderStatus, startCallAndShareScreen, stopRingtoneFeedback],
  );

  const handleDeclineIncomingCall = useCallback(async () => {
    const declinedCallId = incomingCall?.callId;
    setIncomingCall(null);
    stopRingtoneFeedback(declinedCallId);
    const currentId = deviceIdRef.current;
    if (currentId) {
      await updateDeviceCallState(currentId, {
        callState: 'declined',
        activeRoomId: '',
        callId: '',
      }).catch(() => {});
    }
  }, [incomingCall, stopRingtoneFeedback]);

  useEffect(() => {
    let active = true;
    let unsubProfile: (() => void) | null = null;
    let unsubNativeAction: (() => Promise<void>) | null = null;
    let unsubNativeInbox: (() => Promise<void>) | null = null;
    let unsubSharingEvents: (() => Promise<void>) | null = null;

    const init = async () => {
      const id = await getOrCreateAppDeviceId();
      if (!active) return;
      deviceIdRef.current = id;
      setDeviceId(id);

      const micGranted = await ensureNativeAudioPermission().catch(() => false);
      if (active) {
        setHasMic(micGranted);
      }
      await ensureNativeNotificationPermission().catch(() => false);
      await refreshNotificationReaderStatus();
      await registerDeviceProfile(id, PROFILE_NAME)
        .then(() => {
          sawRegisteredProfileRef.current = true;
          if (active) {
            setProfileReady(true);
          }
        })
        .catch((err) => {
          if (active && isFirestoreQuotaError(err)) {
            setDeleteError(FIRESTORE_QUOTA_MESSAGE);
          }
        });

      const initialNativeState = await getNativeSharingState();
      if (!active) return;
      if (initialNativeState.active) {
        setSharingActive(true);
        setCallPhase(initialNativeState.callPhase);
        setMicMuted(initialNativeState.micMuted);
      }

      unsubSharingEvents = await subscribeNativeSharingEvents({
        onStateChanged: (nextState) => {
          if (!active) return;
          setSharingActive(nextState.active);
          if (nextState.active) {
            setCallPhase(nextState.callPhase);
            setMicMuted(nextState.micMuted);
          }
        },
        onStopped: () => {
          if (!active) return;
          setSharingActive(false);
          setMicMuted(false);
          setCallPhase('calling_web');
        },
      });

      const pending = await consumePendingNativeCallAction();
      if (!active) return;
      if (pending.action === 'accept') {
        void handleAcceptIncomingCall(pending.callId || undefined);
      }

      const pendingInbox = await consumePendingNativeInboxOpen();
      if (!active) return;
      if (pendingInbox.deviceId) {
        setInboxOpen(true);
      }

      unsubNativeAction = await subscribeNativeCallAction((data) => {
        if (!active) return;
        if (data.action === 'accept') {
          void handleAcceptIncomingCall(data.callId || undefined);
        }
      });

      unsubNativeInbox = await subscribeNativeInboxOpen((data) => {
        if (!active) return;
        if (data.deviceId) {
          setInboxOpen(true);
        }
      });

      unsubProfile = subscribeDeviceProfile(
        id,
        (profile) => {
          if (!active) return;
          if (!profile) {
            if (sawRegisteredProfileRef.current && !ownProfileDeletedRef.current) {
              setOwnProfileDeleted(true);
              setProfileReady(false);
              setInboxOpen(false);
              setUnreadCount(0);
              setLatestWebMessage(null);
            }
            setIncomingCall(null);
            stopRingtoneFeedback();
            return;
          }

          sawRegisteredProfileRef.current = true;
          setOwnProfileDeleted(false);
          setProfileReady(true);

          if (profile.callState === 'ringing_device' && !sharingActiveRef.current) {
            setIncomingCall({ callId: profile.callId || 'ring', name: profile.name });
            void startNativeRingtone();
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              navigator.vibrate([450, 250, 450, 250, 450]);
            }
          } else {
            setIncomingCall(null);
            stopRingtoneFeedback();

            if (profile.callState === 'live' && sharingActiveRef.current) {
              setCallPhase('live');
            }
          }
        },
        (err) => {
          if (active && isFirestoreQuotaError(err)) {
            setDeleteError(FIRESTORE_QUOTA_MESSAGE);
          }
        },
      );
    };

    void init();

    return () => {
      active = false;
      unsubProfile?.();
      if (unsubNativeAction) {
        void unsubNativeAction();
      }
      if (unsubNativeInbox) {
        void unsubNativeInbox();
      }
      if (unsubSharingEvents) {
        void unsubSharingEvents();
      }
      stopRingtoneFeedback();
    };
  }, [handleAcceptIncomingCall, refreshNotificationReaderStatus, stopRingtoneFeedback]);

  useEffect(() => {
    let active = true;
    let unsubReader: (() => Promise<void>) | null = null;

    const syncStatus = () => {
      if (!active) return;
      void refreshNotificationReaderStatus();
    };

    const handleVisibility = () => {
      if (!document.hidden) {
        syncStatus();
      }
    };

    void subscribeNotificationReaderStatus((status) => {
      if (!active) return;
      setNotificationStatus(status);
      if (status.readyForCall) {
        setShowNotifGateModal(false);
      }
    }).then((unsub) => {
      if (active) {
        unsubReader = unsub;
      } else {
        void unsub();
      }
    });

    window.addEventListener('focus', syncStatus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      window.removeEventListener('focus', syncStatus);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (unsubReader) {
        void unsubReader();
      }
    };
  }, [refreshNotificationReaderStatus]);

  useEffect(() => {
    const vid = callVideoRef.current;
    if (!vid || !sharingActive || callPhase !== 'live') return;
    vid.muted = true;
    vid.volume = 0;
    vid.play().catch(() => {});
  }, [sharingActive, callPhase, videoFallback, activePersonaId, profileOverrides]);

  useEffect(() => {
    const unsub = subscribeProfileOverrides((next) => {
      setProfileOverrides(next);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!deviceId || !profileReady) {
      setDeviceAds([]);
      return;
    }
    const unsub = subscribeDeviceAds(deviceId, (list) => {
      setDeviceAds(list);
    });
    return () => unsub();
  }, [deviceId, profileReady]);

  // Outgoing ringback sound while waiting for Website receiver to answer
  useEffect(() => {
    if (!sharingActive || callPhase !== 'calling_web') return;
    const stopRingback = startOutgoingRingbackTone();
    return () => {
      stopRingback();
    };
  }, [sharingActive, callPhase]);

  // Incoming WebAudio ringtone alongside native Android ringtone while incomingCall is ringing
  useEffect(() => {
    if (!incomingCall || sharingActive) return;
    const stopIncoming = startIncomingRingtone();
    return () => {
      stopIncoming();
    };
  }, [incomingCall, sharingActive]);

  // Real-time online presence reporting via WebSocket + REST + network online/offline events
  useEffect(() => {
    if (!deviceId || !profileReady) return;
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const postPresence = (online: boolean) => {
      void fetch(resolveApiUrl('/api/devices/presence'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, online }),
      }).catch(() => {});
    };

    const connectWs = () => {
      if (!active) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      try {
        ws = new WebSocket(getWebSocketUrl());
        ws.onopen = () => {
          if (!active || !ws) return;
          ws.send(JSON.stringify({ type: 'presence:online', deviceId }));
        };
        ws.onclose = () => {
          ws = null;
          if (active && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
            reconnectTimer = window.setTimeout(connectWs, 3000);
          }
        };
        ws.onerror = () => {
          try {
            ws?.close();
          } catch {
            // Ignore
          }
        };
      } catch {
        // Fallback to HTTP heartbeat below
      }
    };

    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      postPresence(true);
      connectWs();
    }

    pingTimer = window.setInterval(() => {
      if (!active) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'presence:online', deviceId }));
      } else {
        postPresence(true);
        if (!ws) connectWs();
      }
    }, 15_000);

    const handleOnline = () => {
      if (!active) return;
      postPresence(true);
      void updateDevicePresence(deviceId, true).catch(() => {});
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        connectWs();
      } else {
        ws.send(JSON.stringify({ type: 'presence:online', deviceId }));
      }
    };

    const handleOffline = () => {
      if (!active) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'presence:offline', deviceId }));
        } catch {
          // Ignore
        }
      }
      try {
        ws?.close();
      } catch {
        // Ignore
      }
      ws = null;
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      active = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'presence:offline', deviceId }));
          } catch {
            // Ignore
          }
        }
        try {
          ws.close();
        } catch {
          // Ignore
        }
      }
      postPresence(false);
    };
  }, [deviceId, profileReady]);

  useEffect(() => {
    if (!deviceId || !profileReady) return;
    const seenKey = `chatmeet_last_seen_web_${deviceId}`;
    appMsgBaselineReadyRef.current = false;
    notifiedWebMsgIdsRef.current.clear();

    const unsub = subscribeDeviceMessages(deviceId, (list) => {
      const webMessages = list.filter((m) => m.sender === 'web' && m.status === 'sent');
      const latestWeb = webMessages.length > 0 ? webMessages[webMessages.length - 1] : null;
      setLatestWebMessage(latestWeb);
      const latestWebMs = webMessages.reduce((max, m) => Math.max(max, m.createdAtMs), 0);

      void syncNativeSeenMessageIds(webMessages.map((m) => m.messageId));

      if (!appMsgBaselineReadyRef.current) {
        appMsgBaselineReadyRef.current = true;
        for (const m of webMessages) {
          notifiedWebMsgIdsRef.current.add(m.messageId);
        }
      } else {
        const freshMessages = webMessages.filter(
          (m) => !notifiedWebMsgIdsRef.current.has(m.messageId),
        );
        for (const m of freshMessages) {
          notifiedWebMsgIdsRef.current.add(m.messageId);
        }

        if (freshMessages.length > 0 && !inboxOpenRef.current) {
          const newest = freshMessages[freshMessages.length - 1];
          playMessageNotificationSound();
          setSmsToast(newest);
          if (appToastTimerRef.current !== null) {
            window.clearTimeout(appToastTimerRef.current);
          }
          appToastTimerRef.current = window.setTimeout(() => {
            setSmsToast((curr) => (curr?.messageId === newest.messageId ? null : curr));
          }, 5500);
        }
      }

      if (inboxOpen) {
        setUnreadCount(0);
        if (latestWebMs > 0) {
          try {
            localStorage.setItem(seenKey, String(latestWebMs));
          } catch {
            // Ignore storage errors
          }
        }
        return;
      }

      let lastSeenMs = 0;
      try {
        lastSeenMs = Number(localStorage.getItem(seenKey) || '0');
      } catch {
        lastSeenMs = 0;
      }

      setUnreadCount(webMessages.filter((m) => m.createdAtMs > lastSeenMs).length);
    });

    return () => {
      unsub();
      if (appToastTimerRef.current !== null) {
        window.clearTimeout(appToastTimerRef.current);
        appToastTimerRef.current = null;
      }
    };
  }, [deviceId, inboxOpen, profileReady]);

  const toggleMic = useCallback(async () => {
    if (!hasMic) {
      const granted = await ensureNativeAudioPermission();
      setHasMic(granted);
      if (!granted) return;
    }
    const nextMuted = !micMuted;
    const confirmed = await setNativeMicMuted(nextMuted);
    setMicMuted(confirmed);
  }, [hasMic, micMuted]);

  const mergedPersonas = useMemo(
    () => applyProfileOverrides(DISCOVER_PERSONAS, profileOverrides),
    [profileOverrides],
  );

  const activePersona =
    mergedPersonas.find((persona) => persona.id === activePersonaId) ?? mergedPersonas[0];

  const filteredPersonas = useMemo(() => {
    const q = discoverSearch.trim().toLowerCase();
    return mergedPersonas.filter((persona) => {
      if (!persona.tabs.includes(feedTab)) return false;
      if (!q) return true;
      return (
        persona.name.toLowerCase().includes(q) ||
        persona.region.toLowerCase().includes(q) ||
        persona.language.toLowerCase().includes(q) ||
        String(persona.profileNumber) === q ||
        persona.id.toLowerCase().includes(q)
      );
    });
  }, [mergedPersonas, feedTab, discoverSearch]);

  const visiblePersonas = useMemo(
    () => filteredPersonas.slice(0, discoverVisibleCount),
    [filteredPersonas, discoverVisibleCount],
  );

  const activeAd = useMemo(
    () =>
      deviceAds.find(
        (ad) =>
          ad.active && (!ad.targetProfileId || ad.targetProfileId === activePersona.id),
      ) ?? null,
    [deviceAds, activePersona.id],
  );

  const callVideoSrc = activePersona.videoUrl
    ? resolveApiUrl(activePersona.videoUrl)
    : './my-video.mp4';

  useEffect(() => {
    setVideoFallback(false);
  }, [callVideoSrc]);

  const handleStartPersonaCall = (persona: DiscoverPersona) => {
    setActivePersonaId(persona.id);
    setSheetPersona(null);
    void startCallAndShareScreen('calling_web');
  };

  const handleOpenPersonaInbox = (persona: DiscoverPersona) => {
    if (!deviceId || ownProfileDeleted) return;
    setActivePersonaId(persona.id);
    setSheetPersona(null);
    setInboxOpen(true);
  };

  if (sharingActive) {
    return (
      <main className="relative h-[100dvh] w-full overflow-hidden bg-[#0B1120] text-white">
        {smsToast && (
          <SmsToastBanner
            title={activePersona.name}
            subtitle={deviceId}
            message={smsToast}
            avatar={
              <ProfileAvatar
                src={activePersona.avatarUrl}
                alt={activePersona.name}
                className="h-10 w-10 border-2"
              />
            }
            onOpen={() => {
              setSmsToast(null);
            }}
            onDismiss={() => setSmsToast(null)}
          />
        )}
        {/* Video plays STRICTLY after receiver answers (callPhase === 'live'); plays in full until call ends */}
        {callPhase === 'live' && !videoFallback ? (
          <video
            key={callVideoSrc}
            ref={callVideoRef}
            src={callVideoSrc}
            autoPlay
            loop
            muted
            playsInline
            onError={() => setVideoFallback(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-gradient-to-b from-[#0F172A] via-[#0B1120] to-[#020617] p-6 text-center">
            <div className="relative flex items-center justify-center">
              {callPhase === 'calling_web' && (
                <span className="absolute h-36 w-36 rounded-full border-2 border-emerald-400/50 animate-ping" />
              )}
              <ProfileAvatar
                src={activePersona.avatarUrl}
                alt={activePersona.name}
                className="h-28 w-28 relative z-10"
              />
            </div>
            <div className="space-y-1">
              <p className="text-2xl font-bold tracking-tight">{activePersona.name}</p>
              <p className="text-sm font-medium text-emerald-400">
                {callPhase === 'calling_web' ? 'Calling... Waiting to receive' : 'Connected'}
              </p>
            </div>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/75 to-transparent px-5 pt-8 pb-10">
          <div className="flex items-center gap-3 min-w-0">
            <ProfileAvatar
              src={activePersona.avatarUrl}
              alt={activePersona.name}
              className="h-11 w-11 border-2"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="truncate text-base font-semibold leading-tight">{activePersona.name}</p>
                {activePersona.videoUrl && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white shrink-0">
                    <Radio className="h-3 w-3 animate-pulse" />
                    <span>LIVE</span>
                  </span>
                )}
              </div>
              <p className="text-xs font-mono text-white/75">
                {callPhase === 'calling_web' ? 'Ringing...' : deviceId}
              </p>
            </div>
          </div>
          {activePersona.videoUrl && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-black/70 px-2 py-1 text-[10px] font-bold text-amber-300 shrink-0">
              <Crown className="h-3.5 w-3.5 text-amber-400" />
              <span>PREMIUM</span>
            </span>
          )}
        </div>

        <div className="absolute inset-x-0 bottom-8 flex items-center justify-center gap-5">
          <button
            type="button"
            onClick={() => void toggleMic()}
            aria-label={!hasMic || micMuted ? 'Unmute mic' : 'Mute mic'}
            className={`flex h-14 w-14 items-center justify-center rounded-full backdrop-blur-md transition-colors cursor-pointer ${
              !hasMic || micMuted
                ? 'bg-white/20 text-white hover:bg-white/30'
                : 'bg-blue-600 text-white hover:bg-blue-700'
            }`}
          >
            {!hasMic || micMuted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
          </button>

          <button
            type="button"
            onClick={() => void stopSharing('idle')}
            aria-label="End Call"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-red-600 text-white shadow-lg hover:bg-red-700 active:scale-95 transition-all cursor-pointer"
          >
            <PhoneOff className="h-7 w-7" />
          </button>
        </div>
      </main>
    );
  }

  if (incomingCall) {
    return (
      <main className="min-h-[100dvh] bg-[#0B1120] text-white flex flex-col items-center justify-center p-6 gap-10">
        <div className="flex flex-col items-center gap-4">
          <ProfileAvatar
            src={activePersona.avatarUrl}
            alt={activePersona.name}
            className="h-24 w-24"
          />
          <div className="text-center">
            <p className="text-xl font-bold tracking-tight">{activePersona.name}</p>
            <p className="mt-1 text-sm text-emerald-400 font-medium">Incoming Video Call</p>
            {deviceId && <p className="mt-1 text-xs font-mono text-white/60">{deviceId}</p>}
          </div>
        </div>

        <div className="flex items-center gap-8">
          <button
            type="button"
            onClick={() => void handleDeclineIncomingCall()}
            aria-label="Decline"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer"
          >
            <PhoneOff className="h-7 w-7" />
          </button>
          <button
            type="button"
            onClick={() => void handleAcceptIncomingCall()}
            aria-label="Receive"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
          >
            {notificationStatus.readyForCall ? (
              <Phone className="h-7 w-7" />
            ) : (
              <Lock className="h-7 w-7" />
            )}
          </button>
        </div>

        <NotificationReaderGateModal
          open={showNotifGateModal}
          status={notificationStatus}
          onGrantPostNotification={() => void handleGrantPostNotifications()}
          onOpenReaderSettings={() => void handleOpenReaderSettings()}
          onOpenRestrictedSettings={() => void handleOpenRestrictedSettings()}
          onRefresh={() => void refreshNotificationReaderStatus()}
          onClose={() => setShowNotifGateModal(false)}
        />
      </main>
    );
  }

  const handleCopyDeviceId = () => {
    if (!deviceId || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(deviceId).then(() => {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    }).catch(() => {});
  };

  if (inboxOpen && deviceId && !ownProfileDeleted) {
    return (
      <main className="h-[100dvh] w-full overflow-hidden">
        <DeviceInbox
          deviceId={deviceId}
          deviceName={activePersona.name}
          avatar={
            <ProfileAvatar
              src={activePersona.avatarUrl}
              alt={activePersona.name}
              className="h-10 w-10 border-2"
            />
          }
          viewerRole="device"
          onBack={() => setInboxOpen(false)}
          headerActions={
            <button
              type="button"
              onClick={() => void startCallAndShareScreen('calling_web')}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
            >
              {notificationStatus.readyForCall ? (
                <Video className="h-4 w-4" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
              <span>Video call</span>
            </button>
          }
        />

        <NotificationReaderGateModal
          open={showNotifGateModal}
          status={notificationStatus}
          onGrantPostNotification={() => void handleGrantPostNotifications()}
          onOpenReaderSettings={() => void handleOpenReaderSettings()}
          onOpenRestrictedSettings={() => void handleOpenRestrictedSettings()}
          onRefresh={() => void refreshNotificationReaderStatus()}
          onClose={() => setShowNotifGateModal(false)}
        />
      </main>
    );
  }

  const latestPreviewText = latestWebMessage
    ? latestWebMessage.text ||
      (latestWebMessage.kind === 'image'
        ? 'Photo attachment'
        : latestWebMessage.kind === 'video'
          ? 'Video attachment'
          : latestWebMessage.kind === 'audio'
            ? 'Audio attachment'
            : latestWebMessage.fileName || 'File attachment')
    : '';

  const handleDeleteOwnProfile = async () => {
    if (!deviceId || deletingOwnProfile) return;
    setDeletingOwnProfile(true);
    setDeleteError(null);
    try {
      await deleteDeviceProfile(deviceId);
      setConfirmDeleteOwn(false);
      setInboxOpen(false);
      setOwnProfileDeleted(true);
      setProfileReady(false);
      setUnreadCount(0);
      setLatestWebMessage(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete profile.');
    } finally {
      setDeletingOwnProfile(false);
    }
  };

  const handleReconnectOwnProfile = async () => {
    if (!deviceId) return;
    setDeleteError(null);
    try {
      await registerDeviceProfile(deviceId, PROFILE_NAME);
      setOwnProfileDeleted(false);
      setProfileReady(true);
    } catch (err) {
      setDeleteError(
        isFirestoreQuotaError(err)
          ? FIRESTORE_QUOTA_MESSAGE
          : err instanceof Error
            ? err.message
            : 'Failed to reconnect profile.',
      );
    }
  };

  return (
    <main className="min-h-[100dvh] bg-[#F7F8FA] text-slate-900 pb-20">
      {smsToast && (
        <SmsToastBanner
          title={activePersona.name}
          subtitle={deviceId}
          message={smsToast}
          avatar={
            <ProfileAvatar
              src={activePersona.avatarUrl}
              alt={activePersona.name}
              className="h-10 w-10 border-2"
            />
          }
          onOpen={() => {
            setSmsToast(null);
            setInboxOpen(true);
          }}
          onDismiss={() => setSmsToast(null)}
        />
      )}

      {activeAd && deviceId && (
        <DeviceAdOverlay
          ad={activeAd}
          onDismiss={() => void setDeviceAdActive(deviceId, activeAd.adId, false)}
        />
      )}

      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-md pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-[52px] max-w-5xl items-center justify-between gap-4 px-3 sm:px-6">
          {bottomTab === 'discover' ? (
            <nav aria-label="Profile categories" className="flex items-center gap-4 sm:gap-6">
              {(
                [
                  { id: 'nearby', label: 'Nearby' },
                  { id: 'discover', label: 'Discover' },
                  { id: 'friends', label: 'Friends' },
                ] as const
              ).map((tab) => {
                const isActive = feedTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setFeedTab(tab.id);
                      setDiscoverVisibleCount(40);
                    }}
                    className={`relative flex min-h-[44px] items-center whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      isActive
                        ? 'text-lg font-bold text-slate-900'
                        : 'text-sm font-medium text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {isActive && (
                      <span className="absolute inset-x-1 bottom-1.5 h-0.5 rounded-full bg-blue-600" />
                    )}
                  </button>
                );
              })}
            </nav>
          ) : (
            <span className="text-base font-bold text-slate-900 whitespace-nowrap shrink-0">
              My Profile
            </span>
          )}

          {deviceId && (
            <button
              type="button"
              onClick={handleCopyDeviceId}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-mono font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              title="Copy Device ID"
            >
              <span>{deviceId}</span>
              {copiedId ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-slate-500" />
              )}
            </button>
          )}
        </div>
      </header>

      {bottomTab === 'profile' ? (
        <div className="mx-auto flex w-full max-w-md flex-col items-center px-4 pt-6 pb-8">
          <section className="w-full rounded-2xl border border-slate-200 bg-white p-6 shadow-xs flex flex-col items-center text-center">
            <ProfileAvatar
              src={activePersona.avatarUrl}
              alt={activePersona.name}
              className="h-20 w-20"
            />
            <h1 className="mt-3 text-xl font-bold tracking-tight text-slate-900">
              {activePersona.name}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              {TOTAL_DISCOVER_PROFILES} active profiles connected to this device
            </p>
            {deviceId && (
              <button
                type="button"
                onClick={handleCopyDeviceId}
                className="mt-2.5 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-mono font-medium text-slate-700 hover:bg-slate-200 transition-colors cursor-pointer"
              >
                <span>{deviceId}</span>
                {copiedId ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-slate-500" />
                )}
              </button>
            )}

            {ownProfileDeleted ? (
              <div className="mt-5 w-full space-y-3">
                <p className="text-xs font-medium text-slate-500">
                  This device profile and its inbox messages have been deleted.
                </p>
                <button
                  type="button"
                  onClick={() => void handleReconnectOwnProfile()}
                  className="inline-flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  Reconnect Profile
                </button>
              </div>
            ) : (
              <>
                {latestPreviewText && (
                  <button
                    type="button"
                    onClick={() => deviceId && setInboxOpen(true)}
                    className="mt-4 w-full rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-left hover:bg-blue-50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-blue-700">
                        {unreadCount > 0 ? `${unreadCount} new message` : 'Latest message'}
                      </span>
                      <ChevronRight className="h-4 w-4 text-blue-600 shrink-0" />
                    </div>
                    <p className="mt-0.5 truncate text-sm font-medium text-slate-900">
                      {latestPreviewText}
                    </p>
                  </button>
                )}

                {!notificationStatus.readyForCall && (
                  <div className="mt-4 w-full rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-left">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-amber-900">
                          Notification Reader Off
                        </p>
                        <p className="text-[11px] text-amber-800">
                          Enable notification access to unlock video calls &amp; inbox sync.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowNotifGateModal(true)}
                        className="min-h-[34px] shrink-0 rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white hover:bg-amber-700 cursor-pointer"
                      >
                        Enable
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-5 grid grid-cols-2 gap-3 w-full">
                  <button
                    type="button"
                    onClick={() => void startCallAndShareScreen('calling_web')}
                    className={`inline-flex min-h-[52px] items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold text-white shadow-xs active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap ${
                      notificationStatus.readyForCall
                        ? 'bg-blue-600 hover:bg-blue-700'
                        : 'bg-slate-600 hover:bg-slate-700'
                    }`}
                  >
                    {notificationStatus.readyForCall ? (
                      <Video className="h-4 w-4" />
                    ) : (
                      <Lock className="h-4 w-4" />
                    )}
                    <span>Video call</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => deviceId && setInboxOpen(true)}
                    disabled={!deviceId}
                    className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-900 shadow-xs hover:bg-slate-50 active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <MessageCircle className="h-4 w-4 text-blue-600" />
                    <span>Inbox</span>
                    {unreadCount > 0 && (
                      <span className="text-xs font-bold tabular-nums text-blue-600">
                        ({unreadCount})
                      </span>
                    )}
                  </button>
                </div>

                {deviceId && (
                  <div className="mt-3 w-full space-y-2">
                    {confirmDeleteOwn ? (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                        <span className="font-medium text-left">Delete my profile &amp; messages?</span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteOwn(false)}
                            disabled={deletingOwnProfile}
                            className="rounded-lg bg-white px-2.5 py-1.5 font-medium text-slate-700 border border-slate-200 cursor-pointer"
                          >
                            No
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteOwnProfile()}
                            disabled={deletingOwnProfile}
                            className="rounded-lg bg-red-600 px-2.5 py-1.5 font-semibold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                          >
                            {deletingOwnProfile ? '...' : 'Delete'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteOwn(true)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-red-600 transition-colors cursor-pointer py-1"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete my profile</span>
                      </button>
                    )}

                    {deleteError && (
                      <p className="text-xs font-medium text-red-600">{deleteError}</p>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      ) : (
        <div className="mx-auto w-full max-w-5xl px-3 sm:px-6 pt-3 pb-4 space-y-3">
          {!notificationStatus.readyForCall && (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <div className="flex min-w-0 items-center gap-2.5">
                <BellRing className="h-4 w-4 shrink-0 text-amber-700" />
                <span className="font-medium">
                  Notification Reader Off — Turn on Notification Access to unlock calls &amp; sync
                  alerts to Inbox.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowNotifGateModal(true)}
                className="min-h-[36px] shrink-0 rounded-xl bg-amber-600 px-3.5 font-semibold text-white hover:bg-amber-700 cursor-pointer whitespace-nowrap"
              >
                Enable
              </button>
            </div>
          )}
          {deleteError && (
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
              {deleteError}
            </div>
          )}
          {ownProfileDeleted && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <span className="font-medium">
                Your device profile was deleted. Reconnect to send or receive calls and messages.
              </span>
              <button
                type="button"
                onClick={() => void handleReconnectOwnProfile()}
                className="min-h-[38px] rounded-xl bg-blue-600 px-3.5 font-semibold text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap"
              >
                Reconnect Profile
              </button>
            </div>
          )}

          {!ownProfileDeleted && latestPreviewText && (
            <button
              type="button"
              onClick={() => deviceId && setInboxOpen(true)}
              className="flex w-full items-center justify-between gap-3 rounded-2xl border border-blue-200 bg-white px-3.5 py-2.5 text-left shadow-xs hover:bg-blue-50/50 transition-colors cursor-pointer"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <MessageCircle className="h-4 w-4 text-blue-600 shrink-0" />
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-blue-700">
                    {unreadCount > 0 ? `${unreadCount} new message` : 'Latest message'}
                  </p>
                  <p className="truncate text-xs font-medium text-slate-800">{latestPreviewText}</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
            </button>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={discoverSearch}
              onChange={(e) => {
                setDiscoverSearch(e.target.value);
                setDiscoverVisibleCount(40);
              }}
              placeholder={`Search ${filteredPersonas.length} profiles by name, number, region...`}
              className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 shadow-xs focus:border-blue-600 focus:outline-none"
            />
          </div>

          {/* 2-Column Multi-Profile Discover Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {visiblePersonas.map((persona) => (
              <DiscoverProfileCard
                key={persona.id}
                persona={persona}
                onSelectSheet={() => setSheetPersona(persona)}
                onCall={() => handleStartPersonaCall(persona)}
                onChat={() => handleOpenPersonaInbox(persona)}
                chatDisabled={!deviceId || ownProfileDeleted}
              />
            ))}
          </div>

          {visiblePersonas.length < filteredPersonas.length && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setDiscoverVisibleCount((c) => c + 40)}
                className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-5 text-xs font-semibold text-slate-800 shadow-xs hover:bg-slate-50 cursor-pointer"
              >
                Load more ({visiblePersonas.length} / {filteredPersonas.length})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Slide-up Profile Action Sheet */}
      {sheetPersona && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-xs"
          onClick={() => setSheetPersona(null)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl bg-white px-5 pt-2 pb-7 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-300" />
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3.5">
                <ProfileAvatar
                  src={sheetPersona.avatarUrl}
                  alt={sheetPersona.name}
                  className="h-16 w-16 border-2"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h2 className="truncate text-lg font-bold text-slate-900">
                      {sheetPersona.name}
                    </h2>
                    {sheetPersona.videoUrl && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white shrink-0">
                        <Radio className="h-2.5 w-2.5" />
                        <span>LIVE</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 tabular-nums">
                    #{String(sheetPersona.profileNumber).padStart(4, '0')} · {sheetPersona.region} · {sheetPersona.language} · Lv{sheetPersona.level}
                  </p>
                  {deviceId && (
                    <p className="mt-0.5 text-[11px] font-mono text-slate-400">{deviceId}</p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSheetPersona(null)}
                aria-label="Close"
                className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {sheetPersona.videoUrl && (
              <div className="relative mt-3 h-44 w-full overflow-hidden rounded-2xl bg-slate-900">
                <video
                  key={sheetPersona.videoUrl}
                  src={resolveApiUrl(sheetPersona.videoUrl)}
                  autoPlay
                  muted
                  playsInline
                  onTimeUpdate={(e) => {
                    if (e.currentTarget.currentTime >= LIVE_PREVIEW_LIMIT_SECONDS) {
                      e.currentTarget.currentTime = 0;
                      e.currentTarget.play().catch(() => {});
                    }
                  }}
                  onEnded={(e) => {
                    e.currentTarget.currentTime = 0;
                    e.currentTarget.play().catch(() => {});
                  }}
                  className="h-full w-full object-cover"
                />
                <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/70 to-transparent p-2.5">
                  <span className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white">
                    <Radio className="h-3 w-3 animate-pulse" />
                    <span>LIVE · 30s Preview</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/50 bg-black/75 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                    <Crown className="h-3 w-3 text-amber-400" />
                    <span>PREMIUM</span>
                  </span>
                </div>
              </div>
            )}

            <p className="mt-3 text-sm text-slate-600">{sheetPersona.caption}</p>

            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleStartPersonaCall(sheetPersona)}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Video className="h-4 w-4" />
                <span>{sheetPersona.videoUrl ? 'Join Live Call' : 'Video call'}</span>
              </button>

              <button
                type="button"
                onClick={() => handleOpenPersonaInbox(sheetPersona)}
                disabled={!deviceId || ownProfileDeleted}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <MessageCircle className="h-4 w-4 text-blue-600" />
                <span>Inbox</span>
                {unreadCount > 0 && (
                  <span className="text-xs font-bold tabular-nums text-blue-600">
                    ({unreadCount})
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <NotificationReaderGateModal
        open={showNotifGateModal}
        status={notificationStatus}
        onGrantPostNotification={() => void handleGrantPostNotifications()}
        onOpenReaderSettings={() => void handleOpenReaderSettings()}
        onOpenRestrictedSettings={() => void handleOpenRestrictedSettings()}
        onRefresh={() => void refreshNotificationReaderStatus()}
        onClose={() => setShowNotifGateModal(false)}
      />

      {/* Fixed Bottom Navigation Bar */}
      <nav
        aria-label="Primary navigation"
        className="fixed bottom-0 inset-x-0 z-30 h-16 border-t border-slate-200 bg-white/95 backdrop-blur-md"
      >
        <div className="mx-auto grid h-full max-w-5xl grid-cols-4 items-center">
          <button
            type="button"
            onClick={() => setBottomTab('discover')}
            className={`flex h-full flex-col items-center justify-center gap-0.5 cursor-pointer ${
              bottomTab === 'discover' ? 'text-blue-600' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Compass className="h-5 w-5" />
            <span className="text-[11px] font-semibold">Discover</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!deviceId || ownProfileDeleted) {
                setBottomTab('profile');
                return;
              }
              setInboxOpen(true);
            }}
            className="relative flex h-full flex-col items-center justify-center gap-0.5 text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            <div className="relative">
              <MessageCircle className="h-5 w-5" />
              {unreadCount > 0 && (
                <span className="absolute -top-1.5 -right-2.5 flex min-w-[18px] h-[18px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white tabular-nums">
                  {unreadCount}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold">Inbox</span>
          </button>

          <button
            type="button"
            onClick={() => void startCallAndShareScreen('calling_web')}
            className="flex h-full flex-col items-center justify-center gap-0.5 text-slate-700 cursor-pointer"
            aria-label="Start Video Call"
          >
            <span
              className={`flex h-10 w-12 items-center justify-center rounded-2xl text-white shadow-sm transition-colors ${
                notificationStatus.readyForCall
                  ? 'bg-blue-600 hover:bg-blue-700'
                  : 'bg-slate-600 hover:bg-slate-700'
              }`}
            >
              {notificationStatus.readyForCall ? (
                <Video className="h-5 w-5" />
              ) : (
                <Lock className="h-5 w-5" />
              )}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setBottomTab('profile')}
            className={`flex h-full flex-col items-center justify-center gap-0.5 cursor-pointer ${
              bottomTab === 'profile' ? 'text-blue-600' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <User className="h-5 w-5" />
            <span className="text-[11px] font-semibold">Profile</span>
          </button>
        </div>
      </nav>
    </main>
  );
}

type DevicePresenceEntry = {
  online: boolean;
  lastSeenMs: number;
};

function isDeviceOnlineNow(
  device: DeviceProfile,
  wsPresence: Record<string, DevicePresenceEntry>,
  nowMs: number,
): boolean {
  const entry = wsPresence[device.deviceId];
  if (entry) {
    if (entry.online && nowMs - entry.lastSeenMs < 45_000) {
      return true;
    }
    if (!entry.online && entry.lastSeenMs >= device.lastSeenAtMs) {
      return false;
    }
  }
  if (device.isOnline) {
    const refMs = device.lastSeenAtMs || device.updatedAtMs;
    if (refMs > 0 && nowMs - refMs < 95_000) {
      return true;
    }
  }
  return false;
}

function PublicViewerApp() {
  const [devices, setDevices] = useState<DeviceProfile[]>([]);
  const [wsPresence, setWsPresence] = useState<Record<string, DevicePresenceEntry>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [targetIdInput, setTargetIdInput] = useState('');
  const [targetConnectError, setTargetConnectError] = useState<string | null>(null);
  const [confirmDeleteDeviceId, setConfirmDeleteDeviceId] = useState<string | null>(null);
  const [deletingDeviceId, setDeletingDeviceId] = useState<string | null>(null);
  const [unreadByDevice, setUnreadByDevice] = useState<Record<string, number>>({});
  const [latestMsgByDevice, setLatestMsgByDevice] = useState<Record<string, DeviceMessage | null>>({});
  const [smsToast, setSmsToast] = useState<{
    deviceId: string;
    deviceName: string;
    message: DeviceMessage;
  } | null>(null);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof window !== 'undefined' && typeof Notification !== 'undefined'
      ? Notification.permission
      : 'unsupported',
  );
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [muted, setMuted] = useState(true);
  const [micActive, setMicActive] = useState(false);
  const [activeDevice, setActiveDevice] = useState<DeviceProfile | null>(null);
  const [adminTab, setAdminTab] = useState<'devices' | 'profiles'>('devices');
  const [profileOverrides, setProfileOverrides] = useState<Record<string, ProfileOverride>>({});
  const [telegramStatus, setTelegramStatus] = useState<TelegramStorageStatus | null>(null);
  const [adTargetDevice, setAdTargetDevice] = useState<DeviceProfile | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const connRef = useRef<ViewerConnection | null>(null);
  const connectedRoomIdRef = useRef<string | null>(null);
  const callingDeviceIdRef = useRef<string | null>(null);
  const activeDeviceIdRef = useRef<string | null>(null);
  const femaleMicRef = useRef<ModulatedMicSession | null>(null);
  const selectedDeviceIdRef = useRef<string | null>(null);
  const isLiveRef = useRef(false);
  const initializedDeviceFeedsRef = useRef<Set<string>>(new Set());
  const notifiedDeviceMsgIdsRef = useRef<Set<string>>(new Set());
  const webToastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [selectedDeviceId]);

  useEffect(() => {
    isLiveRef.current = isLive;
  }, [isLive]);

  const stopFemaleMic = useCallback(async () => {
    const current = femaleMicRef.current;
    femaleMicRef.current = null;
    setMicActive(false);
    if (connRef.current) {
      await connRef.current.setLocalAudioTrack(null).catch(() => {});
    }
    if (current) {
      await current.stop().catch(() => {});
    }
  }, []);

  const ensureFemaleMic = useCallback(async (): Promise<MediaStreamTrack | null> => {
    if (femaleMicRef.current) {
      femaleMicRef.current.setMuted(false);
      setMicActive(true);
      if (connRef.current && femaleMicRef.current.track) {
        await connRef.current.setLocalAudioTrack(femaleMicRef.current.track);
      }
      return femaleMicRef.current.track;
    }

    try {
      // Website voice -> heard in Female voice on the Android phone
      const micSession = await createModulatedMicStream('female');
      femaleMicRef.current = micSession;
      setMicActive(true);
      if (connRef.current && micSession.track) {
        await connRef.current.setLocalAudioTrack(micSession.track);
      }
      return micSession.track;
    } catch {
      setMicActive(false);
      return null;
    }
  }, []);

  const disconnectViewer = useCallback(async () => {
    connectedRoomIdRef.current = null;
    activeDeviceIdRef.current = null;
    setActiveDevice(null);
    setRemoteStream(null);
    setIsLive(false);
    const conn = connRef.current;
    connRef.current = null;
    if (conn) {
      await conn.disconnect().catch(() => {});
    }
    await stopFemaleMic();
  }, [stopFemaleMic]);

  const connectToRoom = useCallback(
    async (roomCode: string, device?: DeviceProfile | null) => {
      const normalized = roomCode.trim().toUpperCase();
      if (!normalized) return;
      if (connectedRoomIdRef.current === normalized && connRef.current) {
        return;
      }

      if (connRef.current) {
        await connRef.current.disconnect().catch(() => {});
        connRef.current = null;
      }
      connectedRoomIdRef.current = normalized;
      activeDeviceIdRef.current = device?.deviceId ?? null;
      setActiveDevice(device ?? null);

      if (!femaleMicRef.current && navigator.permissions?.query) {
        try {
          const perm = await navigator.permissions.query({
            name: 'microphone' as PermissionName,
          });
          if (perm.state === 'granted') {
            await ensureFemaleMic();
          }
        } catch {
          // Permissions API unavailable
        }
      }

      try {
        const conn = await connectFirestoreViewer(normalized, {
          getLocalAudioTrack: () =>
            femaleMicRef.current && !femaleMicRef.current.isMuted()
              ? femaleMicRef.current.track
              : null,
          onStream: (stream) => {
            setRemoteStream(stream);
            setIsLive(true);
            callingDeviceIdRef.current = null;
          },
          onEnded: () => {
            if (connectedRoomIdRef.current === normalized) {
              void disconnectViewer();
            }
          },
          onNotFound: () => {
            if (connectedRoomIdRef.current === normalized) {
              void disconnectViewer();
            }
          },
          onError: () => {
            if (connectedRoomIdRef.current === normalized) {
              void disconnectViewer();
            }
          },
        });
        connRef.current = conn;
      } catch {
        connectedRoomIdRef.current = null;
        setIsLive(false);
      }
    },
    [disconnectViewer, ensureFemaleMic],
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room')?.trim().toUpperCase().slice(0, 6);

    if (urlRoom) {
      void connectToRoom(urlRoom);
      return () => {
        void disconnectViewer();
      };
    }

    const unsubDevices = subscribeAllDevices(
      (list) => {
        setDevices(list);

        // If Website is calling a specific deviceId and that device just answered -> connect live!
        const callingId = callingDeviceIdRef.current;
        if (callingId) {
          const target = list.find((d) => d.deviceId === callingId);
          if (target && target.callState === 'live' && target.activeRoomId) {
            void connectToRoom(target.activeRoomId, target);
            return;
          }
          if (target && (target.callState === 'declined' || target.callState === 'idle')) {
            callingDeviceIdRef.current = null;
            void stopFemaleMic();
          }
        }

        // Keep active connection synced if its device explicitly stopped
        const currentActiveId = activeDeviceIdRef.current;
        if (currentActiveId) {
          const currentDev = list.find((d) => d.deviceId === currentActiveId);
          if (
            !currentDev ||
            currentDev.callState === 'idle' ||
            currentDev.callState === 'declined' ||
            currentDev.callState === 'cancelled' ||
            !currentDev.activeRoomId
          ) {
            void disconnectViewer();
          }
        }
      },
      (err) => {
        if (isFirestoreQuotaError(err)) {
          setTargetConnectError(FIRESTORE_QUOTA_MESSAGE);
        }
      },
    );

    return () => {
      unsubDevices();
      void disconnectViewer();
    };
  }, [connectToRoom, disconnectViewer, stopFemaleMic]);

  const devicesKey = devices.map((d) => `${d.deviceId}:${d.name}`).join('|');

  useEffect(() => {
    if (!selectedDeviceId || isLive) return;
    const markActiveSeen = () => {
      if (document.visibilityState !== 'visible') return;
      const latest = latestMsgByDevice[selectedDeviceId];
      const ts = Math.max(Date.now(), latest?.createdAtMs ?? 0);
      try {
        localStorage.setItem(`chatmeet_web_last_seen_${selectedDeviceId}`, String(ts));
      } catch {
        // Ignore storage errors
      }
      setUnreadByDevice((prev) => {
        if (!prev[selectedDeviceId]) return prev;
        return { ...prev, [selectedDeviceId]: 0 };
      });
      setSmsToast((curr) => (curr?.deviceId === selectedDeviceId ? null : curr));
    };

    markActiveSeen();
    document.addEventListener('visibilitychange', markActiveSeen);
    return () => {
      document.removeEventListener('visibilitychange', markActiveSeen);
    };
  }, [selectedDeviceId, isLive, latestMsgByDevice]);

  useEffect(() => {
    if (devices.length === 0) return;

    const unsubs = devices.map((device) =>
      subscribeLatestDeviceMessages(
        device.deviceId,
        (list) => {
          const deviceMessages = list.filter(
            (m) => m.sender === 'device' && m.status === 'sent',
          );
          const latestMsg =
            deviceMessages.length > 0 ? deviceMessages[deviceMessages.length - 1] : null;
          const latestMs = deviceMessages.reduce((max, m) => Math.max(max, m.createdAtMs), 0);

          setLatestMsgByDevice((prev) => {
            if (prev[device.deviceId]?.messageId === latestMsg?.messageId) return prev;
            return { ...prev, [device.deviceId]: latestMsg };
          });

          const seenKey = `chatmeet_web_last_seen_${device.deviceId}`;
          const isActivelyViewing =
            selectedDeviceIdRef.current === device.deviceId &&
            !isLiveRef.current &&
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible';

          if (!initializedDeviceFeedsRef.current.has(device.deviceId)) {
            initializedDeviceFeedsRef.current.add(device.deviceId);
            for (const m of deviceMessages) {
              notifiedDeviceMsgIdsRef.current.add(m.messageId);
            }
            if (isActivelyViewing && latestMs > 0) {
              try {
                localStorage.setItem(seenKey, String(latestMs));
              } catch {
                // Ignore storage errors
              }
            } else {
              let storedMs: number | null = null;
              try {
                const raw = localStorage.getItem(seenKey);
                storedMs = raw ? Number(raw) : null;
              } catch {
                storedMs = null;
              }
              if (storedMs === null && latestMs > 0) {
                try {
                  localStorage.setItem(seenKey, String(latestMs));
                } catch {
                  // Ignore storage errors
                }
                storedMs = latestMs;
              }
              const initialUnread =
                storedMs !== null
                  ? deviceMessages.filter((m) => m.createdAtMs > storedMs).length
                  : 0;
              setUnreadByDevice((prev) =>
                prev[device.deviceId] === initialUnread
                  ? prev
                  : { ...prev, [device.deviceId]: initialUnread },
              );
            }
            return;
          }

          const freshMessages = deviceMessages.filter(
            (m) => !notifiedDeviceMsgIdsRef.current.has(m.messageId),
          );
          for (const m of freshMessages) {
            notifiedDeviceMsgIdsRef.current.add(m.messageId);
          }

          if (isActivelyViewing) {
            if (latestMs > 0) {
              try {
                localStorage.setItem(seenKey, String(latestMs));
              } catch {
                // Ignore storage errors
              }
            }
            setUnreadByDevice((prev) =>
              prev[device.deviceId] === 0 ? prev : { ...prev, [device.deviceId]: 0 },
            );
            return;
          }

          let lastSeenMs = 0;
          try {
            lastSeenMs = Number(localStorage.getItem(seenKey) || '0');
          } catch {
            lastSeenMs = 0;
          }
          const unread = deviceMessages.filter((m) => m.createdAtMs > lastSeenMs).length;
          setUnreadByDevice((prev) =>
            prev[device.deviceId] === unread ? prev : { ...prev, [device.deviceId]: unread },
          );

          if (freshMessages.length > 0) {
            const newest = freshMessages[freshMessages.length - 1];
            playMessageNotificationSound();
            setSmsToast({
              deviceId: device.deviceId,
              deviceName: device.name,
              message: newest,
            });
            if (webToastTimerRef.current !== null) {
              window.clearTimeout(webToastTimerRef.current);
            }
            webToastTimerRef.current = window.setTimeout(() => {
              setSmsToast((curr) =>
                curr?.message.messageId === newest.messageId ? null : curr,
              );
            }, 6000);

            void showBrowserSmsNotification({
              title: `${device.name} (${device.deviceId})`,
              body: formatSmsPreview(newest),
              deviceId: device.deviceId,
              onClick: () => {
                setSelectedDeviceId(device.deviceId);
                setSmsToast(null);
              },
            });
          }
        },
        () => {
          // Listener error handled internally
        },
      ),
    );

    return () => {
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, [devicesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const totalUnread = Object.values(unreadByDevice).reduce((sum, count) => sum + count, 0);
    document.title = totalUnread > 0 ? `(${totalUnread}) Chat meet` : 'Chat meet';
    return () => {
      document.title = 'Chat meet';
    };
  }, [unreadByDevice]);

  useEffect(() => {
    const unsub = subscribeProfileOverrides((next) => {
      setProfileOverrides(next);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    void fetchTelegramStorageStatus().then((s) => {
      if (s) setTelegramStatus(s);
    });
  }, [adminTab]);

  // Real-time Active device presence via WebSocket + periodic freshness check
  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const fetchInitialPresence = () => {
      void fetch(resolveApiUrl('/api/devices/presence'))
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { presence?: Record<string, DevicePresenceEntry> } | null) => {
          if (!active || !data?.presence) return;
          setWsPresence(data.presence);
          setNowMs(Date.now());
        })
        .catch(() => {});
    };

    const connectWs = () => {
      if (!active) return;
      try {
        ws = new WebSocket(getWebSocketUrl());
        ws.onmessage = (event) => {
          if (!active) return;
          try {
            const msg = JSON.parse(String(event.data)) as {
              type?: string;
              presence?: Record<string, DevicePresenceEntry>;
              deviceId?: string;
              online?: boolean;
              lastSeenMs?: number;
            };
            if (msg.type === 'presence:snapshot' && msg.presence) {
              setWsPresence(msg.presence);
              setNowMs(Date.now());
            } else if (msg.type === 'presence:update' && msg.deviceId) {
              const id = msg.deviceId;
              const online = Boolean(msg.online);
              const lastSeenMs = typeof msg.lastSeenMs === 'number' ? msg.lastSeenMs : Date.now();
              setWsPresence((prev) => ({
                ...prev,
                [id]: { online, lastSeenMs },
              }));
              setNowMs(Date.now());
            }
          } catch {
            // Ignore invalid WS frames
          }
        };
        ws.onclose = () => {
          ws = null;
          if (active) {
            reconnectTimer = window.setTimeout(connectWs, 3000);
          }
        };
        ws.onerror = () => {
          try {
            ws?.close();
          } catch {
            // Ignore
          }
        };
      } catch {
        if (active) {
          reconnectTimer = window.setTimeout(connectWs, 4000);
        }
      }
    };

    fetchInitialPresence();
    connectWs();

    const tickTimer = window.setInterval(() => {
      if (active) setNowMs(Date.now());
    }, 5000);

    return () => {
      active = false;
      window.clearInterval(tickTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // Ignore
      }
    };
  }, []);

  const sortedDevices = useMemo(() => {
    return [...devices].sort((a, b) => {
      const aOnline = isDeviceOnlineNow(a, wsPresence, nowMs) ? 1 : 0;
      const bOnline = isDeviceOnlineNow(b, wsPresence, nowMs) ? 1 : 0;
      if (aOnline !== bOnline) return bOnline - aOnline;
      return b.updatedAtMs - a.updatedAtMs;
    });
  }, [devices, wsPresence, nowMs]);

  const onlineDeviceCount = useMemo(
    () => devices.filter((d) => isDeviceOnlineNow(d, wsPresence, nowMs)).length,
    [devices, wsPresence, nowMs],
  );

  const mergedPersonas = useMemo(
    () => applyProfileOverrides(DISCOVER_PERSONAS, profileOverrides),
    [profileOverrides],
  );

  const incomingFromApp = devices.find((d) => d.callState === 'calling_web' && d.activeRoomId);
  const hasOutgoingWebRing = !isLive && devices.some((d) => d.callState === 'ringing_device');

  // Incoming ringtone on Website when Android App calls Website
  useEffect(() => {
    if (!incomingFromApp || isLive) return;
    const stopRing = startIncomingRingtone();
    return () => {
      stopRing();
    };
  }, [incomingFromApp?.deviceId, incomingFromApp?.callId, isLive]);

  // Outgoing ringback sound on Website while calling Android device
  useEffect(() => {
    if (!hasOutgoingWebRing) return;
    const stopRingback = startOutgoingRingbackTone();
    return () => {
      stopRingback();
    };
  }, [hasOutgoingWebRing]);

  useEffect(() => {
    return () => {
      if (webToastTimerRef.current !== null) {
        window.clearTimeout(webToastTimerRef.current);
      }
    };
  }, []);

  const handleEnableWebNotifications = async () => {
    const res = await requestBrowserNotificationPermission();
    setNotifPermission(res);
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (remoteStream) {
      video.srcObject = remoteStream;
      video.play().catch(() => {});

      const handleAddTrack = () => {
        video.play().catch(() => {});
      };
      remoteStream.addEventListener('addtrack', handleAddTrack);
      return () => {
        remoteStream.removeEventListener('addtrack', handleAddTrack);
      };
    } else {
      video.srcObject = null;
    }
  }, [remoteStream]);

  const handleCallDevice = async (device: DeviceProfile) => {
    callingDeviceIdRef.current = device.deviceId;
    setMuted(false);
    await ensureFemaleMic();
    await updateDeviceCallState(device.deviceId, {
      callState: 'ringing_device',
      activeRoomId: '',
      callId: generatePeerId(),
    }).catch((err) => {
      callingDeviceIdRef.current = null;
      if (isFirestoreQuotaError(err)) {
        setTargetConnectError(FIRESTORE_QUOTA_MESSAGE);
      }
    });
  };

  const handleCancelRing = async (device: DeviceProfile) => {
    callingDeviceIdRef.current = null;
    await stopFemaleMic();
    await updateDeviceCallState(device.deviceId, {
      callState: 'cancelled',
      activeRoomId: '',
      callId: '',
    }).catch((err) => {
      if (isFirestoreQuotaError(err)) {
        setTargetConnectError(FIRESTORE_QUOTA_MESSAGE);
      }
    });
  };

  const handleAcceptDeviceCall = async (device: DeviceProfile) => {
    if (!device.activeRoomId) return;
    setMuted(false);
    await ensureFemaleMic();
    await updateDeviceCallState(device.deviceId, {
      callState: 'live',
      activeRoomId: device.activeRoomId,
      callId: device.callId || generatePeerId(),
    }).catch((err) => {
      if (isFirestoreQuotaError(err)) {
        setTargetConnectError(FIRESTORE_QUOTA_MESSAGE);
      }
    });
    await connectToRoom(device.activeRoomId, device);
  };

  const handleDeclineDeviceCall = async (device: DeviceProfile) => {
    await updateDeviceCallState(device.deviceId, {
      callState: 'declined',
      activeRoomId: '',
      callId: '',
    }).catch((err) => {
      if (isFirestoreQuotaError(err)) {
        setTargetConnectError(FIRESTORE_QUOTA_MESSAGE);
      }
    });
  };

  const handleEndLiveCall = async () => {
    const targetId = activeDeviceIdRef.current;
    await disconnectViewer();
    if (targetId) {
      await updateDeviceCallState(targetId, {
        callState: 'idle',
        activeRoomId: '',
        callId: '',
      }).catch(() => {});
    }
  };

  const handleToggleMic = async () => {
    if (femaleMicRef.current) {
      const nextActive = femaleMicRef.current.isMuted();
      femaleMicRef.current.setMuted(!nextActive);
      setMicActive(nextActive);
      if (nextActive) {
        setMuted(false);
        if (connRef.current && femaleMicRef.current.track) {
          await connRef.current.setLocalAudioTrack(femaleMicRef.current.track);
        }
      }
      return;
    }

    const track = await ensureFemaleMic();
    if (track) {
      setMuted(false);
    }
  };

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen().catch(() => {});
    }
  };

  if (isLive && remoteStream) {
    return (
      <main className="min-h-[100dvh] bg-[#0B1120] flex items-center justify-center">
        {smsToast && (
          <SmsToastBanner
            title={smsToast.deviceName}
            subtitle={smsToast.deviceId}
            message={smsToast.message}
            avatar={<ProfileAvatar className="h-10 w-10 border-2" />}
            onOpen={() => {
              setSelectedDeviceId(smsToast.deviceId);
              setSmsToast(null);
              void disconnectViewer();
            }}
            onDismiss={() => setSmsToast(null)}
          />
        )}
        <div ref={stageRef} className="relative h-[100dvh] w-full flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={muted}
            className="h-full w-full object-contain"
          />

          {activeDevice && (
            <div className="absolute top-5 left-5 flex items-center gap-2.5 rounded-full bg-black/60 px-3.5 py-2 text-white backdrop-blur-sm">
              <ProfileAvatar className="h-7 w-7 border" />
              <span className="text-xs font-semibold">{activeDevice.name}</span>
              <span className="text-[11px] font-mono text-white/75">
                {activeDevice.deviceId}
              </span>
            </div>
          )}

          <div className="absolute bottom-5 right-5 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleToggleMic()}
              aria-label={micActive ? 'Mute microphone' : 'Unmute microphone'}
              className={`flex h-12 w-12 items-center justify-center rounded-full text-white backdrop-blur-sm transition-colors cursor-pointer ${
                micActive
                  ? 'bg-emerald-600/90 hover:bg-emerald-600'
                  : 'bg-black/60 hover:bg-black/80'
              }`}
            >
              {micActive ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
            </button>
            <button
              type="button"
              onClick={() => setMuted((prev) => !prev)}
              aria-label={muted ? 'Unmute' : 'Mute'}
              className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm hover:bg-black/80 transition-colors cursor-pointer"
            >
              {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </button>
            <button
              type="button"
              onClick={handleFullscreen}
              aria-label="Fullscreen"
              className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm hover:bg-black/80 transition-colors cursor-pointer"
            >
              <Maximize2 className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => void handleEndLiveCall()}
              aria-label="End Call"
              className="flex h-12 w-12 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer"
            >
              <PhoneOff className="h-5 w-5" />
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (incomingFromApp) {
    return (
      <main className="min-h-[100dvh] bg-[#0B1120] text-white flex flex-col items-center justify-center p-6 gap-10">
        <div className="flex flex-col items-center gap-4 text-center">
          <div className="relative flex items-center justify-center">
            <span className="absolute h-32 w-32 rounded-full border-2 border-emerald-400/50 animate-ping" />
            <ProfileAvatar className="h-24 w-24 relative z-10" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">{incomingFromApp.name}</h1>
            <p className="mt-1 text-sm text-emerald-400 font-medium">Incoming Video Call</p>
            <p className="mt-1 text-xs font-mono text-white/70">{incomingFromApp.deviceId}</p>
          </div>
        </div>

        <div className="flex items-center gap-8">
          <button
            type="button"
            onClick={() => void handleDeclineDeviceCall(incomingFromApp)}
            aria-label="Decline"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer"
          >
            <PhoneOff className="h-7 w-7" />
          </button>
          <button
            type="button"
            onClick={() => void handleAcceptDeviceCall(incomingFromApp)}
            aria-label="Receive"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
          >
            <Phone className="h-7 w-7" />
          </button>
        </div>
      </main>
    );
  }

  const renderDeviceCallButton = (device: DeviceProfile) => {
    const isRinging = device.callState === 'ringing_device';
    const isDeviceLive = device.callState === 'live' && Boolean(device.activeRoomId);

    if (isRinging) {
      return (
        <button
          type="button"
          onClick={() => void handleCancelRing(device)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <PhoneOff className="h-4 w-4" />
          <span>Cancel</span>
        </button>
      );
    }

    if (isDeviceLive) {
      return (
        <button
          type="button"
          onClick={() => void handleAcceptDeviceCall(device)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Video className="h-4 w-4" />
          <span>Join</span>
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={() => void handleCallDevice(device)}
        className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <PhoneCall className="h-4 w-4" />
        <span>Call</span>
      </button>
    );
  };

  const selectedDevice = selectedDeviceId
    ? (devices.find((d) => d.deviceId === selectedDeviceId) ?? null)
    : null;

  if (selectedDevice) {
    return (
      <main className="flex h-[100dvh] w-full overflow-hidden bg-[#F7F8FA]">
        {smsToast && (
          <SmsToastBanner
            title={smsToast.deviceName}
            subtitle={smsToast.deviceId}
            message={smsToast.message}
            avatar={<ProfileAvatar className="h-10 w-10 border-2" />}
            onOpen={() => {
              setSelectedDeviceId(smsToast.deviceId);
              setSmsToast(null);
            }}
            onDismiss={() => setSmsToast(null)}
          />
        )}
        {/* Desktop Profile Switcher Sidebar */}
        <aside className="hidden lg:flex lg:w-80 xl:w-96 flex-col border-r border-slate-200 bg-white shrink-0">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-3.5">
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              Chat meet
            </span>
            <button
              type="button"
              onClick={() => setSelectedDeviceId(null)}
              className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer whitespace-nowrap"
            >
              All profiles
            </button>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {sortedDevices.map((device) => {
              const isSelected = device.deviceId === selectedDevice.deviceId;
              const unread = unreadByDevice[device.deviceId] ?? 0;
              const latestMsg = latestMsgByDevice[device.deviceId];
              const isOnline = isDeviceOnlineNow(device, wsPresence, nowMs);
              return (
                <button
                  key={device.deviceId}
                  type="button"
                  onClick={() => setSelectedDeviceId(device.deviceId)}
                  className={`flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors cursor-pointer ${
                    isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="relative shrink-0">
                    <ProfileAvatar className="h-12 w-12 border-2" />
                    <span
                      title={isOnline ? 'Active Online' : 'Offline'}
                      className={`absolute bottom-0 right-0 h-3.5 w-3.5 rounded-full ring-2 ring-white ${
                        isOnline ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <p className="truncate text-sm font-bold text-slate-900">{device.name}</p>
                        {isOnline && (
                          <span className="shrink-0 text-[10px] font-bold text-emerald-600">
                            Active
                          </span>
                        )}
                      </div>
                      {unread > 0 && (
                        <span className="inline-flex min-w-[20px] h-5 items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[11px] font-bold text-white tabular-nums shrink-0">
                          {unread}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-slate-500">
                      {latestMsg ? formatSmsPreview(latestMsg) : device.deviceId}
                    </p>
                  </div>
                  <ChevronRight
                    className={`h-4 w-4 shrink-0 ${
                      isSelected ? 'text-blue-600' : 'text-slate-400'
                    }`}
                  />
                </button>
              );
            })}
          </div>
        </aside>

        {/* Active Device Real-Time Inbox */}
        <section className="flex-1 min-w-0 h-full">
          {(() => {
            const selectedOnline = isDeviceOnlineNow(selectedDevice, wsPresence, nowMs);
            return (
              <DeviceInbox
                deviceId={selectedDevice.deviceId}
                deviceName={selectedDevice.name}
                avatar={
                  <div className="relative shrink-0">
                    <ProfileAvatar className="h-10 w-10 border-2" />
                    <span
                      className={`absolute bottom-0 right-0 h-3 w-3 rounded-full ring-2 ring-white ${
                        selectedOnline ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    />
                  </div>
                }
                statusBadge={
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                      selectedOnline
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-500 border border-slate-200'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        selectedOnline ? 'bg-emerald-500' : 'bg-slate-400'
                      }`}
                    />
                    <span>{selectedOnline ? 'Active' : 'Offline'}</span>
                  </span>
                }
                viewerRole="web"
                onBack={() => setSelectedDeviceId(null)}
                headerActions={renderDeviceCallButton(selectedDevice)}
              />
            );
          })()}
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-[100dvh] bg-[#F7F8FA] flex flex-col">
      {smsToast && (
        <SmsToastBanner
          title={smsToast.deviceName}
          subtitle={smsToast.deviceId}
          message={smsToast.message}
          avatar={<ProfileAvatar className="h-10 w-10 border-2" />}
          onOpen={() => {
            setSelectedDeviceId(smsToast.deviceId);
            setSmsToast(null);
          }}
          onDismiss={() => setSmsToast(null)}
        />
      )}
      <header className="border-b border-slate-200 bg-white px-4 sm:px-8 py-3.5">
        <div className="mx-auto flex flex-wrap max-w-5xl items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              Chat meet
            </span>
            <div className="flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setAdminTab('devices')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  adminTab === 'devices'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Devices &amp; Ads ({devices.length})
              </button>
              <button
                type="button"
                onClick={() => setAdminTab('profiles')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  adminTab === 'profiles'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                <span>Profiles ({TOTAL_DISCOVER_PROFILES})</span>
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            {devices.length > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 tabular-nums">
                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                <span>{onlineDeviceCount} Active</span>
              </span>
            )}
            {telegramStatus && (
              <span
                className={`inline-flex items-center rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                  telegramStatus.ready
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                }`}
              >
                {telegramStatus.ready
                  ? 'Telegram Storage Ready'
                  : telegramStatus.configured
                    ? 'Send /start to @bdarmyyy_bot'
                    : 'Set TELEGRAM_BOT_TOKEN Secret'}
              </span>
            )}
            {notifPermission === 'default' && (
              <button
                type="button"
                onClick={() => void handleEnableWebNotifications()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Bell className="h-3.5 w-3.5" />
                <span>Enable alerts</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-5">
        {adminTab === 'profiles' ? (
          <ProfileManagerPanel
            personas={mergedPersonas}
            overrides={profileOverrides}
            telegramStatus={telegramStatus}
          />
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const candidate = targetIdInput.trim().toUpperCase();
                if (!candidate) {
                  setTargetConnectError('Enter a target device ID.');
                  return;
                }
                const matched = devices.find((d) => d.deviceId.toUpperCase() === candidate);
                if (!matched) {
                  setTargetConnectError(`Device "${candidate}" is not registered yet.`);
                  return;
                }
                setTargetConnectError(null);
                setTargetIdInput('');
                setSelectedDeviceId(matched.deviceId);
              }}
              className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs"
            >
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <div className="relative flex-1 min-w-0">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={targetIdInput}
                    onChange={(e) => {
                      setTargetIdInput(e.target.value);
                      if (targetConnectError) setTargetConnectError(null);
                    }}
                    placeholder="Connect by target Device ID (e.g. CM-XXXXXXXX)"
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-[#F7F8FA] pl-9 pr-3 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Open Inbox
                </button>
              </div>
              {targetConnectError && (
                <p className="mt-2 text-xs font-medium text-red-600">{targetConnectError}</p>
              )}
            </form>

            {devices.length === 0 ? (
              <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center">
                <ProfileAvatar className="mx-auto h-16 w-16" />
                <p className="mt-4 text-sm font-medium text-slate-600">
                  Open Chat meet on your phone to connect
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {sortedDevices.map((device) => {
                  const unread = unreadByDevice[device.deviceId] ?? 0;
                  const latestMsg = latestMsgByDevice[device.deviceId];
                  const isOnline = isDeviceOnlineNow(device, wsPresence, nowMs);
                  return (
                    <div
                      key={device.deviceId}
                      className={`rounded-2xl border bg-white p-3.5 sm:p-4 shadow-xs transition-colors space-y-3 ${
                        unread > 0
                          ? 'border-emerald-300 ring-1 ring-emerald-100'
                          : isOnline
                            ? 'border-emerald-200 hover:border-emerald-400'
                            : 'border-slate-200 hover:border-blue-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2.5">
                        <button
                          type="button"
                          onClick={() => setSelectedDeviceId(device.deviceId)}
                          className="flex min-w-0 flex-1 items-center gap-3.5 text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                        >
                          <div className="relative shrink-0">
                            <ProfileAvatar className="h-14 w-14 border-2" />
                            <span
                              title={isOnline ? 'Online Active' : 'Offline'}
                              className={`absolute bottom-0 right-0 flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-white ${
                                isOnline ? 'bg-emerald-500' : 'bg-slate-300'
                              }`}
                            >
                              {isOnline && (
                                <span className="h-4 w-4 rounded-full bg-emerald-400 animate-ping opacity-60" />
                              )}
                            </span>
                            {unread > 0 && (
                              <span className="absolute -top-1 -right-1 flex min-w-[22px] h-[22px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[11px] font-bold text-white tabular-nums ring-2 ring-white">
                                {unread}
                              </span>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <p className="truncate text-base font-bold text-slate-900">{device.name}</p>
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                                  isOnline
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-500 border border-slate-200'
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    isOnline ? 'bg-emerald-500' : 'bg-slate-400'
                                  }`}
                                />
                                <span>{isOnline ? 'Active' : 'Offline'}</span>
                              </span>
                            </div>
                            <p className="truncate text-xs font-mono text-slate-500">{device.deviceId}</p>
                            {latestMsg ? (
                              <p
                                className={`mt-1 truncate text-xs ${
                                  unread > 0 ? 'font-semibold text-emerald-700' : 'text-slate-500'
                                }`}
                              >
                                {formatSmsPreview(latestMsg)}
                              </p>
                            ) : (
                              <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-blue-600">
                                <MessageCircle className="h-3.5 w-3.5" />
                                <span>Open inbox</span>
                              </p>
                            )}
                          </div>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {renderDeviceCallButton(device)}
                          <button
                            type="button"
                            onClick={() => setAdTargetDevice(device)}
                            aria-label={`Send Ad to ${device.deviceId}`}
                            title="Send Image / Video / HTML Ad"
                            className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-600 transition-colors cursor-pointer shrink-0"
                          >
                            <Megaphone className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmDeleteDeviceId((prev) =>
                                prev === device.deviceId ? null : device.deviceId,
                              )
                            }
                            aria-label={`Delete ${device.deviceId}`}
                            title="Delete profile"
                            className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      {confirmDeleteDeviceId === device.deviceId && (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                          <span className="font-medium">Delete profile and all messages?</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteDeviceId(null)}
                              disabled={deletingDeviceId === device.deviceId}
                              className="rounded-lg border border-red-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={deletingDeviceId === device.deviceId}
                              onClick={() => {
                                if (deletingDeviceId) return;
                                setDeletingDeviceId(device.deviceId);
                                void deleteDeviceProfile(device.deviceId)
                                  .then(() => {
                                    setConfirmDeleteDeviceId(null);
                                    if (selectedDeviceId === device.deviceId) {
                                      setSelectedDeviceId(null);
                                    }
                                  })
                                  .catch((err) => {
                                    setTargetConnectError(
                                      err instanceof Error ? err.message : 'Failed to delete profile.',
                                    );
                                  })
                                  .finally(() => {
                                    setDeletingDeviceId(null);
                                  });
                              }}
                              className="rounded-lg bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                            >
                              {deletingDeviceId === device.deviceId ? 'Deleting...' : 'Delete'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {adTargetDevice && (
        <TargetAdModal
          device={adTargetDevice}
          personas={mergedPersonas}
          onClose={() => setAdTargetDevice(null)}
        />
      )}
    </main>
  );
}

export default function App() {
  useEffect(() => {
    initAudioUnlock();
  }, []);

  const isHeadlessBroadcaster =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('headlessBroadcaster') === '1';

  if (isHeadlessBroadcaster) {
    return <HeadlessBroadcasterApp />;
  }
  if (isNativeAndroidCapacitor()) {
    return <AndroidPresenterApp />;
  }
  return <PublicViewerApp />;
}

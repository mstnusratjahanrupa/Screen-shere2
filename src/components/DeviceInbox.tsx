import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  Download,
  File as FileIcon,
  FileAudio,
  Film,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import mpegts from 'mpegts.js';
import {
  classifyFileKind,
  clearDeviceInbox,
  deleteDeviceMessage,
  formatFileSize,
  loadMediaAsset,
  MAX_MEDIA_FILE_BYTES,
  MAX_MESSAGE_TEXT_LENGTH,
  sendDeviceMediaMessage,
  sendDeviceTextMessage,
  subscribeDeviceMessages,
  type DeviceMessage,
  type DeviceMessageSender,
  type LoadedMediaAsset,
} from '../lib/deviceInbox';

import { FIRESTORE_QUOTA_MESSAGE, isFirestoreQuotaError } from '../lib/firebase';
import {
  isNativeAndroidCapacitor,
  saveNativeMediaFile,
} from '../lib/capacitorScreenBridge';
import { playInboxPopSound } from '../lib/smsNotifier';

if (typeof window !== 'undefined' && mpegts?.LoggingControl) {
  mpegts.LoggingControl.enableDebug = false;
  mpegts.LoggingControl.enableVerbose = false;
  mpegts.LoggingControl.enableInfo = false;
  mpegts.LoggingControl.enableWarn = false;
}

interface DeviceInboxProps {
  deviceId: string;
  deviceName: string;
  avatar: ReactNode;
  viewerRole: DeviceMessageSender;
  onBack?: () => void;
  headerActions?: ReactNode;
  statusBadge?: ReactNode;
}

function formatMessageTime(ms: number): string {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

async function triggerDownload(
  url: string,
  fileName: string,
  mimeType: string,
  onSaved?: (info: string) => void,
  onError?: (errMsg: string) => void,
): Promise<void> {
  if (isNativeAndroidCapacitor()) {
    try {
      const res = await saveNativeMediaFile(url, fileName, mimeType);
      if (res.saved) {
        onSaved?.(res.location ? `Saved: ${res.location}` : 'Saved to Downloads');
        return;
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Failed to save file.');
      return;
    }
  }

  const downloadUrl =
    (url.includes('/api/media/') || url.includes('/api/telegram/file/')) && !url.includes('download=1')
      ? `${url}${url.includes('?') ? '&' : '?'}download=1`
      : url;

  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = fileName || 'download';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function VideoAttachmentPlayer({
  asset,
  message,
  isMine,
  onSaveFile,
}: {
  asset: LoadedMediaAsset;
  message: DeviceMessage;
  isMine: boolean;
  onSaveFile: (url: string, fileName: string, mimeType: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playbackUnsupported, setPlaybackUnsupported] = useState(false);

  const shouldUseMpegTs = asset.container === 'mpegts' && mpegts.isSupported();

  useEffect(() => {
    setPlaybackUnsupported(false);
    const videoEl = videoRef.current;
    if (!videoEl || !shouldUseMpegTs) return;

    let destroyed = false;
    const player = mpegts.createPlayer(
      {
        type: 'mpegts',
        isLive: false,
        url: asset.url,
      },
      {
        enableWorker: false,
        lazyLoad: false,
        enableStashBuffer: true,
        fixAudioTimestampGap: true,
      },
    );

    const handlePlayerError = () => {
      if (!destroyed) {
        setPlaybackUnsupported(true);
      }
    };

    player.on(mpegts.Events.ERROR, handlePlayerError);
    player.attachMediaElement(videoEl);
    player.load();

    return () => {
      destroyed = true;
      player.off(mpegts.Events.ERROR, handlePlayerError);
      try {
        player.pause();
        player.unload();
        player.detachMediaElement();
        player.destroy();
      } catch {
        // Ignore cleanup errors on unmount
      }
    };
  }, [asset.url, shouldUseMpegTs]);

  const mseMissingForTs = asset.container === 'mpegts' && !mpegts.isSupported();

  return (
    <div className="space-y-1.5">
      {playbackUnsupported || mseMissingForTs ? (
        <div className="flex w-full max-w-[280px] sm:max-w-[340px] flex-col items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-6 text-center text-white">
          <Film className="h-7 w-7 text-slate-300" />
          <p className="text-xs text-slate-300">
            This video format cannot preview inline. Tap Save to open it on your device.
          </p>
          <button
            type="button"
            onClick={() => onSaveFile(asset.url, message.fileName, asset.mimeType)}
            className="mt-1 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Save Video</span>
          </button>
        </div>
      ) : shouldUseMpegTs ? (
        <video
          key={`ts-${asset.url}`}
          ref={videoRef}
          controls
          playsInline
          preload="auto"
          onError={() => setPlaybackUnsupported(true)}
          className="max-h-72 w-full max-w-[280px] sm:max-w-[340px] rounded-xl bg-black"
        />
      ) : (
        <video
          key={`std-${asset.url}`}
          ref={videoRef}
          src={asset.url}
          controls
          playsInline
          preload="auto"
          onError={() => setPlaybackUnsupported(true)}
          className="max-h-72 w-full max-w-[280px] sm:max-w-[340px] rounded-xl bg-black"
        />
      )}
      <div
        className={`flex items-center justify-between gap-3 text-[11px] tabular-nums ${
          isMine ? 'text-blue-100' : 'text-slate-500'
        }`}
      >
        <span className="truncate max-w-[180px]">
          {message.fileName} · {formatFileSize(message.fileSize)}
        </span>
        <button
          type="button"
          onClick={() => onSaveFile(asset.url, message.fileName, asset.mimeType)}
          className="inline-flex items-center gap-1 font-medium hover:underline cursor-pointer shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Save</span>
        </button>
      </div>
    </div>
  );
}

function MessageMediaAttachment({
  deviceId,
  message,
  isMine,
  onPreviewImage,
  onSaveFile,
}: {
  deviceId: string;
  message: DeviceMessage;
  isMine: boolean;
  onPreviewImage: (url: string, fileName: string, mimeType: string) => void;
  onSaveFile: (url: string, fileName: string, mimeType: string) => void;
}) {
  const [asset, setAsset] = useState<LoadedMediaAsset | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (message.status !== 'sent' || (!message.streamUrl && !message.mediaId && message.chunkCount <= 0)) {
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setImgFailed(false);

    loadMediaAsset(deviceId, message)
      .then((loaded) => {
        if (!cancelled) {
          setAsset(loaded);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError('Failed to load media stream');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    deviceId,
    message.messageId,
    message.status,
    message.chunkCount,
    message.streamUrl,
    message.mediaId,
    message.fileName,
    message.mimeType,
    reloadNonce,
  ]);

  if (message.status === 'uploading') {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs ${
          isMine ? 'bg-blue-700/60 text-white' : 'bg-slate-100 text-slate-700'
        }`}
      >
        <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        <span className="truncate font-medium">
          Uploading {message.fileName || 'media'} ({formatFileSize(message.fileSize)})
        </span>
      </div>
    );
  }

  if (loading && !asset) {
    return (
      <div
        className={`flex items-center gap-2.5 rounded-xl px-3 py-3 text-xs ${
          isMine ? 'bg-blue-700/50 text-white/90' : 'bg-slate-100 text-slate-600'
        }`}
      >
        <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        <span className="truncate">
          Loading {message.fileName || 'file'} · {formatFileSize(message.fileSize)}
        </span>
      </div>
    );
  }

  if (loadError || !asset) {
    return (
      <div
        className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-xs ${
          isMine ? 'bg-blue-700/50 text-white/90' : 'bg-slate-100 text-slate-600'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <FileIcon className="h-4 w-4 shrink-0" />
          <span className="truncate">{loadError || message.fileName}</span>
        </div>
        <button
          type="button"
          onClick={() => setReloadNonce((n) => n + 1)}
          className="font-semibold underline shrink-0 cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  if (message.kind === 'image') {
    const imgSrc =
      reloadNonce > 0 && !asset.url.startsWith('blob:')
        ? `${asset.url}${asset.url.includes('?') ? '&' : '?'}r=${reloadNonce}`
        : asset.url;

    return (
      <div className="space-y-1.5">
        {imgFailed ? (
          <div className="flex w-full max-w-[280px] sm:max-w-[320px] flex-col items-center justify-center gap-2 rounded-xl bg-slate-900/90 px-4 py-5 text-center text-white">
            <ImageIcon className="h-6 w-6 text-slate-300" />
            <p className="text-xs text-slate-200">Unable to preview image right now.</p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setImgFailed(false);
                  setReloadNonce((n) => n + 1);
                }}
                className="min-h-[34px] rounded-lg bg-white/15 px-3 text-xs font-semibold text-white hover:bg-white/25 cursor-pointer"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => onSaveFile(asset.url, message.fileName, asset.mimeType)}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Save</span>
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onPreviewImage(imgSrc, message.fileName, asset.mimeType)}
            className="block overflow-hidden rounded-xl bg-black/5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <img
              src={imgSrc}
              alt={message.fileName || 'Image attachment'}
              onError={() => setImgFailed(true)}
              className="max-h-72 w-full max-w-[280px] sm:max-w-[320px] object-cover"
            />
          </button>
        )}
        <div
          className={`flex items-center justify-between gap-3 text-[11px] tabular-nums ${
            isMine ? 'text-blue-100' : 'text-slate-500'
          }`}
        >
          <span className="truncate max-w-[180px]">{message.fileName}</span>
          <button
            type="button"
            onClick={() => onSaveFile(asset.url, message.fileName, asset.mimeType)}
            className="inline-flex items-center gap-1 font-medium hover:underline cursor-pointer shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Save</span>
          </button>
        </div>
      </div>
    );
  }

  if (message.kind === 'video') {
    return (
      <VideoAttachmentPlayer
        asset={asset}
        message={message}
        isMine={isMine}
        onSaveFile={onSaveFile}
      />
    );
  }

  if (message.kind === 'audio') {
    return (
      <div className="space-y-1.5 min-w-[220px] sm:min-w-[260px]">
        <audio src={asset.url} controls className="w-full h-10" />
        <div
          className={`flex items-center justify-between gap-3 text-[11px] tabular-nums ${
            isMine ? 'text-blue-100' : 'text-slate-500'
          }`}
        >
          <span className="truncate max-w-[170px]">
            {message.fileName} · {formatFileSize(message.fileSize)}
          </span>
          <button
            type="button"
            onClick={() => onSaveFile(asset.url, message.fileName, asset.mimeType)}
            className="inline-flex items-center gap-1 font-medium hover:underline cursor-pointer shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Save</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onSaveFile(asset.url, message.fileName, asset.mimeType)}
      className={`flex w-full min-w-[210px] items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
        isMine
          ? 'bg-blue-700/60 hover:bg-blue-700/80 text-white'
          : 'bg-slate-100 hover:bg-slate-200/80 text-slate-900'
      }`}
    >
      <div
        className={`flex h-10 w-10 items-center justify-center rounded-lg shrink-0 ${
          isMine ? 'bg-white/15 text-white' : 'bg-white text-blue-600 border border-slate-200'
        }`}
      >
        <FileIcon className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{message.fileName || 'Attachment'}</p>
        <p
          className={`text-[11px] tabular-nums ${
            isMine ? 'text-blue-100' : 'text-slate-500'
          }`}
        >
          {formatFileSize(message.fileSize)}
        </p>
      </div>
      <Download className="h-4 w-4 shrink-0 opacity-80" />
    </button>
  );
}

export function DeviceInbox({
  deviceId,
  deviceName,
  avatar,
  viewerRole,
  onBack,
  headerActions,
  statusBadge,
}: DeviceInboxProps) {
  const [messages, setMessages] = useState<DeviceMessage[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [textInput, setTextInput] = useState('');
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [noticeBanner, setNoticeBanner] = useState<string | null>(null);
  const [confirmDeleteMsgId, setConfirmDeleteMsgId] = useState<string | null>(null);
  const [deletingMsgId, setDeletingMsgId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [syncRetryNonce, setSyncRetryNonce] = useState(0);
  const [syncFailed, setSyncFailed] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; fileName: string; mimeType: string } | null>(
    null,
  );

  const handleDeleteSingleMessage = useCallback(
    async (messageId: string) => {
      if (deletingMsgId) return;
      setDeletingMsgId(messageId);
      setErrorBanner(null);
      try {
        await deleteDeviceMessage(deviceId, messageId);
        setConfirmDeleteMsgId((prev) => (prev === messageId ? null : prev));
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'Failed to delete message.');
      } finally {
        setDeletingMsgId(null);
      }
    },
    [deletingMsgId, deviceId],
  );

  const handleClearAllMessages = useCallback(async () => {
    if (clearingAll) return;
    setClearingAll(true);
    setErrorBanner(null);
    try {
      await clearDeviceInbox(deviceId);
      setConfirmClearAll(false);
      setNoticeBanner('All messages deleted.');
      window.setTimeout(() => setNoticeBanner((prev) => (prev === 'All messages deleted.' ? null : prev)), 3000);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to clear messages.');
    } finally {
      setClearingAll(false);
    }
  }, [clearingAll, deviceId]);

  const handleSaveAttachment = useCallback((url: string, fileName: string, mimeType: string) => {
    void triggerDownload(
      url,
      fileName,
      mimeType,
      (info) => {
        setNoticeBanner(info);
        window.setTimeout(() => setNoticeBanner((prev) => (prev === info ? null : prev)), 3500);
      },
      (errMsg) => setErrorBanner(errMsg),
    );
  }, []);

  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef(0);
  const baselineLoadedRef = useRef(false);
  const seenIncomingIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setMessages([]);
    setLoadingList(true);
    setErrorBanner(null);
    setSyncFailed(false);
    prevCountRef.current = 0;
    baselineLoadedRef.current = false;
    seenIncomingIdsRef.current.clear();

    const unsub = subscribeDeviceMessages(
      deviceId,
      (list) => {
        const incomingSent = list.filter(
          (m) => m.sender !== viewerRole && m.status === 'sent',
        );
        if (!baselineLoadedRef.current) {
          baselineLoadedRef.current = true;
          for (const m of incomingSent) {
            seenIncomingIdsRef.current.add(m.messageId);
          }
        } else {
          let hasNewIncoming = false;
          for (const m of incomingSent) {
            if (!seenIncomingIdsRef.current.has(m.messageId)) {
              seenIncomingIdsRef.current.add(m.messageId);
              hasNewIncoming = true;
            }
          }
          if (hasNewIncoming && typeof document !== 'undefined' && document.visibilityState === 'visible') {
            playInboxPopSound();
          }
        }
        setMessages(list);
        setLoadingList(false);
        setSyncFailed(false);
      },
      (err) => {
        setLoadingList(false);
        setSyncFailed(true);
        setErrorBanner(
          isFirestoreQuotaError(err)
            ? FIRESTORE_QUOTA_MESSAGE
            : 'Unable to sync messages right now.',
        );
      },
    );

    return () => unsub();
  }, [deviceId, viewerRole, syncRetryNonce]);

  useEffect(() => {
    if (messages.length > prevCountRef.current) {
      threadEndRef.current?.scrollIntoView({ behavior: prevCountRef.current === 0 ? 'auto' : 'smooth' });
    }
    prevCountRef.current = messages.length;
  }, [messages.length]);

  const stageIncomingFiles = useCallback((files: FileList | File[]) => {
    const picked = Array.from(files);
    if (picked.length === 0) return;

    const valid: File[] = [];
    for (const file of picked) {
      if (file.size > MAX_MEDIA_FILE_BYTES) {
        const kind = classifyFileKind(file.name, file.type);
        if (kind !== 'image') {
          setErrorBanner(
            `"${file.name}" is ${formatFileSize(file.size)}. Maximum supported file size is 250 MB.`,
          );
          continue;
        }
      }
      valid.push(file);
    }

    if (valid.length > 0) {
      setErrorBanner(null);
      setStagedFiles((prev) => [...prev, ...valid].slice(0, 6));
    }
  }, []);

  const handleSend = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault();
      if (sending) return;

      const trimmedText = textInput.trim();
      if (!trimmedText && stagedFiles.length === 0) return;

      setSending(true);
      setErrorBanner(null);

      try {
        if (stagedFiles.length > 0) {
          const filesToSend = [...stagedFiles];
          const caption = trimmedText;
          setTextInput('');
          setStagedFiles([]);

          for (let i = 0; i < filesToSend.length; i++) {
            const file = filesToSend[i];
            await sendDeviceMediaMessage(
              deviceId,
              viewerRole,
              file,
              i === 0 ? caption : undefined,
              (pct) => setUploadPercent(pct),
              deviceName,
            );
          }
        } else {
          setTextInput('');
          await sendDeviceTextMessage(deviceId, viewerRole, trimmedText, deviceName);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to send message.';
        setErrorBanner(msg);
      } finally {
        setSending(false);
        setUploadPercent(null);
      }
    },
    [deviceId, deviceName, sending, stagedFiles, textInput, viewerRole],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      e.preventDefault();
      stageIncomingFiles(items);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!dragActive) setDragActive(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDragActive(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      stageIncomingFiles(e.dataTransfer.files);
    }
  };

  return (
    <div
      className="relative flex h-full w-full flex-col bg-[#F7F8FA] text-slate-900"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Top Bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 sm:px-5 py-3">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to profiles"
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          {avatar}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-bold text-slate-900">{deviceName}</h2>
              {statusBadge}
            </div>
            <p className="truncate text-xs font-mono text-slate-500">{deviceId}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClearAll((prev) => !prev)}
              aria-label="Clear inbox messages"
              title="Clear messages"
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
            >
              <Trash2 className="h-5 w-5" />
            </button>
          )}
          {headerActions}
        </div>
      </header>

      {confirmClearAll && (
        <div className="z-20 flex flex-wrap items-center justify-between gap-2 border-b border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
          <span className="font-semibold">Delete all messages in this inbox?</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmClearAll(false)}
              disabled={clearingAll}
              className="min-h-[34px] rounded-lg border border-red-200 bg-white px-3 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleClearAllMessages()}
              disabled={clearingAll}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-red-600 px-3 font-semibold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
            >
              {clearingAll && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Delete All</span>
            </button>
          </div>
        </div>
      )}

      {/* Drag & Drop Overlay */}
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-blue-600/10 backdrop-blur-[2px] border-2 border-dashed border-blue-600">
          <div className="rounded-2xl bg-white px-6 py-4 text-center shadow-lg">
            <p className="text-sm font-semibold text-slate-900">Drop photo, video, or file to send</p>
            <p className="mt-1 text-xs text-slate-500">Up to 250 MB per file (Telegram Bot Storage)</p>
          </div>
        </div>
      )}

      {/* Message Thread */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-6 py-4 space-y-3">
        {loadingList ? (
          <div className="flex h-full items-center justify-center py-12 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin mr-2" />
            <span className="text-sm font-medium">Loading messages...</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center py-12 text-center px-4">
            <div className="mb-3">{avatar}</div>
            <p className="text-base font-bold text-slate-900">{deviceName}</p>
            <p className="mt-1 text-xs font-mono text-slate-500">{deviceId}</p>
            <p className="mt-3 max-w-xs text-sm text-slate-500">
              Send a message, photo, video, or file to start the conversation.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = msg.sender === viewerRole;
            const hasMedia =
              msg.kind !== 'text' &&
              (msg.chunkCount > 0 || Boolean(msg.streamUrl) || Boolean(msg.mediaId));
            const timeLabel = formatMessageTime(msg.createdAtMs);

            return (
              <div
                key={msg.messageId}
                className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] sm:max-w-[72%] rounded-2xl px-3.5 py-2.5 shadow-xs ${
                    isMine
                      ? 'bg-blue-600 text-white rounded-br-md'
                      : 'bg-white border border-slate-200 text-slate-900 rounded-bl-md'
                  }`}
                >
                  {hasMedia && (
                    <MessageMediaAttachment
                      deviceId={deviceId}
                      message={msg}
                      isMine={isMine}
                      onPreviewImage={(url, fileName, mimeType) =>
                        setLightbox({ url, fileName, mimeType })
                      }
                      onSaveFile={handleSaveAttachment}
                    />
                  )}

                  {msg.text && (
                    <p
                      className={`whitespace-pre-wrap break-words text-[15px] leading-relaxed ${
                        hasMedia ? 'mt-2' : ''
                      }`}
                    >
                      {msg.text}
                    </p>
                  )}
                </div>
                <div
                  className={`mt-1 flex items-center gap-2 px-1 text-[11px] text-slate-400 ${
                    isMine ? 'flex-row-reverse' : 'flex-row'
                  }`}
                >
                  {timeLabel && <span className="tabular-nums">{timeLabel}</span>}

                  {confirmDeleteMsgId === msg.messageId ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700 border border-red-200">
                      <span>Delete?</span>
                      <button
                        type="button"
                        disabled={deletingMsgId === msg.messageId}
                        onClick={() => void handleDeleteSingleMessage(msg.messageId)}
                        className="font-bold text-red-700 hover:underline cursor-pointer disabled:opacity-50"
                      >
                        {deletingMsgId === msg.messageId ? '...' : 'Yes'}
                      </button>
                      <button
                        type="button"
                        disabled={deletingMsgId === msg.messageId}
                        onClick={() => setConfirmDeleteMsgId(null)}
                        className="text-slate-600 hover:underline cursor-pointer"
                      >
                        No
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteMsgId(msg.messageId)}
                      aria-label="Delete message"
                      title="Delete message"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={threadEndRef} />
      </div>

      {/* Notice / Error / Progress Bar */}
      {noticeBanner && (
        <div className="mx-3 sm:mx-5 mb-2 flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
          <span className="font-medium truncate">{noticeBanner}</span>
          <button
            type="button"
            onClick={() => setNoticeBanner(null)}
            aria-label="Dismiss notice"
            className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-emerald-100 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {errorBanner && (
        <div className="mx-3 sm:mx-5 mb-2 flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
          <span className="font-medium">{errorBanner}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {syncFailed && (
              <button
                type="button"
                onClick={() => setSyncRetryNonce((n) => n + 1)}
                className="min-h-[28px] rounded-lg border border-red-200 bg-white px-2.5 font-semibold text-red-700 hover:bg-red-100 cursor-pointer"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              aria-label="Dismiss error"
              className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-red-100 cursor-pointer shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {uploadPercent !== null && (
        <div className="mx-3 sm:mx-5 mb-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2">
          <div className="flex items-center justify-between text-xs font-medium text-blue-700">
            <span>Sending attachment...</span>
            <span className="tabular-nums">{uploadPercent}%</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-blue-100">
            <div
              className="h-full bg-blue-600 transition-all duration-150"
              style={{ width: `${uploadPercent}%` }}
            />
          </div>
        </div>
      )}

      {/* Staged Media Preview */}
      {stagedFiles.length > 0 && (
        <div className="border-t border-slate-200 bg-white px-3 sm:px-5 pt-2.5 pb-1 flex items-center gap-2 overflow-x-auto">
          {stagedFiles.map((file, idx) => {
            const kind = classifyFileKind(file.name, file.type);
            return (
              <div
                key={`${file.name}-${idx}`}
                className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 shrink-0 max-w-[220px]"
              >
                {kind === 'image' ? (
                  <ImageIcon className="h-4 w-4 text-blue-600 shrink-0" />
                ) : kind === 'video' ? (
                  <Film className="h-4 w-4 text-blue-600 shrink-0" />
                ) : kind === 'audio' ? (
                  <FileAudio className="h-4 w-4 text-blue-600 shrink-0" />
                ) : (
                  <FileIcon className="h-4 w-4 text-blue-600 shrink-0" />
                )}
                <span className="truncate font-medium">{file.name}</span>
                <span className="text-slate-400 tabular-nums shrink-0">
                  {formatFileSize(file.size)}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setStagedFiles((prev) => prev.filter((_, itemIdx) => itemIdx !== idx))
                  }
                  aria-label={`Remove ${file.name}`}
                  className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-slate-200 text-slate-500 cursor-pointer shrink-0"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => void handleSend(e)}
        className="sticky bottom-0 z-20 flex items-end gap-1.5 sm:gap-2 border-t border-slate-200 bg-white px-2.5 sm:px-4 py-2.5"
      >
        <input
          ref={mediaInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) stageIncomingFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) stageIncomingFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          onClick={() => mediaInputRef.current?.click()}
          disabled={sending}
          aria-label="Send photo or video"
          title="Photo or Video"
          className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 hover:text-blue-600 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
        >
          <ImageIcon className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={sending}
          aria-label="Attach media or file"
          title="Attach File"
          className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 hover:text-blue-600 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
        >
          <Paperclip className="h-5 w-5" />
        </button>

        <textarea
          value={textInput}
          onChange={(e) => setTextInput(e.target.value.slice(0, MAX_MESSAGE_TEXT_LENGTH))}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          rows={1}
          placeholder={stagedFiles.length > 0 ? 'Add a caption...' : 'Write a message...'}
          className="min-h-[44px] max-h-32 flex-1 resize-none rounded-xl border border-slate-200 bg-[#F7F8FA] px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
        />

        <button
          type="submit"
          disabled={sending || (!textInput.trim() && stagedFiles.length === 0)}
          aria-label="Send message"
          className="flex h-11 min-w-[44px] items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0 whitespace-nowrap"
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          <span className="hidden sm:inline">Send</span>
        </button>
      </form>

      {/* Lightbox for full-size image viewing */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/90 backdrop-blur-sm"
          onClick={() => setLightbox(null)}
        >
          <div
            className="flex items-center justify-between gap-4 px-4 py-3 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="truncate text-sm font-medium">{lightbox.fileName}</p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  handleSaveAttachment(lightbox.url, lightbox.fileName, lightbox.mimeType)
                }
                className="flex h-11 items-center gap-1.5 rounded-xl bg-white/15 px-3.5 text-sm font-medium text-white hover:bg-white/25 cursor-pointer"
              >
                <Download className="h-4 w-4" />
                <span>Save</span>
              </button>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                aria-label="Close preview"
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>
          <div className="flex flex-1 items-center justify-center p-4 overflow-hidden">
            <img
              src={lightbox.url}
              alt={lightbox.fileName}
              onClick={(e) => e.stopPropagation()}
              className="max-h-full max-w-full object-contain rounded-lg"
            />
          </div>
        </div>
      )}
    </div>
  );
}

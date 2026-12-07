import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  Code2,
  Crown,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Loader2,
  Megaphone,
  Radio,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  deleteDeviceAd,
  pushDeviceAd,
  resetProfileOverride,
  saveProfileOverride,
  setDeviceAdActive,
  subscribeDeviceAds,
  uploadProfileAvatarAsset,
  uploadProfileVideoAsset,
  type DeviceAd,
  type DeviceAdKind,
} from '../lib/adminFeatures';
import { resolveApiUrl, type TelegramStorageStatus } from '../lib/apiBase';
import { type DiscoverPersona, type ProfileOverride } from '../lib/discoverProfiles';
import { type DeviceProfile } from '../lib/firebaseWebRtc';
import { FIRESTORE_QUOTA_MESSAGE, isFirestoreQuotaError } from '../lib/firebase';

export function TargetAdModal({
  device,
  personas,
  onClose,
}: {
  device: DeviceProfile;
  personas: DiscoverPersona[];
  onClose: () => void;
}) {
  const [ads, setAds] = useState<DeviceAd[]>([]);
  const [kind, setKind] = useState<DeviceAdKind>('image');
  const [title, setTitle] = useState('');
  const [targetProfileId, setTargetProfileId] = useState('');
  const [clickUrl, setClickUrl] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [htmlMarkup, setHtmlMarkup] = useState(
    '<!DOCTYPE html>\n<html>\n<body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;font-family:sans-serif;text-align:center;padding:24px;">\n  <div>\n    <h2 style="margin:0 0 8px;">Special Offer</h2>\n    <p style="margin:0;opacity:0.85;">Welcome to Chat meet!</p>\n  </div>\n</body>\n</html>',
  );
  const [progress, setProgress] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeDeviceAds(
      device.deviceId,
      (list) => setAds(list),
      (err) => {
        if (isFirestoreQuotaError(err)) {
          setErrorMsg(FIRESTORE_QUOTA_MESSAGE);
        }
      },
    );
    return () => unsub();
  }, [device.deviceId]);

  const handleHtmlFilePick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const content = await f.text();
      setHtmlMarkup(content);
      setErrorMsg(null);
    } catch {
      setErrorMsg('Failed to read HTML file.');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const res = await pushDeviceAd({
        deviceId: device.deviceId,
        targetProfileId,
        kind,
        title,
        mediaFile,
        htmlMarkup,
        clickUrl,
        onProgress: (p) => setProgress(p),
      });
      setMediaFile(null);
      setTitle('');
      setClickUrl('');
      setStatusMsg(
        res.storage === 'telegram'
          ? 'Ad pushed to device via Telegram Bot Storage.'
          : 'Ad pushed live to target device.',
      );
    } catch (err) {
      setErrorMsg(
        isFirestoreQuotaError(err)
          ? FIRESTORE_QUOTA_MESSAGE
          : err instanceof Error
            ? err.message
            : 'Failed to send ad.',
      );
    } finally {
      setSubmitting(false);
      setProgress(null);
    }
  };

  const profileOptions = useMemo(() => personas.slice(0, 100), [personas]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
              <Megaphone className="h-4 w-4 text-blue-600 shrink-0" />
              <span className="truncate">Send Ad to {device.name}</span>
            </h2>
            <p className="text-xs font-mono text-slate-500">{device.deviceId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'image', label: 'Image Ad', icon: ImageIcon },
                  { id: 'video', label: 'Video Ad', icon: Film },
                  { id: 'html', label: 'HTML Page', icon: Code2 },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = kind === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setKind(item.id);
                      setMediaFile(null);
                      setErrorMsg(null);
                    }}
                    className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Ad Title (optional)
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  placeholder="Promo banner title"
                  className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#F7F8FA] px-3 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Target Profile Scope
                </label>
                <select
                  value={targetProfileId}
                  onChange={(e) => setTargetProfileId(e.target.value)}
                  className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#F7F8FA] px-3 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="">All active profiles on device</option>
                  {profileOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      #{String(p.profileNumber).padStart(4, '0')} · {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {kind === 'html' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700">
                    HTML Page Markup (sandboxed iframe on phone)
                  </label>
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    <span>Load .html file</span>
                    <input
                      type="file"
                      accept=".html,.htm,text/html"
                      className="hidden"
                      onChange={(e) => void handleHtmlFilePick(e)}
                    />
                  </label>
                </div>
                <textarea
                  value={htmlMarkup}
                  onChange={(e) => setHtmlMarkup(e.target.value)}
                  rows={6}
                  className="w-full rounded-xl border border-slate-200 bg-[#F7F8FA] p-3 text-xs font-mono text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {kind === 'image'
                    ? 'Select Ad Image (PNG, JPG, WebP)'
                    : 'Select Ad Video (MP4/WebM up to 250 MB)'}
                </label>
                <label className="flex min-h-[56px] w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-xs font-medium text-slate-700 hover:border-blue-400 hover:bg-blue-50/40 cursor-pointer">
                  <Upload className="h-4 w-4 text-blue-600 shrink-0" />
                  <span className="truncate">
                    {mediaFile
                      ? `${mediaFile.name} (${(mediaFile.size / (1024 * 1024)).toFixed(2)} MB)`
                      : `Choose ${kind} file`}
                  </span>
                  <input
                    type="file"
                    accept={kind === 'image' ? 'image/*' : 'video/*'}
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setMediaFile(f);
                      setErrorMsg(null);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Optional Click URL (https://...)
              </label>
              <input
                type="url"
                value={clickUrl}
                onChange={(e) => setClickUrl(e.target.value)}
                placeholder="https://example.com"
                className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#F7F8FA] px-3 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            {progress !== null && (
              <div className="space-y-1">
                <div className="flex justify-between text-xs font-medium text-blue-700">
                  <span>Uploading ad media...</span>
                  <span className="tabular-nums">{progress}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-blue-100">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            )}

            {errorMsg && (
              <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {errorMsg}
              </p>
            )}
            {statusMsg && (
              <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
                {statusMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              <span>{submitting ? 'Pushing Ad...' : 'Push Ad to Device'}</span>
            </button>
          </form>

          {ads.length > 0 && (
            <div className="border-t border-slate-200 pt-4 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                Sent Ads ({ads.length})
              </h3>
              <div className="space-y-2">
                {ads.map((ad) => (
                  <div
                    key={ad.adId}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-900">
                        [{ad.kind.toUpperCase()}] {ad.title || ad.adId}
                      </p>
                      <p className="truncate text-slate-500">
                        {ad.targetProfileId ? `Target: ${ad.targetProfileId}` : 'All profiles'} ·{' '}
                        {ad.active ? 'Showing on device' : 'Dismissed / Hidden'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void setDeviceAdActive(device.deviceId, ad.adId, !ad.active)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        {ad.active ? 'Hide' : 'Show'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteDeviceAd(device.deviceId, ad.adId)}
                        aria-label="Delete ad"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ProfileManagerPanel({
  personas,
  overrides,
  telegramStatus,
}: {
  personas: DiscoverPersona[];
  overrides: Record<string, ProfileOverride>;
  telegramStatus: TelegramStorageStatus | null;
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyCustomized, setOnlyCustomized] = useState(false);
  const [onlyLive, setOnlyLive] = useState(false);
  const [page, setPage] = useState(1);
  const [editingPersona, setEditingPersona] = useState<DiscoverPersona | null>(null);

  const PAGE_SIZE = 24;

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return personas.filter((p) => {
      const ov = overrides[p.id];
      if (onlyCustomized && !ov) return false;
      if (onlyLive && !ov?.videoUrl) return false;
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        String(p.profileNumber) === q ||
        p.name.toLowerCase().includes(q) ||
        p.region.toLowerCase().includes(q) ||
        p.language.toLowerCase().includes(q)
      );
    });
  }, [personas, overrides, searchQuery, onlyCustomized, onlyLive]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const customizedCount = Object.keys(overrides).length;
  const liveCount = useMemo(
    () => Object.values(overrides).filter((ov) => Boolean(ov.videoUrl)).length,
    [overrides],
  );

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search 1,000 profiles by number (e.g. 25), name, region..."
              className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#F7F8FA] pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setOnlyLive((prev) => !prev);
                setPage(1);
              }}
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                onlyLive
                  ? 'border-rose-600 bg-rose-50 text-rose-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              <span>Live ({liveCount})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOnlyCustomized((prev) => !prev);
                setPage(1);
              }}
              className={`min-h-[42px] rounded-xl border px-3.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                onlyCustomized
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Customized ({customizedCount})
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-500">
          <span className="tabular-nums">
            Showing {pageItems.length} of {filtered.length} profiles (Total {personas.length})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              Prev
            </button>
            <span className="font-mono tabular-nums">
              {safePage}/{totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {pageItems.map((persona) => {
          const ov = overrides[persona.id];
          const isLiveVideo = Boolean(ov?.videoUrl);
          return (
            <div
              key={persona.id}
              className={`flex items-center gap-3 rounded-2xl border bg-white p-3.5 shadow-xs ${
                isLiveVideo
                  ? 'border-rose-300 ring-1 ring-rose-100'
                  : ov
                    ? 'border-blue-300 ring-1 ring-blue-100'
                    : 'border-slate-200'
              }`}
            >
              <div className="relative h-14 w-14 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 shrink-0">
                <img
                  src={persona.avatarUrl}
                  alt={persona.name}
                  className="h-full w-full object-cover"
                />
                {isLiveVideo && (
                  <span className="absolute top-1 left-1 inline-flex items-center gap-0.5 rounded bg-rose-600 px-1 py-0.5 text-[9px] font-bold text-white shadow-xs">
                    LIVE
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-mono font-semibold text-slate-400">
                    #{String(persona.profileNumber).padStart(4, '0')}
                  </span>
                  {isLiveVideo && (
                    <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                      <Crown className="h-2.5 w-2.5 text-amber-500" />
                      <span>LIVE · 30s</span>
                    </span>
                  )}
                </div>
                <p className="truncate text-sm font-bold text-slate-900">{persona.name}</p>
                <p className="truncate text-xs text-slate-500">{persona.caption}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPersona(persona)}
                className={`min-h-[38px] rounded-xl px-3 text-xs font-semibold text-white cursor-pointer shrink-0 whitespace-nowrap ${
                  isLiveVideo ? 'bg-rose-600 hover:bg-rose-700' : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {isLiveVideo ? 'Live Video' : 'Upload'}
              </button>
            </div>
          );
        })}
      </div>

      {editingPersona && (
        <ProfileEditModal
          persona={editingPersona}
          override={overrides[editingPersona.id] ?? null}
          telegramStatus={telegramStatus}
          onClose={() => setEditingPersona(null)}
        />
      )}
    </div>
  );
}

function ProfileEditModal({
  persona,
  override,
  telegramStatus,
  onClose,
}: {
  persona: DiscoverPersona;
  override: ProfileOverride | null;
  telegramStatus: TelegramStorageStatus | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(override?.name || persona.name);
  const [caption, setCaption] = useState(override?.caption || persona.caption);
  const [avatarUrl, setAvatarUrl] = useState(override?.avatarUrl || persona.avatarUrl);
  const [avatarTelegramFileId, setAvatarTelegramFileId] = useState(
    override?.avatarTelegramFileId || '',
  );
  const [videoUrl, setVideoUrl] = useState(override?.videoUrl || '');
  const [videoTelegramFileId, setVideoTelegramFileId] = useState(
    override?.videoTelegramFileId || '',
  );
  const [videoFileName, setVideoFileName] = useState(override?.videoFileName || '');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [videoProgress, setVideoProgress] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleAvatarUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingAvatar(true);
    setError(null);
    setNotice(null);
    try {
      const res = await uploadProfileAvatarAsset(file);
      setAvatarUrl(res.avatarUrl);
      setAvatarTelegramFileId(res.avatarTelegramFileId);
      setNotice(
        res.storage === 'telegram'
          ? 'Profile photo uploaded to Telegram Storage & compressed.'
          : 'Profile photo ready. Tap Save Profile to publish to app.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process avatar photo.');
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleVideoUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingVideo(true);
    setVideoProgress(5);
    setError(null);
    setNotice(null);
    try {
      const res = await uploadProfileVideoAsset(file, (pct) => setVideoProgress(pct));
      const nextVideoUrl = res.streamUrl;
      const nextTgId = res.telegramFileId || '';
      const nextFileName = res.fileName;
      setVideoUrl(nextVideoUrl);
      setVideoTelegramFileId(nextTgId);
      setVideoFileName(nextFileName);

      // Immediately broadcast live to target profile in app
      await saveProfileOverride({
        profileId: persona.id,
        name: name.trim() || persona.name,
        caption,
        avatarUrl,
        avatarTelegramFileId,
        videoUrl: nextVideoUrl,
        videoTelegramFileId: nextTgId,
        videoFileName: nextFileName,
      });

      setNotice(
        res.storage === 'telegram'
          ? 'Live video published via Telegram Bot Storage! Broadcasting 30s preview & full call video on app.'
          : 'Live video uploaded & broadcasting to target profile on app!',
      );
    } catch (err) {
      setError(
        isFirestoreQuotaError(err)
          ? FIRESTORE_QUOTA_MESSAGE
          : err instanceof Error
            ? err.message
            : 'Failed to upload video.',
      );
    } finally {
      setUploadingVideo(false);
      setVideoProgress(null);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await saveProfileOverride({
        profileId: persona.id,
        name,
        caption,
        avatarUrl,
        avatarTelegramFileId,
        videoUrl,
        videoTelegramFileId,
        videoFileName,
      });
      setNotice('Profile saved and synced live to all devices!');
    } catch (err) {
      setError(
        isFirestoreQuotaError(err)
          ? FIRESTORE_QUOTA_MESSAGE
          : err instanceof Error
            ? err.message
            : 'Failed to save profile.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await resetProfileOverride(persona.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset profile.');
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold text-slate-900">
              Edit #{String(persona.profileNumber).padStart(4, '0')} · {persona.name}
            </h2>
            <p className="text-xs font-mono text-slate-500">{persona.id}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="flex-1 overflow-y-auto p-5 space-y-4">
          {telegramStatus && !telegramStatus.ready && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {!telegramStatus.configured
                ? 'Telegram Bot Storage token not configured in Settings -> Secrets yet. Profile photos still sync inline; videos use temporary local stream fallback until set.'
                : 'Send /start to @bdarmyyy_bot on Telegram so uploaded videos save directly to Telegram Bot Storage.'}
            </div>
          )}

          <div className="flex items-center gap-4">
            <div className="h-20 w-20 overflow-hidden rounded-full border-2 border-slate-200 bg-slate-100 shrink-0 flex items-center justify-center">
              {avatarUrl ? (
                <img src={avatarUrl} alt={name} className="h-full w-full object-cover" />
              ) : (
                <User className="h-8 w-8 text-slate-400" />
              )}
            </div>
            <label className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer">
              {uploadingAvatar ? (
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
              ) : (
                <ImageIcon className="h-4 w-4 text-blue-600" />
              )}
              <span>{uploadingAvatar ? 'Processing photo...' : 'Upload Profile Photo'}</span>
              <input
                type="file"
                accept="image/*"
                disabled={uploadingAvatar}
                className="hidden"
                onChange={(e) => void handleAvatarUpload(e)}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Profile Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                required
                className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#F7F8FA] px-3 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Status Caption
              </label>
              <input
                type="text"
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                maxLength={160}
                className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-[#F7F8FA] px-3 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <Radio className="h-3.5 w-3.5 text-rose-600" />
                <span>Live Broadcast Video (30s frame preview + full call video)</span>
              </span>
              {videoUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setVideoUrl('');
                    setVideoTelegramFileId('');
                    setVideoFileName('');
                  }}
                  className="text-xs font-medium text-red-600 hover:underline cursor-pointer"
                >
                  Stop / Clear
                </button>
              )}
            </div>

            <label className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:border-rose-400 cursor-pointer">
              {uploadingVideo ? (
                <Loader2 className="h-4 w-4 animate-spin text-rose-600" />
              ) : (
                <Film className="h-4 w-4 text-rose-600" />
              )}
              <span className="truncate">
                {uploadingVideo
                  ? 'Uploading live video...'
                  : videoFileName || (videoUrl ? 'Replace Live Video' : 'Upload Live Video (MP4 up to 250 MB)')}
              </span>
              <input
                type="file"
                accept="video/*"
                disabled={uploadingVideo}
                className="hidden"
                onChange={(e) => void handleVideoUpload(e)}
              />
            </label>

            {videoProgress !== null && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-rose-100">
                <div
                  className="h-full bg-rose-600 transition-all duration-150"
                  style={{ width: `${videoProgress}%` }}
                />
              </div>
            )}

            {videoUrl && (
              <div className="space-y-1.5 pt-1">
                <div className="relative overflow-hidden rounded-lg bg-black">
                  <video
                    src={resolveApiUrl(videoUrl)}
                    controls
                    playsInline
                    preload="metadata"
                    className="max-h-40 w-full bg-black"
                  />
                  <div className="pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white shadow">
                    <Radio className="h-3 w-3" />
                    <span>LIVE</span>
                  </div>
                </div>
                <p className="truncate text-[11px] font-mono text-slate-500">
                  {videoTelegramFileId ? `Telegram ID: ${videoTelegramFileId}` : videoUrl}
                </p>
              </div>
            )}
          </div>

          {error && (
            <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              {error}
            </p>
          )}
          {notice && (
            <p className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{notice}</span>
            </p>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            {override ? (
              <button
                type="button"
                onClick={() => void handleReset()}
                disabled={saving}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset</span>
              </button>
            ) : (
              <span />
            )}

            <button
              type="submit"
              disabled={saving || uploadingAvatar || uploadingVideo}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Save Profile</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function DeviceAdOverlay({
  ad,
  onDismiss,
}: {
  ad: DeviceAd;
  onDismiss: () => void;
}) {
  const safeClickHref = /^https?:\/\/.+/i.test(ad.clickUrl) ? ad.clickUrl : '';
  const imageSrc = ad.inlineContent || (ad.mediaUrl ? resolveApiUrl(ad.mediaUrl) : '');
  const videoSrc = ad.mediaUrl ? resolveApiUrl(ad.mediaUrl) : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="relative flex max-h-[88dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl bg-white text-slate-900 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-blue-600">
              Sponsored Message
            </p>
            {ad.title && <p className="truncate text-sm font-bold text-slate-900">{ad.title}</p>}
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close ad"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto bg-slate-950">
          {ad.kind === 'html' ? (
            <iframe
              title={ad.title || 'Sponsored HTML Ad'}
              sandbox="allow-scripts"
              srcDoc={ad.inlineContent}
              className="h-[380px] w-full border-0 bg-white"
            />
          ) : ad.kind === 'video' ? (
            <video
              src={videoSrc}
              controls
              autoPlay
              playsInline
              className="max-h-[420px] w-full bg-black object-contain"
            />
          ) : (
            <img
              src={imageSrc}
              alt={ad.title || 'Sponsored image'}
              className="max-h-[440px] w-full object-contain bg-black"
            />
          )}
        </div>

        {(safeClickHref || ad.title) && (
          <div className="flex items-center justify-between gap-3 border-t border-slate-100 bg-white px-4 py-3">
            <button
              type="button"
              onClick={onDismiss}
              className="min-h-[40px] rounded-xl border border-slate-200 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Close
            </button>
            {safeClickHref && (
              <a
                href={safeClickHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <span>Learn More</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

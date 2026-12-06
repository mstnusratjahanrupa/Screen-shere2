import { MessageCircle, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { DeviceMessage } from '../lib/deviceInbox';
import { formatSmsPreview } from '../lib/smsNotifier';

interface SmsToastBannerProps {
  title: string;
  subtitle?: string;
  message: DeviceMessage;
  avatar: ReactNode;
  onOpen: () => void;
  onDismiss: () => void;
}

export function SmsToastBanner({
  title,
  subtitle,
  message,
  avatar,
  onOpen,
  onDismiss,
}: SmsToastBannerProps) {
  const preview = formatSmsPreview(message);

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-3 left-1/2 z-50 w-[calc(100%-1.5rem)] max-w-md -translate-x-1/2"
    >
      <div className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-white/95 p-3 shadow-xl backdrop-blur-md ring-1 ring-black/5">
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
        >
          <div className="relative shrink-0">
            {avatar}
            <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-white">
              <MessageCircle className="h-2.5 w-2.5" />
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <p className="truncate text-sm font-bold text-slate-900">{title}</p>
              {subtitle && (
                <span className="truncate text-[11px] font-mono text-slate-400">{subtitle}</span>
              )}
              <span className="ml-auto text-[11px] font-semibold text-emerald-600 shrink-0">
                now
              </span>
            </div>
            <p className="mt-0.5 truncate text-sm text-slate-700">{preview}</p>
          </div>
        </button>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors cursor-pointer shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

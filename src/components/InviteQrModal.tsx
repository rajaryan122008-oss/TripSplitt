import React, { useEffect, useState } from 'react';
import {
  buildTripInviteUrl,
  normalizeBaseOrigin,
  type InviteConfigResponse,
  type ResolvedShareOrigin,
} from '../shared/shareUrl.ts';
import type { Trip } from '../shared/types.ts';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  GlobeIcon,
  QrCodeIcon,
  ShareIcon,
} from './Icons.tsx';

interface QrCodeGraphicProps {
  value: string;
  size?: number;
  alt?: string;
  className?: string;
}

export function QrCodeGraphic({
  value,
  size = 160,
  alt = 'Trip invite QR code',
  className = '',
}: QrCodeGraphicProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);

    import('qrcode')
      .then((mod) =>
        mod.default.toDataURL(value, {
          width: size * 2,
          margin: 3,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#0f172a',
            light: '#ffffff',
          },
        })
      )
      .then((url) => {
        if (!cancelled) {
          setDataUrl(url);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (failed) {
    return (
      <div
        className={`rounded-lg flex items-center justify-center border border-[var(--border-strong)] bg-white text-[#0f172a] text-[11px] font-mono-tabular p-3 text-center ${className}`}
        style={{ width: size, height: size }}
      >
        QR unavailable
      </div>
    );
  }

  if (!dataUrl) {
    return (
      <div
        className={`rounded-lg flex items-center justify-center border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)] text-[11px] font-mono-tabular ${className}`}
        style={{ width: size, height: size }}
      >
        Generating QR...
      </div>
    );
  }

  return (
    <div className={`rounded-lg bg-white p-1.5 border border-[var(--border-strong)] shadow-xs inline-block ${className}`}>
      <img
        src={dataUrl}
        alt={alt}
        width={size}
        height={size}
        className="block rounded-sm"
      />
    </div>
  );
}

export async function downloadTripQrPng(shareUrl: string, joinCode: string): Promise<void> {
  try {
    const QRCode = (await import('qrcode')).default;
    const dataUrl = await QRCode.toDataURL(shareUrl, {
      width: 720,
      margin: 4,
      errorCorrectionLevel: 'H',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${joinCode}_invite_qr.png`;
    link.click();
  } catch {
    // Ignore PNG generation error gracefully
  }
}

interface InviteModalProps {
  trip: Trip;
  resolvedShare?: ResolvedShareOrigin;
  inviteConfig?: InviteConfigResponse | null;
  customShareOrigin?: string;
  onChangeCustomShareOrigin?: (nextOrigin: string) => void;
  onClose: () => void;
  onNotify?: (kind: 'success' | 'info' | 'error', text: string) => void;
}

export function InviteModal({
  trip,
  resolvedShare,
  inviteConfig,
  customShareOrigin = '',
  onChangeCustomShareOrigin,
  onClose,
  onNotify,
}: InviteModalProps) {
  const hasUsableOrigin = Boolean(resolvedShare?.origin);
  const isExternalReady = Boolean(resolvedShare?.isExternalReady && hasUsableOrigin);
  const shareUrl = hasUsableOrigin
    ? buildTripInviteUrl(resolvedShare!.origin, trip.joinCode)
    : `https://YOUR-PUBLISHED-DOMAIN/join/${encodeURIComponent(trip.joinCode)}`;

  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | null>(null);
  const [downloadedQr, setDownloadedQr] = useState(false);
  const [showHostEditor, setShowHostEditor] = useState(!isExternalReady);
  const [draftOrigin, setDraftOrigin] = useState(customShareOrigin);
  const [originError, setOriginError] = useState<string | null>(null);

  useEffect(() => {
    setDraftOrigin(customShareOrigin);
  }, [customShareOrigin]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleCopy = async (text: string, key: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify?.(
        key === 'link' && !hasUsableOrigin ? 'info' : 'success',
        key === 'code'
          ? `Copied join code ${trip.joinCode}`
          : hasUsableOrigin
            ? 'External invite link copied'
            : 'Copied template URL — publish app or set your HTTPS domain first'
      );
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      onNotify?.('error', 'Clipboard permission blocked by browser');
    }
  };

  const handleNativeShare = async () => {
    if (!hasUsableOrigin) return;
    if (!canNativeShare) {
      await handleCopy(shareUrl, 'link');
      return;
    }
    try {
      await navigator.share({
        title: `Join ${trip.name} on TripSplit`,
        text: `Join our ${trip.name} trip (${trip.joinCode}) to view the route and split expenses:`,
        url: shareUrl,
      });
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        await handleCopy(shareUrl, 'link');
      }
    }
  };

  const handleDownloadQr = async () => {
    if (!hasUsableOrigin) {
      onNotify?.('error', 'Deploy the app over HTTPS or enter your public base URL first.');
      return;
    }
    await downloadTripQrPng(shareUrl, trip.joinCode);
    setDownloadedQr(true);
    onNotify?.('success', `Saved high-resolution QR image for ${trip.joinCode}`);
    window.setTimeout(() => setDownloadedQr(false), 2200);
  };

  const handleSaveCustomOrigin = (e: React.FormEvent) => {
    e.preventDefault();
    setOriginError(null);
    const trimmed = draftOrigin.trim();
    if (!trimmed) {
      onChangeCustomShareOrigin?.('');
      onNotify?.('info', 'Restored auto-detected share URL');
      return;
    }
    const normalized = normalizeBaseOrigin(trimmed);
    if (!normalized) {
      setOriginError('Enter a valid https:// deployment URL (e.g. https://tripsplit-app.run.app).');
      return;
    }
    const parsedHost = new URL(normalized).hostname;
    if (parsedHost.startsWith('ais-dev-')) {
      setOriginError('Private ais-dev preview URLs do not work on external devices. Use your published/shared HTTPS URL.');
      return;
    }
    onChangeCustomShareOrigin?.(normalized);
    setDraftOrigin(normalized);
    setShowHostEditor(false);
    onNotify?.('success', 'Updated public invite base URL');
  };

  const candidatePresets = Array.from(
    new Set(
      [
        inviteConfig?.isPubliclyAccessible ? inviteConfig.recommendedOrigin : null,
        ...(inviteConfig?.lanOrigins || []),
      ].filter((u): u is string => Boolean(u))
    )
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Invite travelers to ${trip.name}`}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-sm overflow-y-auto p-3 sm:p-6 flex items-center justify-center no-print"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl surface-modal animate-modal-enter p-5 sm:p-6 space-y-5 my-auto"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-semibold text-[var(--accent-ink)]">
              <QrCodeIcon className="w-3.5 h-3.5" />
              Invite Friends to Trip
            </div>
            <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[var(--ink-primary)] mt-1">
              {trip.name}
            </h2>
            <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
              Share via scannable QR code, WhatsApp/SMS invite link, or 8-character trip join code.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invite dialog"
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2 min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <CloseIcon className="w-4 h-4" />
          </button>
        </div>

        {/* Honest Deployment / External Accessibility Status */}
        <div
          className={`rounded-xl border p-3.5 text-xs space-y-2.5 ${
            isExternalReady
              ? 'border-[var(--sage-ink)]/40 bg-[var(--sage-tint)]/30 text-[var(--ink-primary)]'
              : 'border-[var(--warning-ink)]/55 bg-[var(--warning-tint)]/30 text-[var(--ink-primary)]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              {isExternalReady ? (
                <CheckCircleIcon className="w-4 h-4 text-[var(--sage-ink)] shrink-0 mt-0.5" />
              ) : (
                <AlertTriangleIcon className="w-4 h-4 text-[var(--warning-ink)] shrink-0 mt-0.5" />
              )}
              <div className="space-y-1 min-w-0">
                <div className="font-bold">
                  {isExternalReady
                    ? 'Public HTTPS link active — works on Android, iPhone & any network'
                    : resolvedShare?.mode === 'lan'
                      ? 'Local Wi-Fi network only — deploy over HTTPS for external cellular networks'
                      : 'Public deployment required — private preview cannot open on phones'}
                </div>
                {resolvedShare?.warning && (
                  <p className="text-[11px] text-[var(--ink-secondary)] leading-relaxed">
                    {resolvedShare.warning}
                  </p>
                )}
              </div>
            </div>
            {onChangeCustomShareOrigin && (
              <button
                type="button"
                onClick={() => {
                  setOriginError(null);
                  setShowHostEditor((v) => !v);
                }}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              >
                {showHostEditor ? 'Hide Domain Settings' : 'Set Public Domain'}
              </button>
            )}
          </div>

          {showHostEditor && onChangeCustomShareOrigin && (
            <form onSubmit={handleSaveCustomOrigin} className="pt-2.5 border-t border-[var(--border-hairline)] space-y-2">
              <label className="block text-[11px] font-medium text-[var(--ink-secondary)]">
                Public HTTPS Deployment URL (automatically detected once published/deployed, or paste manually)
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={draftOrigin}
                  onChange={(e) => setDraftOrigin(e.target.value)}
                  placeholder="https://your-published-domain.run.app"
                  className="flex-1 min-w-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[40px] text-base sm:text-xs font-mono-tabular text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)]"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    className="rounded-lg bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3.5 py-2 min-h-[40px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer whitespace-nowrap"
                  >
                    Apply Domain
                  </button>
                  {customShareOrigin && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeCustomShareOrigin('');
                        setDraftOrigin('');
                        setOriginError(null);
                        onNotify?.('info', 'Reset to auto-detected deployment URL');
                      }}
                      className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 min-h-[40px] text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer whitespace-nowrap"
                    >
                      Auto
                    </button>
                  )}
                </div>
              </div>
              {candidatePresets.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="text-[10px] text-[var(--ink-muted)]">Detected:</span>
                  {candidatePresets.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setDraftOrigin(preset);
                        onChangeCustomShareOrigin(preset);
                        setOriginError(null);
                      }}
                      className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-mono-tabular text-[var(--accent-ink)] hover:bg-[var(--bg-hover)] cursor-pointer truncate max-w-[260px]"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              )}
              {originError && (
                <p className="text-[11px] text-[var(--danger-ink)] font-medium">{originError}</p>
              )}
            </form>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-center">
          {/* QR Code Panel */}
          <div className="sm:col-span-5 rounded-lg flex flex-col items-center border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-3">
            {hasUsableOrigin ? (
              <QrCodeGraphic
                value={shareUrl}
                size={172}
                alt={`QR code to join ${trip.name}`}
              />
            ) : (
              <div className="w-[172px] h-[172px] rounded-lg border border-dashed border-[var(--warning-ink)]/60 bg-[var(--bg-elevated)]/60 p-4 flex flex-col items-center justify-center text-center space-y-2">
                <GlobeIcon className="w-7 h-7 text-[var(--warning-ink)]" />
                <div className="text-xs font-bold text-[var(--ink-primary)]">
                  Deploy for Public QR
                </div>
                <p className="text-[10px] text-[var(--ink-secondary)] leading-snug">
                  Publish this app or paste your HTTPS URL above to generate a phone-scannable QR code.
                </p>
              </div>
            )}
            <div className="text-center">
              <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                {hasUsableOrigin ? 'Scan with Android or iPhone camera' : 'Waiting for public HTTPS URL'}
              </div>
              <div className="font-mono-tabular text-xs font-semibold text-[var(--accent-ink)] mt-0.5">
                {trip.joinCode}
              </div>
            </div>
            <button
              type="button"
              disabled={!hasUsableOrigin}
              onClick={handleDownloadQr}
              className="w-full rounded-md inline-flex items-center justify-center gap-1.5 bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3 py-2 min-h-[42px] text-xs font-semibold hover:bg-[var(--accent-bg-hover)] disabled:opacity-45 transition-colors duration-150 cursor-pointer"
            >
              <DownloadIcon className="w-3.5 h-3.5" />
              {downloadedQr ? 'High-Res QR Saved' : 'Download QR (.png)'}
            </button>
          </div>

          {/* Code & Link Options */}
          <div className="sm:col-span-7 space-y-4">
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
              <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                Option 1: Trip Join Code
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono-tabular text-xl font-bold text-[var(--accent-ink)] tracking-wide">
                  {trip.joinCode}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy(trip.joinCode, 'code')}
                  className="rounded-md inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[40px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  {copiedKey === 'code' ? <CheckIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" /> : <CopyIcon className="w-3.5 h-3.5" />}
                  {copiedKey === 'code' ? 'Code Copied' : 'Copy Code'}
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                  Option 2: Direct External Join Link
                </span>
                {!hasUsableOrigin && (
                  <span className="text-[10px] font-mono-tabular font-semibold text-[var(--warning-ink)]">
                    Deploy required
                  </span>
                )}
              </div>
              <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] font-mono-tabular text-[var(--ink-primary)] break-all">
                {shareUrl}
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  disabled={!hasUsableOrigin}
                  onClick={() => handleCopy(shareUrl, 'link')}
                  className="flex-1 rounded-md inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--accent-ink)] px-3 py-2 min-h-[42px] text-xs font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {copiedKey === 'link' ? <CheckIcon className="w-3.5 h-3.5" /> : <CopyIcon className="w-3.5 h-3.5" />}
                  {copiedKey === 'link' ? 'Link Copied' : 'Copy Invite Link'}
                </button>
                {canNativeShare && hasUsableOrigin && (
                  <button
                    type="button"
                    onClick={() => void handleNativeShare()}
                    className="rounded-md inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] px-3 py-2 min-h-[42px] text-xs font-semibold hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <ShareIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                    Share
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

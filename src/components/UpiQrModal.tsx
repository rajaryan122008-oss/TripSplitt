import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatMoneyExact } from '../shared/finance.ts';
import type { TripMember } from '../shared/types.ts';
import { buildUpiPayUri, getMemberUpiId } from '../shared/upi.ts';
import { CheckIcon, CloseIcon, CopyIcon, DownloadIcon, QrCodeIcon } from './Icons.tsx';
import { QrCodeGraphic } from './InviteQrModal.tsx';

interface UpiQrModalProps {
  member: TripMember;
  currency: string;
  tripName: string;
  amountMinor?: number;
  onClose: () => void;
}

export function UpiQrModal({
  member,
  currency,
  tripName,
  amountMinor,
  onClose,
}: UpiQrModalProps) {
  const [copiedUpi, setCopiedUpi] = useState(false);
  const upiId = getMemberUpiId(member);
  const hasStoredImage = Boolean(member.upiQr);
  const upiPayUri = upiId
    ? buildUpiPayUri({
        upiId,
        payeeName: member.name,
        currency,
        amountMinor,
        note: tripName,
      })
    : '';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCopyUpi = async () => {
    if (!upiId) return;
    try {
      await navigator.clipboard.writeText(upiId);
      setCopiedUpi(true);
      window.setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      // Ignore clipboard permission errors cleanly
    }
  };

  const handleDownload = async () => {
    try {
      let href = member.upiQr;
      if (!href && upiPayUri) {
        const QRCode = (await import('qrcode')).default;
        href = await QRCode.toDataURL(upiPayUri, {
          width: 440,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#0f172a',
            light: '#f8fafc',
          },
        });
      }
      if (!href) return;
      const a = document.createElement('a');
      a.href = href;
      a.download = `${member.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_upi_qr.png`;
      a.click();
    } catch {
      // Ignore download failure cleanly
    }
  };

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`UPI QR for ${member.name}`}
      onClick={onClose}
      className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-sm overflow-y-auto p-4 flex items-center justify-center no-print"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xs sm:max-w-sm surface-modal animate-modal-enter p-4 sm:p-5 space-y-4 my-auto"
      >
        <div className="flex items-start justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-mono-tabular font-semibold text-[var(--accent-ink)]">
              <QrCodeIcon className="w-3.5 h-3.5" />
              {hasStoredImage ? 'Stored UPI QR' : 'UPI Payment QR'}
            </div>
            <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)] mt-0.5">
              Pay {member.name}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close UPI QR dialog"
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1.5 min-h-[36px] min-w-[36px] inline-flex items-center justify-center text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <CloseIcon className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-lg flex flex-col items-center border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-2.5">
          {hasStoredImage ? (
            <img
              src={member.upiQr}
              alt={`Stored UPI QR for ${member.name}`}
              className="w-[184px] h-[184px] object-contain rounded-md border border-[var(--border-strong)] bg-[#f8fafc]"
            />
          ) : upiPayUri ? (
            <QrCodeGraphic
              value={upiPayUri}
              size={184}
              alt={`UPI payment QR for ${member.name}`}
            />
          ) : null}

          <div className="text-[11px] text-[var(--ink-secondary)] text-center">
            {hasStoredImage
              ? 'Stored on member contact profile'
              : 'Generated from stored UPI ID'}
          </div>

          {typeof amountMinor === 'number' && amountMinor > 0 && (
            <div className="pt-1 text-xs font-mono-tabular font-semibold text-[var(--sage-ink)]">
              Amount due: {formatMoneyExact(amountMinor, currency)}
            </div>
          )}
        </div>

        {upiId && (
          <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] text-[var(--ink-secondary)]">UPI ID</div>
              <div className="font-mono-tabular text-xs font-semibold text-[var(--ink-primary)] truncate">
                {upiId}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyUpi}
              className="rounded-md inline-flex items-center gap-1 border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 min-h-[34px] text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer shrink-0"
            >
              {copiedUpi ? <CheckIcon className="w-3 h-3 text-[var(--sage-ink)]" /> : <CopyIcon className="w-3 h-3" />}
              {copiedUpi ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleDownload}
            className="rounded-md inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 min-h-[38px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer"
          >
            <DownloadIcon className="w-3.5 h-3.5" />
            Save QR
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md inline-flex items-center justify-center bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3 py-2 min-h-[38px] text-xs font-semibold hover:bg-[var(--accent-bg-hover)] transition-colors duration-150 cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

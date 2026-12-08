import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from './Icons.tsx';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={() => {
        if (!busy) onCancel();
      }}
      className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-sm flex items-center justify-center p-4 no-print"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md surface-modal animate-modal-enter p-5 sm:p-6 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <h3
            id="confirm-modal-title"
            className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]"
          >
            {title}
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="rounded-md p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer disabled:opacity-50"
          >
            <CloseIcon className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs sm:text-sm text-[var(--ink-secondary)] leading-relaxed">
          {description}
        </p>

        <div className="grid grid-cols-2 sm:flex items-center justify-end gap-2.5 pt-2 border-t border-[var(--border-hairline)]">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-2 min-h-[40px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`rounded-md px-4 py-2 min-h-[40px] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
              tone === 'danger'
                ? 'bg-[var(--danger-ink)] text-[var(--accent-on-bg)] hover:opacity-90'
                : 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)] hover:bg-[var(--accent-bg-hover)]'
            }`}
          >
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal;
}

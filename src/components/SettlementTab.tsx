import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  CATEGORY_LABELS,
  formatMinorAsDecimalString,
  formatMoneyExact,
  getMemberAccent,
  getMemberInitials,
  toSafeMailtoHref,
  type TripAnalytics,
} from '../shared/finance.ts';
import type {
  SettlementPaymentRecord,
  Trip,
  TripExpense,
  TripMember,
  TripStop,
} from '../shared/types.ts';
import {
  CategoryBreakdownChart,
  DaySpendingTrendChart,
  PaidVsConsumedChart,
} from './AnalyticsCharts.tsx';
import { getMemberUpiId } from '../shared/upi.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BanknoteIcon,
  BellRingIcon,
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  MailIcon,
  PrinterIcon,
  QrCodeIcon,
  ReceiptIcon,
  ScaleArrowsIcon,
  ScaleIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  UsersIcon,
  WalletIcon,
} from './Icons.tsx';
import { UpiQrModal } from './UpiQrModal.tsx';

interface SettlementTabProps {
  trip: Trip;
  stops?: TripStop[];
  members: TripMember[];
  expenses: TripExpense[];
  analytics: TripAnalytics;
  settlementRecords: SettlementPaymentRecord[];
  actingMember: TripMember | null;
  onToggleTripStatus: (nextStatus: 'active' | 'closed') => Promise<boolean>;
  onToggleSettlementPaid: (
    fromMemberId: string,
    toMemberId: string,
    amountMinor: number,
    desiredPaid: boolean
  ) => Promise<boolean>;
  onSendReminder: (
    recipientMemberId: string,
    amountMinor: number,
    body: string
  ) => Promise<{ ok: boolean; duplicate?: boolean; error?: string }>;
  onNotify?: (kind: 'success' | 'info' | 'error', text: string) => void;
}

interface PendingConfirmTransfer {
  key: string;
  fromMemberId: string;
  fromName: string;
  toMemberId: string;
  toName: string;
  amountMinor: number;
  desiredPaid: boolean;
}

export function SettlementTab({
  trip,
  stops = [],
  members,
  expenses,
  analytics,
  settlementRecords,
  actingMember,
  onToggleTripStatus,
  onToggleSettlementPaid,
  onSendReminder,
  onNotify,
}: SettlementTabProps) {
  const isAdmin = actingMember?.role === 'admin';
  const isClosed = trip.status === 'closed';
  const reduceMotion = useReducedMotion();
  const [remindedKeys, setRemindedKeys] = useState<Record<string, boolean>>({});
  const [remindingKey, setRemindingKey] = useState<string | null>(null);
  const [togglingTransferKey, setTogglingTransferKey] = useState<string | null>(null);
  const [pendingConfirmTransfer, setPendingConfirmTransfer] =
    useState<PendingConfirmTransfer | null>(null);
  const [confirmationPhase, setConfirmationPhase] = useState<'review' | 'done'>('review');
  const [recentlyUpdatedKey, setRecentlyUpdatedKey] = useState<string | null>(null);
  const autoReturnTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showPrintSheet, setShowPrintSheet] = useState(false);
  const [printBlockedHint, setPrintBlockedHint] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [downloadedPdf, setDownloadedPdf] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [activeUpiQr, setActiveUpiQr] = useState<{
    member: TripMember;
    amountMinor: number;
  } | null>(null);

  useEffect(() => {
    setRemindedKeys({});
    setActionError(null);
  }, [actingMember?.id]);

  useEffect(() => {
    if (!showPrintSheet) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowPrintSheet(false);
        setPrintBlockedHint(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showPrintSheet]);

  useEffect(() => {
    return () => {
      if (autoReturnTimerRef.current) window.clearTimeout(autoReturnTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!pendingConfirmTransfer) return;
    const container = document.getElementById('workspace-tab-content');
    const scrollBehavior: ScrollBehavior = reduceMotion ? 'auto' : 'smooth';
    if (container) {
      container.scrollIntoView({ behavior: scrollBehavior, block: 'start' });
    } else {
      window.scrollTo({ top: 0, behavior: scrollBehavior });
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !togglingTransferKey && !activeUpiQr) {
        if (autoReturnTimerRef.current) {
          window.clearTimeout(autoReturnTimerRef.current);
          autoReturnTimerRef.current = null;
        }
        setPendingConfirmTransfer(null);
        setConfirmationPhase('review');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirmTransfer, togglingTransferKey, activeUpiQr, reduceMotion]);

  const memberInfoMap = useMemo(() => {
    const map = new Map<
      string,
      { member: TripMember; accent: ReturnType<typeof getMemberAccent> }
    >();
    members.forEach((m, idx) => map.set(m.id, { member: m, accent: getMemberAccent(idx) }));
    return map;
  }, [members]);

  const isTransferMarkedPaid = (fromId: string, toId: string, amountMinor: number) =>
    settlementRecords.some(
      (r) =>
        r.fromMemberId === fromId &&
        r.toMemberId === toId &&
        r.amountMinor === amountMinor
    );

  const settlementStats = useMemo(() => {
    const transfers = analytics.simplifiedSettlements;
    let settledCount = 0;
    let pendingCount = 0;
    let settledMinor = 0;
    let outstandingMinor = 0;

    for (const t of transfers) {
      const paid = settlementRecords.some(
        (r) =>
          r.fromMemberId === t.fromMemberId &&
          r.toMemberId === t.toMemberId &&
          r.amountMinor === t.amountMinor
      );
      if (paid) {
        settledCount += 1;
        settledMinor += t.amountMinor;
      } else {
        pendingCount += 1;
        outstandingMinor += t.amountMinor;
      }
    }

    const totalCount = transfers.length;
    const totalVolumeMinor = settledMinor + outstandingMinor;
    const settledPercent =
      totalCount === 0
        ? 100
        : totalVolumeMinor > 0
          ? Math.round((settledMinor / totalVolumeMinor) * 100)
          : Math.round((settledCount / totalCount) * 100);

    return {
      totalCount,
      settledCount,
      pendingCount,
      settledMinor,
      outstandingMinor,
      totalVolumeMinor,
      settledPercent,
      allPaid: totalCount > 0 && pendingCount === 0,
    };
  }, [analytics.simplifiedSettlements, settlementRecords]);

  const handleQuickReminder = async (
    key: string,
    fromId: string,
    fromName: string,
    toId: string,
    toName: string,
    amountMinor: number
  ) => {
    setActionError(null);
    if (!actingMember || actingMember.id !== toId) {
      setActionError(
        `Only ${toName} (the creditor owed this transfer) can trigger an in-app payment reminder.`
      );
      return;
    }
    setRemindingKey(key);
    const formatted = formatMoneyExact(amountMinor, trip.currency);
    const creditor = members.find((m) => m.id === toId) || members.find((m) => m.name === toName);
    const creditorUpi = creditor ? getMemberUpiId(creditor) : '';
    const creditorNote = creditorUpi
      ? `UPI: ${creditorUpi}${creditor?.contactNote ? ` (${creditor.contactNote})` : ''}`
      : creditor?.contactNote || 'agreed transfer method';
    const result = await onSendReminder(
      fromId,
      amountMinor,
      `${toName} has reminded you about your pending ${trip.name} settlement of ${formatted} (${trip.joinCode}). Info: ${creditorNote}`
    );
    setRemindingKey(null);
    if (result.ok || result.duplicate) {
      setRemindedKeys((prev) => ({ ...prev, [key]: true }));
    } else {
      setActionError(result.error || `Could not send reminder to ${fromName}.`);
    }
  };

  const closePaymentConfirmation = () => {
    if (autoReturnTimerRef.current) {
      window.clearTimeout(autoReturnTimerRef.current);
      autoReturnTimerRef.current = null;
    }
    setPendingConfirmTransfer(null);
    setConfirmationPhase('review');
  };

  const openPaymentConfirmation = (transfer: PendingConfirmTransfer) => {
    if (autoReturnTimerRef.current) {
      window.clearTimeout(autoReturnTimerRef.current);
      autoReturnTimerRef.current = null;
    }
    setActionError(null);
    setConfirmationPhase('review');
    setPendingConfirmTransfer(transfer);
  };

  const executeConfirmedTransferToggle = async () => {
    if (!pendingConfirmTransfer) return;
    const { key, fromMemberId, toMemberId, amountMinor, desiredPaid } = pendingConfirmTransfer;
    setActionError(null);
    setTogglingTransferKey(key);
    const ok = await onToggleSettlementPaid(fromMemberId, toMemberId, amountMinor, desiredPaid);
    setTogglingTransferKey(null);
    if (ok) {
      setConfirmationPhase('done');
      setRecentlyUpdatedKey(key);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setRecentlyUpdatedKey(null);
        highlightTimerRef.current = null;
      }, 3600);
      autoReturnTimerRef.current = window.setTimeout(() => {
        setPendingConfirmTransfer(null);
        setConfirmationPhase('review');
        autoReturnTimerRef.current = null;
      }, reduceMotion ? 600 : 1250);
    } else {
      setActionError('Could not update payment status. Please try again.');
    }
  };

  const executeStatusToggle = async () => {
    setActionError(null);
    setTogglingStatus(true);
    const ok = await onToggleTripStatus(isClosed ? 'active' : 'closed');
    setTogglingStatus(false);
    setConfirmCloseOpen(false);
    if (!ok) {
      setActionError('Could not update trip status.');
    }
  };

  const handleStatusToggle = () => {
    if (!isClosed) {
      setConfirmCloseOpen(true);
      return;
    }
    void executeStatusToggle();
  };

  const downloadCsv = () => {
    const memberMap = new Map(members.map((m) => [m.id, m.name]));
    const lines: string[] = [
      `Trip,${JSON.stringify(trip.name)}`,
      `Route,${JSON.stringify(`${trip.origin} to ${trip.destination}`)}`,
      `Dates,${trip.startDate} to ${trip.endDate}`,
      `Currency,${trip.currency}`,
      `Status,${trip.status}`,
      '',
      'EXPENSES',
      'Date,Title,Category,Fixed,Paid By,Amount,Split Details',
    ];

    for (const exp of expenses) {
      const splitStr = exp.splits
        .map(
          (s) =>
            `${memberMap.get(s.memberId) || s.memberId}:${formatMinorAsDecimalString(s.amountMinor, trip.currency)}`
        )
        .join(' | ');
      lines.push(
        [
          exp.expenseDate,
          JSON.stringify(exp.title),
          JSON.stringify(CATEGORY_LABELS[exp.category]),
          exp.isFixedAdvance ? 'Yes' : 'No',
          JSON.stringify(memberMap.get(exp.paidByMemberId) || exp.paidByMemberId),
          formatMinorAsDecimalString(exp.amountMinor, trip.currency),
          JSON.stringify(splitStr),
        ].join(',')
      );
    }

    lines.push('', 'MEMBER SUMMARY', 'Member,Paid,Consumed,Net Balance');
    for (const m of analytics.memberSummaries) {
      lines.push(
        [
          JSON.stringify(m.name),
          formatMinorAsDecimalString(m.totalPaidMinor, trip.currency),
          formatMinorAsDecimalString(m.totalConsumedMinor, trip.currency),
          formatMinorAsDecimalString(m.netBalanceMinor, trip.currency),
        ].join(',')
      );
    }

    lines.push('', 'SIMPLIFIED SETTLEMENT PLAN', 'From,To,Amount,Status');
    for (const t of analytics.simplifiedSettlements) {
      const paid = isTransferMarkedPaid(t.fromMemberId, t.toMemberId, t.amountMinor);
      lines.push(
        [
          JSON.stringify(t.fromName),
          JSON.stringify(t.toName),
          formatMinorAsDecimalString(t.amountMinor, trip.currency),
          paid ? 'Paid' : 'Pending',
        ].join(',')
      );
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${trip.joinCode}_settlement_report.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify?.('success', `Downloaded ${trip.joinCode}_settlement_report.csv`);
  };

  const routeText =
    stops.length > 0
      ? stops.map((s) => s.name).join(' -> ')
      : `${trip.origin} -> ${trip.destination}`;

  const buildPlainTextSummary = () => {
    const lines: string[] = [
      `TRIPSPLIT SUMMARY: ${trip.name} (${trip.joinCode})`,
      `Route: ${routeText}`,
      `Dates: ${trip.startDate} to ${trip.endDate}`,
      `Status: ${isClosed ? 'Closed' : 'Open'}`,
      `Total Trip Cost: ${formatMoneyExact(analytics.totalTripMinor, trip.currency)}`,
      `Average Per Active Member: ${analytics.activeMemberCount > 0 ? formatMoneyExact(analytics.averagePerActiveMemberMinor, trip.currency) : 'N/A (0 active)'}`,
      '',
      'SETTLEMENT CHECKLIST (MINIMUM TRANSFERS):',
    ];

    if (analytics.simplifiedSettlements.length === 0) {
      lines.push('- All balances are completely settled.');
    } else {
      analytics.simplifiedSettlements.forEach((t, idx) => {
        const paid = isTransferMarkedPaid(t.fromMemberId, t.toMemberId, t.amountMinor);
        lines.push(
          `${idx + 1}. ${t.fromName} pays ${t.toName}: ${formatMoneyExact(t.amountMinor, trip.currency)} [${paid ? 'PAID' : 'PENDING'}]`
        );
      });
    }

    lines.push('', 'INDIVIDUAL BREAKDOWN:');
    for (const m of analytics.memberSummaries) {
      const bal =
        m.netBalanceMinor === 0
          ? 'Settled (0)'
          : m.netBalanceMinor > 0
            ? `Gets back ${formatMoneyExact(m.netBalanceMinor, trip.currency)}`
            : `Owes ${formatMoneyExact(Math.abs(m.netBalanceMinor), trip.currency)}`;
      lines.push(
        `- ${m.name}: Paid ${formatMoneyExact(m.totalPaidMinor, trip.currency)} | Share ${formatMoneyExact(m.totalConsumedMinor, trip.currency)} | ${bal}`
      );
    }

    return lines.join('\n');
  };

  const copyTextSummary = async () => {
    setActionError(null);
    try {
      await navigator.clipboard.writeText(buildPlainTextSummary());
      setCopiedSummary(true);
      onNotify?.('success', 'Copied settlement summary to clipboard');
      window.setTimeout(() => setCopiedSummary(false), 2200);
    } catch {
      setActionError('Clipboard permission was blocked. Download the PDF or CSV instead.');
    }
  };

  const handleDownloadPdf = async () => {
    setActionError(null);
    try {
      const { downloadTripSummaryPdf } = await import('../shared/pdfSummary.ts');
      downloadTripSummaryPdf({
        trip,
        stops,
        members,
        expenses,
        analytics,
        settlementRecords,
      });
      setDownloadedPdf(true);
      onNotify?.('success', `Downloaded PDF summary for ${trip.joinCode}`);
      window.setTimeout(() => setDownloadedPdf(false), 2500);
    } catch {
      setActionError('Failed to generate the PDF summary. Try Export CSV instead.');
    }
  };

  const handleOpenPrintSummary = () => {
    setPrintBlockedHint(false);
    setShowPrintSheet(true);
  };

  const handleBrowserPrint = () => {
    let beforePrintFired = false;
    const onBeforePrint = () => {
      beforePrintFired = true;
    };
    window.addEventListener('beforeprint', onBeforePrint, { once: true });
    const startedAt = Date.now();
    let threw = false;

    try {
      window.print();
    } catch {
      threw = true;
    }

    window.setTimeout(() => {
      window.removeEventListener('beforeprint', onBeforePrint);
      const elapsed = Date.now() - startedAt;
      if (threw || (!beforePrintFired && elapsed < 150)) {
        setPrintBlockedHint(true);
      }
    }, 120);
  };

  const pageEase = [0.22, 1, 0.36, 1] as const;

  const renderPaymentConfirmationPage = (transfer: PendingConfirmTransfer) => {
    const isMarkingPaid = transfer.desiredPaid;
    const fromInfo = memberInfoMap.get(transfer.fromMemberId);
    const toInfo = memberInfoMap.get(transfer.toMemberId);
    const toUpiId = toInfo ? getMemberUpiId(toInfo.member) : '';
    const toHasQr = Boolean(toUpiId || toInfo?.member.upiQr);
    const projectedOutstandingMinor = isMarkingPaid
      ? Math.max(0, settlementStats.outstandingMinor - transfer.amountMinor)
      : settlementStats.outstandingMinor + transfer.amountMinor;
    const projectedSettledMinor = isMarkingPaid
      ? settlementStats.settledMinor + transfer.amountMinor
      : Math.max(0, settlementStats.settledMinor - transfer.amountMinor);
    const isSubmitting = Boolean(togglingTransferKey);

    return (
      <motion.div
        key="payment-confirmation-page"
        initial={{ opacity: 0, x: reduceMotion ? 0 : 28, scale: reduceMotion ? 1 : 0.99 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={{ opacity: 0, x: reduceMotion ? 0 : 24, scale: reduceMotion ? 1 : 0.99 }}
        transition={{ duration: reduceMotion ? 0.12 : 0.24, ease: pageEase }}
        className="max-w-2xl mx-auto space-y-5"
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={closePaymentConfirmation}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer disabled:opacity-50"
          >
            <ArrowLeftIcon className="w-3.5 h-3.5" />
            <span>Back to Settlements</span>
          </button>
          <span className="text-xs font-mono-tabular text-[var(--ink-muted)]">
            {trip.joinCode}
          </span>
        </div>

        <div className="surface-glass-card p-5 sm:p-7 border-[var(--accent-ink)]/40 overflow-hidden">
          <AnimatePresence mode="wait" initial={false}>
            {confirmationPhase === 'done' ? (
              <motion.div
                key="confirmed-state"
                initial={{ opacity: 0, scale: reduceMotion ? 1 : 0.96, y: reduceMotion ? 0 : 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: reduceMotion ? 1 : 0.98 }}
                transition={{ duration: reduceMotion ? 0.12 : 0.24, ease: pageEase }}
                className="py-6 sm:py-8 text-center space-y-5"
              >
                <div className="relative mx-auto w-16 h-16 flex items-center justify-center">
                  {!reduceMotion && (
                    <motion.span
                      aria-hidden="true"
                      initial={{ scale: 0.7, opacity: 0.55 }}
                      animate={{ scale: 1.55, opacity: 0 }}
                      transition={{ duration: 0.7, ease: 'easeOut' }}
                      className="absolute inset-0 rounded-full"
                      style={{
                        backgroundColor: isMarkingPaid
                          ? 'var(--sage-ink)'
                          : 'var(--warning-ink)',
                      }}
                    />
                  )}
                  <motion.div
                    initial={{ scale: reduceMotion ? 1 : 0.55, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={{
                      type: 'spring',
                      stiffness: 380,
                      damping: 22,
                    }}
                    className="relative w-16 h-16 rounded-2xl inline-flex items-center justify-center border"
                    style={{
                      backgroundColor: isMarkingPaid
                        ? 'var(--sage-tint)'
                        : 'var(--warning-tint)',
                      borderColor: isMarkingPaid
                        ? 'color-mix(in srgb, var(--sage-ink) 45%, transparent)'
                        : 'color-mix(in srgb, var(--warning-ink) 45%, transparent)',
                      color: isMarkingPaid ? 'var(--sage-ink)' : 'var(--warning-ink)',
                    }}
                  >
                    {isMarkingPaid ? (
                      <CheckCircleIcon className="w-8 h-8" />
                    ) : (
                      <ClockIcon className="w-8 h-8" />
                    )}
                  </motion.div>
                </div>

                <div className="space-y-1.5">
                  <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--ink-primary)]">
                    {isMarkingPaid ? 'Payment Confirmed' : 'Reverted to Pending'}
                  </h2>
                  <p className="text-sm text-[var(--ink-secondary)]">
                    <strong className="font-mono-tabular text-[var(--ink-primary)]">
                      {formatMoneyExact(transfer.amountMinor, trip.currency)}
                    </strong>{' '}
                    from <strong className="text-[var(--ink-primary)]">{transfer.fromName}</strong>{' '}
                    to <strong className="text-[var(--accent-ink)]">{transfer.toName}</strong> is now{' '}
                    <strong
                      style={{
                        color: isMarkingPaid ? 'var(--sage-ink)' : 'var(--warning-ink)',
                      }}
                    >
                      {isMarkingPaid ? 'Paid' : 'Pending'}
                    </strong>
                    .
                  </p>
                </div>

                <div className="max-w-xs mx-auto space-y-3 pt-1">
                  <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <motion.div
                      initial={{ width: '0%' }}
                      animate={{ width: '100%' }}
                      transition={{
                        duration: reduceMotion ? 0.5 : 1.2,
                        ease: 'linear',
                      }}
                      className="h-full rounded-full"
                      style={{
                        backgroundColor: isMarkingPaid
                          ? 'var(--sage-ink)'
                          : 'var(--warning-ink)',
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={closePaymentConfirmation}
                    className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5 min-h-[42px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                  >
                    Return to Settlements
                  </button>
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="review-state"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, scale: reduceMotion ? 1 : 0.98 }}
                transition={{ duration: reduceMotion ? 0.1 : 0.18, ease: pageEase }}
                className="space-y-6"
              >
                <div className="space-y-1.5 border-b border-[var(--border-hairline)] pb-4">
                  <div
                    className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-semibold"
                    style={{ color: isMarkingPaid ? 'var(--accent-ink)' : 'var(--warning-ink)' }}
                  >
                    {isMarkingPaid ? (
                      <BanknoteIcon className="w-4 h-4" />
                    ) : (
                      <ClockIcon className="w-4 h-4" />
                    )}
                    <span>Payment Confirmation</span>
                  </div>
                  <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--ink-primary)]">
                    {isMarkingPaid ? 'Confirm Payment as Paid' : 'Revert Payment to Pending'}
                  </h2>
                  <p className="text-xs sm:text-sm text-[var(--ink-secondary)]">
                    {isMarkingPaid
                      ? 'Review the settlement transfer below and confirm once the payment has been sent or received.'
                      : 'Revert this settlement transfer back to Pending status. Outstanding balances will recalculate immediately.'}
                  </p>
                </div>

                {actionError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--danger-ink)] bg-[var(--danger-tint)] px-4 py-3 text-xs font-medium text-[var(--danger-ink)] flex items-center justify-between gap-3"
                  >
                    <span>{actionError}</span>
                    <button
                      type="button"
                      onClick={() => setActionError(null)}
                      className="underline cursor-pointer shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Transfer Summary Box */}
                <motion.div
                  initial={{ opacity: 0, y: reduceMotion ? 0 : 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: reduceMotion ? 0.1 : 0.22, delay: reduceMotion ? 0 : 0.05, ease: pageEase }}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/80 p-4 sm:p-5 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-2.5 text-sm">
                      <div className="inline-flex items-center gap-2">
                        <span
                          className="w-8 h-8 rounded-lg inline-flex items-center justify-center font-mono-tabular text-xs font-bold text-[var(--accent-on-bg)] shrink-0"
                          style={{
                            backgroundColor: fromInfo?.accent.solidBg || 'var(--danger-ink)',
                          }}
                        >
                          {getMemberInitials(transfer.fromName)}
                        </span>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">
                            From
                          </div>
                          <div className="font-semibold text-[var(--ink-primary)]">
                            {transfer.fromName}
                          </div>
                        </div>
                      </div>

                      <ArrowRightIcon className="w-4 h-4 text-[var(--ink-muted)] mx-1 shrink-0" />

                      <div className="inline-flex items-center gap-2">
                        <span
                          className="w-8 h-8 rounded-lg inline-flex items-center justify-center font-mono-tabular text-xs font-bold text-[var(--accent-on-bg)] shrink-0"
                          style={{
                            backgroundColor: toInfo?.accent.solidBg || 'var(--accent-bg)',
                          }}
                        >
                          {getMemberInitials(transfer.toName)}
                        </span>
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">
                            To
                          </div>
                          <div className="font-semibold text-[var(--accent-ink)]">
                            {transfer.toName}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="sm:text-right">
                      <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">
                        Transfer Amount
                      </div>
                      <div className="font-mono-tabular text-2xl sm:text-3xl font-bold text-[var(--ink-primary)]">
                        {formatMoneyExact(transfer.amountMinor, trip.currency)}
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[var(--border-hairline)]/80 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                    <span>
                      Trip: <strong className="text-[var(--ink-primary)]">{trip.name}</strong>
                    </span>
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <span className="text-[var(--ink-muted)]">Status:</span>
                      <span>{isMarkingPaid ? 'Pending' : 'Paid'}</span>
                      <ArrowRightIcon className="w-3 h-3 text-[var(--ink-muted)]" />
                      <span
                        style={{
                          color: isMarkingPaid ? 'var(--sage-ink)' : 'var(--warning-ink)',
                        }}
                      >
                        {isMarkingPaid ? 'Paid' : 'Pending'}
                      </span>
                    </span>
                  </div>

                  {isMarkingPaid && toInfo && toHasQr && (
                    <div className="pt-3 border-t border-[var(--border-hairline)]/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[var(--ink-secondary)]">
                        <SmartphoneIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" />
                        <span>
                          {toUpiId ? `UPI: ${toUpiId}` : `${transfer.toName} UPI QR`}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setActiveUpiQr({
                            member: toInfo.member,
                            amountMinor: transfer.amountMinor,
                          })
                        }
                        className="rounded-lg inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 min-h-[32px] text-[11px] font-semibold text-[var(--sage-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <QrCodeIcon className="w-3.5 h-3.5" />
                        <span>Open UPI QR</span>
                      </button>
                    </div>
                  )}
                </motion.div>

                {/* Balance Impact Preview */}
                <motion.div
                  initial={{ opacity: 0, y: reduceMotion ? 0 : 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: reduceMotion ? 0.1 : 0.22, delay: reduceMotion ? 0 : 0.1, ease: pageEase }}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                >
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 p-3.5 space-y-1">
                    <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      Trip Outstanding After Update
                    </div>
                    <div className="flex items-center gap-2 font-mono-tabular text-sm">
                      <span className="text-[var(--ink-muted)] line-through">
                        {formatMoneyExact(settlementStats.outstandingMinor, trip.currency)}
                      </span>
                      <ArrowRightIcon className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                      <strong
                        style={{
                          color:
                            projectedOutstandingMinor === 0
                              ? 'var(--sage-ink)'
                              : 'var(--warning-ink)',
                        }}
                      >
                        {formatMoneyExact(projectedOutstandingMinor, trip.currency)}
                      </strong>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 p-3.5 space-y-1">
                    <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                      Total Settled After Update
                    </div>
                    <div className="flex items-center gap-2 font-mono-tabular text-sm">
                      <span className="text-[var(--ink-muted)]">
                        {formatMoneyExact(settlementStats.settledMinor, trip.currency)}
                      </span>
                      <ArrowRightIcon className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                      <strong className="text-[var(--sage-ink)]">
                        {formatMoneyExact(projectedSettledMinor, trip.currency)}
                      </strong>
                    </div>
                  </div>
                </motion.div>

                {/* Confirmation Actions */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={closePaymentConfirmation}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-3 min-h-[46px] text-sm font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => void executeConfirmedTransferToggle()}
                    className={`rounded-xl inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[46px] text-sm font-bold transition-all cursor-pointer disabled:opacity-50 ${
                      isMarkingPaid
                        ? 'btn-glow-accent bg-[var(--accent-bg)] text-[var(--accent-on-bg)] hover:bg-[var(--accent-bg-hover)]'
                        : 'bg-[var(--danger-ink)] text-[var(--accent-on-bg)] hover:opacity-90'
                    }`}
                  >
                    {isMarkingPaid ? (
                      <CheckCircleIcon className="w-4 h-4" />
                    ) : (
                      <ClockIcon className="w-4 h-4" />
                    )}
                    <span>
                      {isSubmitting
                        ? 'Updating...'
                        : isMarkingPaid
                          ? 'Confirm & Mark as Paid'
                          : 'Confirm Revert to Pending'}
                    </span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    );
  };

  return (
    <div className="relative">
      <AnimatePresence mode="wait" initial={false}>
        {pendingConfirmTransfer ? (
          renderPaymentConfirmationPage(pendingConfirmTransfer)
        ) : (
          <motion.div
            key="settlement-overview"
            initial={{ opacity: 0, x: reduceMotion ? 0 : -18 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: reduceMotion ? 0 : -18 }}
            transition={{ duration: reduceMotion ? 0.12 : 0.2, ease: pageEase }}
            className="space-y-6"
          >
      {/* Header Banner + Actions */}
      <div
        className={`surface-glass-card p-5 sm:p-6 relative overflow-hidden ${
          isClosed ? 'border-[var(--sage-ink)]/50' : ''
        } ${showPrintSheet ? 'no-print' : ''}`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 w-64 h-64 rounded-full opacity-20 blur-3xl"
          style={{
            background: isClosed
              ? 'radial-gradient(circle, var(--sage-ink), transparent 70%)'
              : 'radial-gradient(circle, var(--accent-ink), transparent 70%)',
          }}
        />

        <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div
              className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-semibold"
              style={{ color: isClosed ? 'var(--sage-ink)' : 'var(--accent-ink)' }}
            >
              {isClosed ? (
                <ShieldCheckIcon className="w-3.5 h-3.5" />
              ) : (
                <ScaleIcon className="w-3.5 h-3.5" />
              )}
              <span>
                {isClosed
                  ? `Closed on ${trip.closedAt ? trip.closedAt.slice(0, 10) : 'Completed'}`
                  : 'Live Settlement Desk / Trip Open'}
              </span>
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--ink-primary)]">
              Settle Up &amp; Payment Status
            </h2>
            <p className="text-xs sm:text-sm text-[var(--ink-secondary)] max-w-2xl">
              {isClosed
                ? 'Trip expenses are finalized and locked. Record each transfer as Paid below with confirmation.'
                : 'Review minimized peer-to-peer transfers, nudge pending payers in-app, or close the trip as Admin.'}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto no-print">
            <button
              type="button"
              onClick={downloadCsv}
              className="rounded-xl inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-3.5 py-2.5 min-h-[42px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer whitespace-nowrap"
            >
              <DownloadIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)]" />
              Export CSV
            </button>

            <button
              type="button"
              onClick={handleOpenPrintSummary}
              className="rounded-xl inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-3.5 py-2.5 min-h-[42px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer whitespace-nowrap"
            >
              <PrinterIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
              Print Summary
            </button>

            {isAdmin && (
              <button
                type="button"
                disabled={togglingStatus}
                onClick={handleStatusToggle}
                className={`col-span-2 sm:col-span-1 rounded-xl px-4 py-2.5 min-h-[42px] text-xs font-semibold transition-all duration-150 disabled:opacity-50 cursor-pointer whitespace-nowrap ${
                  isClosed
                    ? 'border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                    : 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)] hover:bg-[var(--accent-bg-hover)] shadow-sm'
                }`}
              >
                {togglingStatus
                  ? isClosed
                    ? 'Reopening...'
                    : 'Closing Trip...'
                  : isClosed
                    ? 'Reopen Trip'
                    : 'Close Trip & Finalize'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Top 4 Settlement KPI Summary Cards */}
      <div className={`grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5 ${showPrintSheet ? 'no-print' : ''}`}>
        {/* KPI 1: Total Outstanding Amount */}
        <div
          className={`surface-glass-card p-3.5 sm:p-5 min-w-0 border transition-colors ${
            settlementStats.outstandingMinor > 0
              ? 'border-[var(--warning-ink)]/35'
              : 'border-[var(--sage-ink)]/35'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)] truncate">
              Outstanding
            </span>
            <span
              className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg inline-flex items-center justify-center shrink-0"
              style={{
                backgroundColor:
                  settlementStats.outstandingMinor > 0
                    ? 'color-mix(in srgb, var(--warning-ink) 16%, transparent)'
                    : 'color-mix(in srgb, var(--sage-ink) 16%, transparent)',
                color:
                  settlementStats.outstandingMinor > 0
                    ? 'var(--warning-ink)'
                    : 'var(--sage-ink)',
              }}
            >
              {settlementStats.outstandingMinor > 0 ? (
                <ClockIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              ) : (
                <CheckCircleIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              )}
            </span>
          </div>
          <div
            className="font-mono-tabular text-lg sm:text-2xl font-bold mt-1.5 sm:mt-2 tracking-tight truncate"
            style={{
              color:
                settlementStats.outstandingMinor > 0
                  ? 'var(--warning-ink)'
                  : 'var(--sage-ink)',
            }}
          >
            {formatMoneyExact(settlementStats.outstandingMinor, trip.currency)}
          </div>
          <div className="text-[11px] text-[var(--ink-secondary)] mt-1 truncate">
            {settlementStats.outstandingMinor > 0
              ? `${settlementStats.pendingCount} transfer${settlementStats.pendingCount === 1 ? '' : 's'} left`
              : 'All balances settled'}
          </div>
        </div>

        {/* KPI 2: Total Settled Amount */}
        <div className="surface-glass-card p-3.5 sm:p-5 min-w-0 border border-[var(--sage-ink)]/30">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)] truncate">
              Total Settled
            </span>
            <span
              className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg inline-flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--sage-ink) 16%, transparent)',
                color: 'var(--sage-ink)',
              }}
            >
              <CheckCircleIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            </span>
          </div>
          <div className="font-mono-tabular text-lg sm:text-2xl font-bold text-[var(--sage-ink)] mt-1.5 sm:mt-2 tracking-tight truncate">
            {formatMoneyExact(settlementStats.settledMinor, trip.currency)}
          </div>
          <div className="text-[11px] text-[var(--ink-secondary)] mt-1 font-mono-tabular truncate">
            of {formatMoneyExact(settlementStats.totalVolumeMinor, trip.currency)} total
          </div>
        </div>

        {/* KPI 3: Pending Settlements Progress */}
        <div className="surface-glass-card p-3.5 sm:p-5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)] truncate">
              Progress
            </span>
            <span className="font-mono-tabular text-xs font-semibold text-[var(--accent-ink)] shrink-0">
              {settlementStats.settledPercent}%
            </span>
          </div>
          <div className="font-mono-tabular text-lg sm:text-2xl font-bold text-[var(--ink-primary)] mt-1.5 sm:mt-2 tracking-tight">
            {settlementStats.settledCount}
            <span className="text-sm sm:text-base font-medium text-[var(--ink-secondary)]">
              {' '}
              / {settlementStats.totalCount}
            </span>
          </div>
          <div className="mt-2 sm:mt-2.5 space-y-1">
            <div className="h-2 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${settlementStats.settledPercent}%`,
                  backgroundColor: settlementStats.allPaid
                    ? 'var(--sage-ink)'
                    : 'var(--accent-ink)',
                }}
              />
            </div>
          </div>
        </div>

        {/* KPI 4: Pending Payments Count */}
        <div className="surface-glass-card p-3.5 sm:p-5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)] truncate">
              Pending
            </span>
            <span
              className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg inline-flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--accent-ink) 16%, transparent)',
                color: 'var(--accent-ink)',
              }}
            >
              <ScaleArrowsIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            </span>
          </div>
          <div className="font-mono-tabular text-lg sm:text-2xl font-bold text-[var(--ink-primary)] mt-1.5 sm:mt-2 tracking-tight">
            {settlementStats.pendingCount}
          </div>
          <div className="text-[11px] text-[var(--ink-secondary)] mt-1 truncate">
            {settlementStats.totalCount === 0
              ? 'Zero transfers'
              : `${settlementStats.totalCount} transfer${settlementStats.totalCount === 1 ? '' : 's'} total`}
          </div>
        </div>
      </div>

      {actionError && !showPrintSheet && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger-ink)] bg-[var(--bg-surface)] px-4 py-3 text-xs font-medium text-[var(--danger-ink)] flex items-center justify-between gap-3"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Actionable Settlement Cards */}
      <div
        className={`surface-glass-card border-[var(--accent-ink)]/35 p-4 sm:p-6 ${
          showPrintSheet ? 'no-print' : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4 mb-5">
          <div>
            <h3 className="font-display text-xl font-bold tracking-tight text-[var(--ink-primary)] inline-flex items-center gap-2">
              <ScaleArrowsIcon className="w-5 h-5 text-[var(--accent-ink)]" />
              <span>Settlement Transfers (Minimum Payments)</span>
            </h3>
            <p className="text-xs text-[var(--ink-secondary)] mt-1">
              Circular debts (A to B to C to A) cancel out automatically.
              {analytics.rawPairwiseTransferCount > analytics.simplifiedSettlements.length
                ? ` Simplified from ${analytics.rawPairwiseTransferCount} separate debts down to ${analytics.simplifiedSettlements.length} payments.`
                : ''}
            </p>
          </div>
          {settlementStats.allPaid && (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--sage-tint)] border border-[var(--sage-ink)]/40 px-3 py-1.5 text-xs font-semibold text-[var(--sage-ink)]">
              <CheckCircleIcon className="w-4 h-4" />
              All transfers paid
            </span>
          )}
        </div>

        {expenses.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/60 px-4 py-8 text-center">
            <p className="text-sm font-semibold text-[var(--ink-primary)]">No expenses logged yet</p>
            <p className="text-xs text-[var(--ink-secondary)] mt-1">
              Add expenses in the Costs tab to calculate member balances, category charts, and transfers.
            </p>
          </div>
        ) : analytics.simplifiedSettlements.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--sage-ink)]/40 bg-[var(--sage-tint)]/25 px-4 py-6 text-center">
            <CheckCircleIcon className="w-6 h-6 text-[var(--sage-ink)] mx-auto mb-2" />
            <p className="text-sm font-semibold text-[var(--sage-ink)]">
              All balances are completely settled
            </p>
            <p className="text-xs text-[var(--ink-secondary)] mt-1">
              No outgoing or incoming transfers are needed right now.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {analytics.simplifiedSettlements.map((t, idx) => {
              const paid = isTransferMarkedPaid(
                t.fromMemberId,
                t.toMemberId,
                t.amountMinor
              );
              const fromInfo = memberInfoMap.get(t.fromMemberId);
              const toInfo = memberInfoMap.get(t.toMemberId);
              const toUpiId = toInfo ? getMemberUpiId(toInfo.member) : '';
              const toHasQr = Boolean(toUpiId || toInfo?.member.upiQr);
              const key = `${t.fromMemberId}-${t.toMemberId}-${t.amountMinor}`;
              const mailHref = fromInfo?.member.email
                ? toSafeMailtoHref(
                    fromInfo.member.email,
                    `TripSplit Reminder: ${trip.name} (${trip.joinCode})`,
                    `Hi ${t.fromName},\n\nOur ${trip.name} balance shows you owe ${formatMoneyExact(t.amountMinor, trip.currency)} to ${t.toName}.\n${toUpiId ? `UPI ID: ${toUpiId}\n` : ''}${toInfo?.member.contactNote ? `Payment info: ${toInfo.member.contactNote}\n` : ''}\nThanks!`
                  )
                : null;

              const isCreditor = actingMember?.id === t.toMemberId;
              const isReminded = Boolean(remindedKeys[key]);
              const isRecentlyUpdated = recentlyUpdatedKey === key;

              return (
                <div
                  key={`${t.fromMemberId}-${t.toMemberId}-${idx}`}
                  className={`surface-glass-subtle rounded-xl p-4 sm:p-5 border transition-all duration-300 ${
                    paid
                      ? 'border-[var(--sage-ink)]/40 bg-[var(--sage-tint)]/15'
                      : 'border-[var(--warning-ink)]/30 hover:border-[var(--border-strong)]'
                  } ${
                    isRecentlyUpdated
                      ? paid
                        ? 'ring-2 ring-[var(--sage-ink)]/60 shadow-md'
                        : 'ring-2 ring-[var(--warning-ink)]/60 shadow-md'
                      : ''
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    {/* Left: Debtor -> Creditor & UPI Info */}
                    <div className="space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 text-sm">
                        <span className="font-mono-tabular text-xs font-medium text-[var(--ink-muted)]">
                          {String(idx + 1).padStart(2, '0')}
                        </span>

                        <div className="inline-flex items-center gap-2">
                          <span
                            className="w-7 h-7 rounded-lg inline-flex items-center justify-center font-mono-tabular text-[11px] font-bold text-[var(--accent-on-bg)] shrink-0 shadow-xs"
                            style={{
                              backgroundColor: fromInfo?.accent.solidBg || 'var(--danger-ink)',
                            }}
                          >
                            {getMemberInitials(t.fromName)}
                          </span>
                          <span className="font-semibold text-[var(--ink-primary)]">
                            {t.fromName}
                          </span>
                        </div>

                        <span className="inline-flex items-center gap-1 text-xs text-[var(--ink-secondary)]">
                          <span>pays</span>
                          <ArrowRightIcon className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
                        </span>

                        <div className="inline-flex items-center gap-2">
                          <span
                            className="w-7 h-7 rounded-lg inline-flex items-center justify-center font-mono-tabular text-[11px] font-bold text-[var(--accent-on-bg)] shrink-0 shadow-xs"
                            style={{
                              backgroundColor: toInfo?.accent.solidBg || 'var(--accent-bg)',
                            }}
                          >
                            {getMemberInitials(t.toName)}
                          </span>
                          <span className="font-semibold text-[var(--accent-ink)]">
                            {t.toName}
                          </span>
                        </div>

                        {/* Status Badge: Green Paid vs Amber Pending */}
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold border ${
                            paid
                              ? 'border-[var(--sage-ink)]/40 bg-[var(--sage-tint)]/60 text-[var(--sage-ink)]'
                              : 'border-[var(--warning-ink)]/40 text-[var(--warning-ink)]'
                          }`}
                          style={
                            paid
                              ? undefined
                              : {
                                  backgroundColor:
                                    'color-mix(in srgb, var(--warning-ink) 12%, transparent)',
                                }
                          }
                        >
                          {paid ? (
                            <>
                              <CheckCircleIcon className="w-3.5 h-3.5" />
                              <span>Paid</span>
                            </>
                          ) : (
                            <>
                              <ClockIcon className="w-3.5 h-3.5" />
                              <span>Pending</span>
                            </>
                          )}
                        </span>
                      </div>

                      {toInfo && toHasQr && !paid && (
                        <div className="pl-0 sm:pl-6 flex flex-wrap items-center gap-2.5 text-xs">
                          <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[var(--ink-secondary)]">
                            <SmartphoneIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" />
                            <span>{toUpiId ? `UPI: ${toUpiId}` : `${t.toName} UPI QR`}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setActiveUpiQr({
                                member: toInfo.member,
                                amountMinor: t.amountMinor,
                              })
                            }
                            className="rounded-lg inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 min-h-[32px] text-[11px] font-medium text-[var(--sage-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap no-print"
                          >
                            <QrCodeIcon className="w-3.5 h-3.5" />
                            Open UPI QR
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Right: Amount + Action Buttons (ONLY Remind, Email, Mark as Paid — NO Contact button) */}
                    <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between lg:justify-end gap-3">
                      <span
                        className={`font-mono-tabular text-xl font-bold sm:mr-2 ${
                          paid
                            ? 'line-through text-[var(--ink-muted)]'
                            : 'text-[var(--ink-primary)]'
                        }`}
                      >
                        {formatMoneyExact(t.amountMinor, trip.currency)}
                      </span>

                      <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto no-print">
                        {!paid && (
                          <>
                            <button
                              type="button"
                              disabled={!isCreditor || remindingKey === key || isReminded}
                              onClick={() =>
                                void handleQuickReminder(
                                  key,
                                  t.fromMemberId,
                                  t.fromName,
                                  t.toMemberId,
                                  t.toName,
                                  t.amountMinor
                                )
                              }
                              title={
                                !isCreditor
                                  ? `Switch "Viewing as" to ${t.toName} to send an in-app payment reminder`
                                  : isReminded
                                    ? 'In-app reminder already sent'
                                    : `Send in-app payment reminder to ${t.fromName}`
                              }
                              className="rounded-xl sm:rounded-lg inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 min-h-[44px] sm:min-h-[40px] text-xs font-semibold hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                              style={{
                                color: isReminded
                                  ? 'var(--sage-ink)'
                                  : isCreditor
                                    ? 'var(--warning-ink)'
                                    : 'var(--ink-muted)',
                              }}
                            >
                              <BellRingIcon className="w-3.5 h-3.5" />
                              {remindingKey === key
                                ? 'Sending...'
                                : isReminded
                                  ? 'Reminder Sent'
                                  : 'Remind'}
                            </button>

                            {mailHref && (
                              <a
                                href={mailHref}
                                className="rounded-xl sm:rounded-lg inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[44px] sm:min-h-[40px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 whitespace-nowrap"
                              >
                                <MailIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)]" />
                                Email
                              </a>
                            )}
                          </>
                        )}

                        <button
                          type="button"
                          disabled={togglingTransferKey === key}
                          onClick={() =>
                            openPaymentConfirmation({
                              key,
                              fromMemberId: t.fromMemberId,
                              fromName: t.fromName,
                              toMemberId: t.toMemberId,
                              toName: t.toName,
                              amountMinor: t.amountMinor,
                              desiredPaid: !paid,
                            })
                          }
                          className={`flex-1 sm:flex-initial rounded-xl sm:rounded-lg inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[44px] sm:min-h-[40px] text-xs font-semibold transition-all duration-150 disabled:opacity-50 cursor-pointer whitespace-nowrap ${
                            paid
                              ? 'border border-[var(--sage-ink)] bg-[var(--sage-tint)] text-[var(--sage-ink)] hover:opacity-90'
                              : 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)] hover:bg-[var(--accent-bg-hover)] shadow-xs'
                          }`}
                        >
                          {paid ? (
                            <CheckCircleIcon className="w-3.5 h-3.5" />
                          ) : (
                            <BanknoteIcon className="w-3.5 h-3.5" />
                          )}
                          {togglingTransferKey === key
                            ? 'Updating...'
                            : paid
                              ? 'Paid'
                              : 'Mark as Paid'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Trip Totals Strip */}
      <div className={`grid grid-cols-1 sm:grid-cols-3 gap-3 ${showPrintSheet ? 'no-print' : ''}`}>
        <div className="surface-glass-subtle p-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[var(--ink-secondary)]">Total Trip Cost</div>
            <div className="font-mono-tabular text-lg font-bold text-[var(--ink-primary)] mt-0.5">
              {formatMoneyExact(analytics.totalTripMinor, trip.currency)}
            </div>
          </div>
          <WalletIcon className="w-5 h-5 text-[var(--accent-ink)] shrink-0" />
        </div>

        <div className="surface-glass-subtle p-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[var(--ink-secondary)]">
              Avg / Active Member ({analytics.activeMemberCount})
            </div>
            <div className="font-mono-tabular text-lg font-bold text-[var(--ink-primary)] mt-0.5">
              {analytics.activeMemberCount > 0
                ? formatMoneyExact(analytics.averagePerActiveMemberMinor, trip.currency)
                : 'N/A'}
            </div>
          </div>
          <UsersIcon className="w-5 h-5 text-[var(--cobalt-ink)] shrink-0" />
        </div>

        <div className="surface-glass-subtle p-4 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-[var(--ink-secondary)]">Expenses Tracked</div>
            <div className="font-mono-tabular text-lg font-bold text-[var(--ink-primary)] mt-0.5">
              {expenses.length}
            </div>
          </div>
          <ReceiptIcon className="w-5 h-5 text-[var(--warning-ink)] shrink-0" />
        </div>
      </div>

      {/* Who Paid vs Actually Consumed Breakdown */}
      <div className={`surface-glass-card overflow-hidden ${showPrintSheet ? 'no-print' : ''}`}>
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]">
            Individual Breakdown: Paid vs. Consumed
          </h3>
          <span className="text-xs font-mono-tabular text-[var(--ink-secondary)]">
            {analytics.memberSummaries.length} members
          </span>
        </div>

        {/* Mobile Member Summary List */}
        <div className="md:hidden print:hidden divide-y divide-[var(--border-hairline)]">
          {analytics.memberSummaries.map((m, idx) => {
            const pos = m.netBalanceMinor > 0;
            const zero = m.netBalanceMinor === 0;
            const accent = getMemberAccent(idx);
            return (
              <div key={m.memberId} className="p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2 min-w-0">
                    <span
                      className="w-6 h-6 rounded-md inline-flex items-center justify-center font-mono-tabular text-[10px] font-bold text-[var(--accent-on-bg)] shrink-0"
                      style={{ backgroundColor: accent.solidBg }}
                    >
                      {getMemberInitials(m.name)}
                    </span>
                    <span className="font-semibold text-sm text-[var(--ink-primary)] truncate">
                      {m.name}
                    </span>
                    <span className="text-[11px] text-[var(--ink-secondary)] shrink-0">
                      ({m.expenseCountParticipated} splits)
                    </span>
                  </div>
                  <span
                    className={`font-mono-tabular text-xs font-semibold shrink-0 ${
                      zero
                        ? 'text-[var(--ink-secondary)]'
                        : pos
                          ? 'text-[var(--sage-ink)]'
                          : 'text-[var(--danger-ink)]'
                    }`}
                  >
                    {zero
                      ? formatMoneyExact(0, trip.currency)
                      : pos
                        ? `Gets back ${formatMoneyExact(m.netBalanceMinor, trip.currency)}`
                        : `Owes ${formatMoneyExact(Math.abs(m.netBalanceMinor), trip.currency)}`}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs font-mono-tabular text-[var(--ink-secondary)]">
                  <span>
                    Paid{' '}
                    <strong className="text-[var(--ink-primary)]">
                      {formatMoneyExact(m.totalPaidMinor, trip.currency)}
                    </strong>
                  </span>
                  <span>
                    Share{' '}
                    <strong className="text-[var(--ink-primary)]">
                      {formatMoneyExact(m.totalConsumedMinor, trip.currency)}
                    </strong>
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop & Tablet Breakdown Table (also visible in print) */}
        <div className="hidden md:block print:block overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[560px]">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 text-[11px] font-medium text-[var(--ink-secondary)]">
                <th className="py-2.5 px-6">Member</th>
                <th className="py-2.5 px-4 text-right">Total Paid</th>
                <th className="py-2.5 px-4 text-right">Actual Share</th>
                <th className="py-2.5 px-6 text-right">Net Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] text-sm">
              {analytics.memberSummaries.map((m, idx) => {
                const pos = m.netBalanceMinor > 0;
                const zero = m.netBalanceMinor === 0;
                const accent = getMemberAccent(idx);
                return (
                  <tr
                    key={m.memberId}
                    className="hover:bg-[var(--bg-subtle)]/40 transition-colors duration-100"
                  >
                    <td className="py-3 px-6 font-medium text-[var(--ink-primary)]">
                      <div className="inline-flex items-center gap-2.5">
                        <span
                          className="w-6 h-6 rounded-md inline-flex items-center justify-center font-mono-tabular text-[10px] font-bold text-[var(--accent-on-bg)] shrink-0"
                          style={{ backgroundColor: accent.solidBg }}
                        >
                          {getMemberInitials(m.name)}
                        </span>
                        <span>{m.name}</span>
                        <span className="text-xs text-[var(--ink-secondary)]">
                          ({m.expenseCountParticipated} splits)
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular text-[var(--ink-primary)]">
                      {formatMoneyExact(m.totalPaidMinor, trip.currency)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono-tabular text-[var(--ink-primary)]">
                      {formatMoneyExact(m.totalConsumedMinor, trip.currency)}
                    </td>
                    <td
                      className={`py-3 px-6 text-right font-mono-tabular font-semibold ${
                        zero
                          ? 'text-[var(--ink-secondary)]'
                          : pos
                            ? 'text-[var(--sage-ink)]'
                            : 'text-[var(--danger-ink)]'
                      }`}
                    >
                      {zero
                        ? formatMoneyExact(0, trip.currency)
                        : pos
                          ? `Gets back ${formatMoneyExact(m.netBalanceMinor, trip.currency)}`
                          : `Owes ${formatMoneyExact(Math.abs(m.netBalanceMinor), trip.currency)}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Charts: Category Pie + Bars, Daily Spending Trend, and Paid vs Consumed */}
      <div className={`space-y-6 ${showPrintSheet ? 'no-print' : ''}`}>
        <CategoryBreakdownChart
          items={analytics.categoryBreakdown}
          currency={trip.currency}
        />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <DaySpendingTrendChart
            days={analytics.dayTrend}
            currency={trip.currency}
          />
          <PaidVsConsumedChart
            summaries={analytics.memberSummaries}
            currency={trip.currency}
          />
        </div>
      </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Print & PDF Summary Sheet Overlay */}
      {showPrintSheet && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Print and PDF Trip Settlement Summary"
          onClick={() => {
            setShowPrintSheet(false);
            setPrintBlockedHint(false);
          }}
          className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-sm overflow-y-auto p-3 sm:p-6 print-only-sheet"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-4xl mx-auto my-2 sm:my-6 surface-modal animate-modal-enter p-5 sm:p-8 space-y-6"
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-4 no-print">
              <div>
                <h3 className="font-display text-xl font-bold tracking-tight text-[var(--ink-primary)]">
                  Print &amp; PDF Trip Summary
                </h3>
                <p className="text-xs text-[var(--ink-secondary)] mt-1">
                  {printBlockedHint
                    ? 'Direct browser printing is restricted in this embedded preview. Use Download PDF (.pdf) to save the full multi-page report directly.'
                    : 'Download the formatted multi-page PDF directly, copy the plain-text summary, or trigger browser print.'}
                </p>
              </div>

              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  className="col-span-2 sm:col-span-1 rounded-md inline-flex items-center justify-center gap-1.5 bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3.5 py-2 min-h-[42px] text-xs font-semibold hover:bg-[var(--accent-bg-hover)] transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  <DownloadIcon className="w-3.5 h-3.5" />
                  {downloadedPdf ? 'PDF Downloaded' : 'Download PDF (.pdf)'}
                </button>
                <button
                  type="button"
                  onClick={copyTextSummary}
                  className="rounded-md inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 min-h-[42px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  {copiedSummary ? (
                    <CheckIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" />
                  ) : (
                    <CopyIcon className="w-3.5 h-3.5" />
                  )}
                  {copiedSummary ? 'Copied Text' : 'Copy Text'}
                </button>
                <button
                  type="button"
                  onClick={handleBrowserPrint}
                  className="rounded-md inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 min-h-[42px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer whitespace-nowrap"
                >
                  <PrinterIcon className="w-3.5 h-3.5" />
                  Browser Print
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPrintSheet(false);
                    setPrintBlockedHint(false);
                  }}
                  className="col-span-2 sm:col-span-1 rounded-md inline-flex items-center justify-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2 min-h-[42px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors duration-150 cursor-pointer"
                >
                  <CloseIcon className="w-3.5 h-3.5" />
                  Close
                </button>
              </div>
            </div>

            {/* Paper-formatted Trip Summary Preview */}
            <div className="space-y-5">
              <div>
                <div className="text-xs font-mono-tabular text-[var(--accent-ink)] font-semibold">
                  TripSplit Summary / Code {trip.joinCode} / {isClosed ? 'Closed' : 'Open'}
                </div>
                <h2 className="font-display text-2xl font-bold tracking-tight text-[var(--ink-primary)] mt-1">
                  {trip.name}
                </h2>
                <p className="text-xs text-[var(--ink-secondary)] mt-1">
                  Route: {routeText}
                </p>
                <p className="text-xs font-mono-tabular text-[var(--ink-secondary)] mt-0.5">
                  Dates: {trip.startDate} to {trip.endDate} / Currency: {trip.currency}
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--ink-secondary)]">Total Cost</div>
                  <div className="font-mono-tabular text-base font-semibold text-[var(--ink-primary)] mt-0.5">
                    {formatMoneyExact(analytics.totalTripMinor, trip.currency)}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--ink-secondary)]">
                    Avg / Active ({analytics.activeMemberCount})
                  </div>
                  <div className="font-mono-tabular text-base font-semibold text-[var(--ink-primary)] mt-0.5">
                    {analytics.activeMemberCount > 0
                      ? formatMoneyExact(analytics.averagePerActiveMemberMinor, trip.currency)
                      : 'N/A'}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--ink-secondary)]">Expenses</div>
                  <div className="font-mono-tabular text-base font-semibold text-[var(--ink-primary)] mt-0.5">
                    {expenses.length}
                  </div>
                </div>
                <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] text-[var(--ink-secondary)]">Transfers</div>
                  <div className="font-mono-tabular text-base font-semibold text-[var(--ink-primary)] mt-0.5">
                    {analytics.simplifiedSettlements.length}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="font-display text-base font-semibold text-[var(--ink-primary)] border-b border-[var(--border-hairline)] pb-1.5">
                  Settlement Checklist (Minimum Transfers)
                </h4>
                {analytics.simplifiedSettlements.length === 0 ? (
                  <p className="text-xs text-[var(--ink-secondary)]">
                    All balances are completely settled.
                  </p>
                ) : (
                  <div className="rounded-md divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)]">
                    {analytics.simplifiedSettlements.map((t, idx) => {
                      const paid = isTransferMarkedPaid(
                        t.fromMemberId,
                        t.toMemberId,
                        t.amountMinor
                      );
                      return (
                        <div
                          key={`${t.fromMemberId}-${t.toMemberId}-${idx}`}
                          className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <span>
                            <span className="font-mono-tabular text-[var(--ink-secondary)] mr-2">
                              {String(idx + 1).padStart(2, '0')}.
                            </span>
                            <strong className="text-[var(--danger-ink)]">{t.fromName}</strong> pays{' '}
                            <strong className="text-[var(--accent-ink)]">{t.toName}</strong>
                          </span>
                          <span className="font-mono-tabular font-semibold text-[var(--ink-primary)]">
                            {formatMoneyExact(t.amountMinor, trip.currency)} ({paid ? 'Paid' : 'Pending'})
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <h4 className="font-display text-base font-semibold text-[var(--ink-primary)] border-b border-[var(--border-hairline)] pb-1.5">
                  Member Paid vs. Share Breakdown
                </h4>
                <div className="rounded-md divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)]">
                  {analytics.memberSummaries.map((m) => {
                    const bal =
                      m.netBalanceMinor === 0
                        ? 'Settled (0)'
                        : m.netBalanceMinor > 0
                          ? `Gets back ${formatMoneyExact(m.netBalanceMinor, trip.currency)}`
                          : `Owes ${formatMoneyExact(Math.abs(m.netBalanceMinor), trip.currency)}`;
                    return (
                      <div
                        key={m.memberId}
                        className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                      >
                        <div className="font-semibold text-[var(--ink-primary)]">
                          {m.name}{' '}
                          <span className="font-normal text-[var(--ink-secondary)]">
                            ({m.expenseCountParticipated} splits)
                          </span>
                        </div>
                        <div className="font-mono-tabular text-[var(--ink-secondary)] flex flex-wrap gap-x-4 gap-y-1">
                          <span>Paid: {formatMoneyExact(m.totalPaidMinor, trip.currency)}</span>
                          <span>Share: {formatMoneyExact(m.totalConsumedMinor, trip.currency)}</span>
                          <strong className="text-[var(--ink-primary)]">{bal}</strong>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Compact Stored UPI QR Modal */}
      {activeUpiQr && (
        <UpiQrModal
          member={activeUpiQr.member}
          currency={trip.currency}
          tripName={trip.name}
          amountMinor={activeUpiQr.amountMinor}
          onClose={() => setActiveUpiQr(null)}
        />
      )}

      {/* Confirmation Dialog for Closing Trip */}
      <ConfirmModal
        open={confirmCloseOpen}
        title="Close & Finalize Trip?"
        description={`Closing "${trip.name}" locks route edits, new expenses, and new member joins while preserving ${analytics.simplifiedSettlements.length} minimized settlement transfer(s) (${formatMoneyExact(analytics.totalTripMinor, trip.currency)} total spend). You can reopen the trip anytime as Admin.`}
        confirmLabel="Close Trip & Finalize"
        tone="primary"
        busy={togglingStatus}
        onCancel={() => setConfirmCloseOpen(false)}
        onConfirm={() => void executeStatusToggle()}
      />
    </div>
  );
}

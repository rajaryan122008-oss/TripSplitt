import React, { useMemo, useRef, useState } from 'react';
import {
  formatMoneyExact,
  getMemberAccent,
  getMemberInitials,
  toSafeMailtoHref,
  toSafeTelHref,
  type TripAnalytics,
} from '../shared/finance.ts';
import type {
  AuditEntry,
  MemberRole,
  Trip,
  TripExpense,
  TripMember,
  TripMessage,
  TripPoll,
  TripStop,
} from '../shared/types.ts';
import { getMemberUpiId, readAndCompressQrImageFile } from '../shared/upi.ts';
import { buildTripInviteUrl, type ResolvedShareOrigin } from '../shared/shareUrl.ts';
import {
  AlertTriangleIcon,
  CheckIcon,
  ContactIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  GlobeIcon,
  MailIcon,
  MessageIcon,
  PhoneIcon,
  PlusIcon,
  QrCodeIcon,
  SendIcon,
  ShieldCheckIcon,
  UsersIcon,
  WalletIcon,
} from './Icons.tsx';
import { ActivityPollsSection } from './ActivityPollsSection.tsx';
import { QrCodeGraphic, downloadTripQrPng } from './InviteQrModal.tsx';
import { MemberLeaveModal } from './MemberLeaveModal.tsx';
import { UpiQrModal } from './UpiQrModal.tsx';

interface MembersTabProps {
  trip: Trip;
  stops?: TripStop[];
  members: TripMember[];
  expenses?: TripExpense[];
  analytics?: TripAnalytics;
  messages: TripMessage[];
  polls?: TripPoll[];
  auditLog: AuditEntry[];
  actingMember: TripMember | null;
  focusedRecipientId: string | null;
  onClearFocusedRecipient: () => void;
  onAddMember: (payload: {
    name: string;
    joinedAt: string;
    email: string;
    phone: string;
    upiId: string;
    upiQr: string;
    contactNote: string;
  }) => Promise<boolean>;
  onUpdateMember: (
    memberId: string,
    payload: {
      status?: 'active' | 'left';
      role?: MemberRole;
      leftAt?: string;
      recalculateLaterExpenses?: boolean;
    }
  ) => Promise<boolean>;
  onUpdateContact: (
    memberId: string,
    payload: { email: string; phone: string; upiId: string; upiQr: string; contactNote: string }
  ) => Promise<boolean>;
  onSendMessage: (recipientMemberId: string | null, body: string) => Promise<boolean>;
  onCreatePoll?: (payload: {
    question: string;
    stopName: string;
    allowMultiple: boolean;
    options: string[];
  }) => Promise<boolean>;
  onVotePoll?: (pollId: string, optionId: string) => Promise<boolean>;
  onTogglePollStatus?: (pollId: string, status: 'open' | 'closed') => Promise<boolean>;
  onDeletePoll?: (pollId: string) => Promise<boolean>;
  onOpenInviteModal?: () => void;
  resolvedShare?: ResolvedShareOrigin;
  onNotify?: (kind: 'success' | 'info' | 'error', text: string) => void;
}

export function MembersTab({
  trip,
  stops = [],
  members,
  expenses = [],
  analytics,
  messages,
  polls = [],
  auditLog,
  actingMember,
  focusedRecipientId,
  onClearFocusedRecipient,
  onAddMember,
  onUpdateMember,
  onUpdateContact,
  onSendMessage,
  onCreatePoll,
  onVotePoll,
  onTogglePollStatus,
  onDeletePoll,
  onOpenInviteModal,
  resolvedShare,
  onNotify,
}: MembersTabProps) {
  const isAdmin = actingMember?.role === 'admin';
  const isClosed = trip.status === 'closed';

  const [newName, setNewName] = useState('');
  const [newJoinedAt, setNewJoinedAt] = useState(`${trip.endDate}T09:00`);
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newUpiId, setNewUpiId] = useState('');
  const [newUpiQr, setNewUpiQr] = useState('');
  const [newQrError, setNewQrError] = useState('');
  const [newContactNote, setNewContactNote] = useState('');
  const [adding, setAdding] = useState(false);

  const [leaveModalMemberId, setLeaveModalMemberId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Contact editor state
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editUpiId, setEditUpiId] = useState('');
  const [editUpiQr, setEditUpiQr] = useState('');
  const [editQrError, setEditQrError] = useState('');
  const [editNote, setEditNote] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [activeUpiQrMemberId, setActiveUpiQrMemberId] = useState<string | null>(null);

  // Message board composer state
  const [recipientId, setRecipientId] = useState<string>(focusedRecipientId || 'all');
  const [messageBody, setMessageBody] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [memberFormError, setMemberFormError] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const effectiveRecipientId = focusedRecipientId ?? recipientId;

  const memberAccentMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getMemberAccent>>();
    members.forEach((m, idx) => map.set(m.id, getMemberAccent(idx)));
    return map;
  }, [members]);

  const summaryByMemberId = useMemo(() => {
    const map = new Map<
      string,
      { totalPaidMinor: number; totalConsumedMinor: number; netBalanceMinor: number }
    >();
    if (analytics?.memberSummaries) {
      for (const s of analytics.memberSummaries) {
        map.set(s.memberId, {
          totalPaidMinor: s.totalPaidMinor,
          totalConsumedMinor: s.totalConsumedMinor,
          netBalanceMinor: s.netBalanceMinor,
        });
      }
      return map;
    }

    for (const m of members) {
      map.set(m.id, { totalPaidMinor: 0, totalConsumedMinor: 0, netBalanceMinor: 0 });
    }
    for (const exp of expenses) {
      const payer = map.get(exp.paidByMemberId);
      if (payer) payer.totalPaidMinor += exp.amountMinor;
      for (const sp of exp.splits) {
        const consumer = map.get(sp.memberId);
        if (consumer) consumer.totalConsumedMinor += sp.amountMinor;
      }
    }
    for (const val of map.values()) {
      val.netBalanceMinor = val.totalPaidMinor - val.totalConsumedMinor;
    }
    return map;
  }, [analytics, members, expenses]);

  const groupMetrics = useMemo(() => {
    const activeCount = members.filter((m) => m.status === 'active').length;
    const leftCount = members.length - activeCount;
    const totalSpendMinor =
      analytics?.totalTripMinor ?? expenses.reduce((sum, e) => sum + e.amountMinor, 0);
    const avgPerPersonMinor =
      analytics?.averagePerActiveMemberMinor ??
      (activeCount > 0 ? Math.round(totalSpendMinor / activeCount) : 0);
    return { activeCount, leftCount, totalSpendMinor, avgPerPersonMinor };
  }, [members, analytics, expenses]);

  const hasUsableShareOrigin = Boolean(resolvedShare?.origin);
  const shareUrl = hasUsableShareOrigin
    ? buildTripInviteUrl(resolvedShare!.origin, trip.joinCode)
    : `https://YOUR-PUBLISHED-DOMAIN/join/${encodeURIComponent(trip.joinCode)}`;

  const handleCopy = async (text: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify?.('success', `${label} copied to clipboard`);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      onNotify?.('error', 'Clipboard permission blocked by browser');
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMemberFormError(null);
    if (!newName.trim()) {
      setMemberFormError('Enter the traveler name before adding to the trip.');
      return;
    }
    setAdding(true);
    const ok = await onAddMember({
      name: newName.trim(),
      joinedAt: newJoinedAt,
      email: newEmail.trim(),
      phone: newPhone.trim(),
      upiId: newUpiId.trim(),
      upiQr: newUpiQr,
      contactNote: newContactNote.trim(),
    });
    setAdding(false);
    if (ok) {
      setNewName('');
      setNewEmail('');
      setNewPhone('');
      setNewUpiId('');
      setNewUpiQr('');
      setNewQrError('');
      setNewContactNote('');
    } else {
      setMemberFormError('Could not add member. Verify name, email, phone, or UPI details.');
    }
  };

  const startEditContact = (m: TripMember) => {
    setEditingContactId(m.id);
    setEditEmail(m.email || '');
    setEditPhone(m.phone || '');
    setEditUpiId(getMemberUpiId(m));
    setEditUpiQr(m.upiQr || '');
    setEditQrError('');
    setEditNote(m.contactNote || '');
  };

  const handleEditQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setEditQrError('');
    try {
      const compressed = await readAndCompressQrImageFile(file);
      setEditUpiQr(compressed);
    } catch (err) {
      setEditQrError(err instanceof Error ? err.message : 'Unable to read QR image.');
    }
  };

  const handleNewQrUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setNewQrError('');
    try {
      const compressed = await readAndCompressQrImageFile(file);
      setNewUpiQr(compressed);
    } catch (err) {
      setNewQrError(err instanceof Error ? err.message : 'Unable to read QR image.');
    }
  };

  const handleSaveContact = async (e: React.FormEvent, memberId: string) => {
    e.preventDefault();
    setSavingContact(true);
    const ok = await onUpdateContact(memberId, {
      email: editEmail.trim(),
      phone: editPhone.trim(),
      upiId: editUpiId.trim(),
      upiQr: editUpiQr,
      contactNote: editNote.trim(),
    });
    setSavingContact(false);
    if (ok) {
      setEditingContactId(null);
    }
  };

  const activeUpiQrMember = useMemo(
    () => members.find((m) => m.id === activeUpiQrMemberId) || null,
    [members, activeUpiQrMemberId]
  );

  const jumpToMessageMember = (memberId: string) => {
    onClearFocusedRecipient();
    setRecipientId(memberId);
    setTimeout(() => {
      composerRef.current?.focus();
      composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 30);
  };

  const handleMemberQuickUpdate = async (
    memberId: string,
    payload: { role?: 'admin' | 'member'; status?: 'active' | 'left' }
  ) => {
    setBusyMemberId(memberId);
    await onUpdateMember(memberId, payload);
    setBusyMemberId(null);
  };

  const handlePostMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessageError(null);
    if (!messageBody.trim()) {
      setMessageError('Write a message before sending.');
      return;
    }
    setSendingMsg(true);
    const targetId = effectiveRecipientId === 'all' ? null : effectiveRecipientId;
    const ok = await onSendMessage(targetId, messageBody.trim());
    setSendingMsg(false);
    if (ok) {
      setMessageBody('');
    } else {
      setMessageError('Could not send message right now. Please try again.');
    }
  };

  const inputClass =
    'w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/90 px-3 py-2 min-h-[40px] text-base sm:text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)] focus:ring-2 focus:ring-[var(--accent-tint)] transition-all';

  return (
    <div className="space-y-6">
      {/* 1. GROUP SUMMARY + INVITE STUDIO */}
      <section className="surface-glass-card p-4 sm:p-6 space-y-4 sm:space-y-5">
        <div className="flex flex-col lg:flex-row gap-5 lg:gap-6 lg:items-center justify-between">
          <div className="space-y-3.5 flex-1 min-w-0">
            <div>
              <div className="inline-flex items-center gap-2 text-xs font-mono-tabular font-bold uppercase tracking-wider text-[var(--accent-ink)]">
                <UsersIcon className="w-4 h-4" />
                <span>Group Summary &amp; Invite Directory</span>
              </div>
              <h2 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--ink-primary)] mt-1">
                {trip.name} Crew ({members.length})
              </h2>
              <p className="text-xs sm:text-sm text-[var(--ink-secondary)] mt-1 max-w-2xl">
                Invite travelers with the 8-char join code or QR, review collective spending, and
                manage contact or UPI details across the group.
              </p>
            </div>

            {/* Group Spending & Size Summary Bento */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
              <div className="surface-glass-subtle p-3 sm:p-3.5 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  <UsersIcon className="w-3.5 h-3.5 text-[var(--accent-ink)] shrink-0" />
                  <span className="truncate">Travelers</span>
                </div>
                <div className="font-mono-tabular text-base sm:text-lg font-extrabold text-[var(--ink-primary)] mt-1">
                  {members.length} {members.length === 1 ? 'member' : 'members'}
                </div>
                <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5 truncate">
                  {groupMetrics.activeCount} active
                  {groupMetrics.leftCount > 0 ? ` · ${groupMetrics.leftCount} left` : ''}
                </div>
              </div>

              <div className="surface-glass-subtle p-3 sm:p-3.5 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  <WalletIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)] shrink-0" />
                  <span className="truncate">Group Spend</span>
                </div>
                <div className="font-mono-tabular text-base sm:text-lg font-extrabold text-[var(--cobalt-ink)] mt-1 truncate">
                  {formatMoneyExact(groupMetrics.totalSpendMinor, trip.currency)}
                </div>
                <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5 truncate">
                  Avg / active:{' '}
                  {groupMetrics.activeCount > 0
                    ? formatMoneyExact(groupMetrics.avgPerPersonMinor, trip.currency)
                    : 'N/A'}
                </div>
              </div>

              <div className="col-span-2 sm:col-span-1 surface-glass-subtle p-3 sm:p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                    Join Code
                  </div>
                  <div className="font-mono-tabular text-base font-extrabold text-[var(--accent-ink)] mt-0.5 sm:mt-1">
                    {trip.joinCode}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(trip.joinCode, 'code', 'Join code')}
                  className="rounded-xl inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[42px] sm:min-h-[38px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer whitespace-nowrap"
                >
                  {copiedKey === 'code' ? (
                    <CheckIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" />
                  ) : (
                    <CopyIcon className="w-3.5 h-3.5" />
                  )}
                  {copiedKey === 'code' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            {(!resolvedShare?.isExternalReady || resolvedShare?.requiresDeployment) && (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--warning-ink)]/45 bg-[var(--warning-tint)]/25 px-3 py-2.5 text-[11px] text-[var(--ink-secondary)]">
                <AlertTriangleIcon className="w-3.5 h-3.5 text-[var(--warning-ink)] shrink-0 mt-0.5" />
                <span className="leading-relaxed">
                  {resolvedShare?.warning ||
                    'Deploy over HTTPS or set a public domain so external phones can scan and join.'}{' '}
                  {onOpenInviteModal && (
                    <button
                      type="button"
                      onClick={onOpenInviteModal}
                      className="font-semibold text-[var(--accent-ink)] underline cursor-pointer"
                    >
                      Configure Public URL
                    </button>
                  )}
                </span>
              </div>
            )}

            {/* Invite Actions */}
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={!hasUsableShareOrigin}
                onClick={() => handleCopy(shareUrl, 'link', 'Invite link')}
                className="btn-glow-accent rounded-xl inline-flex items-center justify-center gap-1.5 sm:gap-2 bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3 sm:px-4 py-2.5 min-h-[44px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-45 cursor-pointer whitespace-nowrap shrink-0"
              >
                {copiedKey === 'link' ? (
                  <CheckIcon className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <CopyIcon className="w-3.5 h-3.5 shrink-0" />
                )}
                <span className="truncate">{copiedKey === 'link' ? 'Copied Link' : 'Copy Invite Link'}</span>
              </button>

              <button
                type="button"
                disabled={!hasUsableShareOrigin}
                onClick={async () => {
                  if (!hasUsableShareOrigin) return;
                  await downloadTripQrPng(shareUrl, trip.joinCode);
                  setCopiedKey('qr');
                  onNotify?.('success', `Saved QR image for ${trip.joinCode}`);
                  setTimeout(() => setCopiedKey(null), 2000);
                }}
                className="rounded-xl inline-flex items-center justify-center gap-1.5 sm:gap-2 border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 px-3 sm:px-4 py-2.5 min-h-[44px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <DownloadIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{copiedKey === 'qr' ? 'QR Saved' : 'Download QR'}</span>
              </button>
            </div>
          </div>

          {/* Inline Scannable QR Code Card */}
          <div className="surface-glass-subtle p-3.5 sm:p-4 flex sm:inline-flex items-center gap-4 shrink-0 w-full lg:w-auto">
            {hasUsableShareOrigin ? (
              <QrCodeGraphic
                value={shareUrl}
                size={92}
                alt={`QR code to join ${trip.name}`}
              />
            ) : (
              <div className="w-[92px] h-[92px] rounded-lg border border-dashed border-[var(--warning-ink)]/60 bg-[var(--bg-surface)]/70 flex flex-col items-center justify-center p-2 text-center shrink-0">
                <GlobeIcon className="w-5 h-5 text-[var(--warning-ink)]" />
                <span className="text-[10px] font-semibold text-[var(--ink-secondary)] mt-1 leading-tight">
                  Deploy for QR
                </span>
              </div>
            )}
            <div className="space-y-2 min-w-0 flex-1">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[var(--accent-ink)]">
                  <QrCodeIcon className="w-3.5 h-3.5" />
                  <span>{hasUsableShareOrigin ? 'Scan to Join' : 'External QR Setup'}</span>
                </div>
                <p className="text-[11px] text-[var(--ink-secondary)] mt-0.5 max-w-[175px]">
                  {hasUsableShareOrigin
                    ? `Instant phone join link for ${trip.joinCode}.`
                    : `Publish or set your HTTPS domain for ${trip.joinCode}.`}
                </p>
              </div>
              {onOpenInviteModal && (
                <button
                  type="button"
                  onClick={onOpenInviteModal}
                  className="rounded-xl inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 min-h-[40px] text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <QrCodeIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                  Open QR &amp; URL Settings
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 2. MEMBER PROFILE CARDS DIRECTORY */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ContactIcon className="w-5 h-5 text-[var(--accent-ink)]" />
            <h3 className="font-display text-xl font-bold tracking-tight text-[var(--ink-primary)]">
              Member Profiles &amp; Contributions ({members.length})
            </h3>
          </div>
          <span className="text-xs text-[var(--ink-secondary)]">
            {isAdmin
              ? 'As Trip Admin, you can edit any profile, manage roles, or adjust trip windows.'
              : 'Update your own contact/UPI card or message anyone in the trip.'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {members.map((m, idx) => {
            const accent = getMemberAccent(idx);
            const isSelf = actingMember?.id === m.id;
            const canEditContact = isSelf || isAdmin;
            const isEditingThis = editingContactId === m.id;
            const mailHref = toSafeMailtoHref(
              m.email,
              `${trip.name} (${trip.joinCode})`,
              `Hi ${m.name}, reaching out from our ${trip.name} TripSplit group.`
            );
            const telHref = toSafeTelHref(m.phone);
            const memberUpiId = getMemberUpiId(m);
            const hasUpiQr = Boolean(memberUpiId || m.upiQr);
            const fin = summaryByMemberId.get(m.id) || {
              totalPaidMinor: 0,
              totalConsumedMinor: 0,
              netBalanceMinor: 0,
            };

            return (
              <article
                key={m.id}
                className="surface-glass-card surface-glass-interactive p-4 sm:p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3.5">
                  {/* Top Row: Avatar + Name + Role/Status */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="w-11 h-11 rounded-xl shrink-0 flex items-center justify-center font-mono-tabular text-sm font-extrabold text-[var(--accent-on-bg)] shadow-sm"
                        style={{ backgroundColor: accent.solidBg }}
                      >
                        {getMemberInitials(m.name)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <h4 className="font-display text-lg font-bold text-[var(--ink-primary)] truncate">
                            {m.name}
                          </h4>
                          {isSelf && (
                            <span
                              className="text-[11px] font-mono-tabular font-bold"
                              style={{ color: accent.ink }}
                            >
                              (You)
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono-tabular text-[var(--ink-secondary)] mt-0.5">
                          Joined {m.joinedAt.replace('T', ' ')}
                          {m.leftAt ? ` · Left ${m.leftAt.replace('T', ' ')}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] font-mono-tabular font-semibold shrink-0">
                      <span
                        className="inline-flex items-center gap-1"
                        style={{
                          color: m.role === 'admin' ? 'var(--cobalt-ink)' : 'var(--ink-secondary)',
                        }}
                      >
                        {m.role === 'admin' && <ShieldCheckIcon className="w-3.5 h-3.5" />}
                        {m.role === 'admin' ? 'Admin' : 'Member'}
                      </span>
                      <span className="text-[var(--border-strong)]" aria-hidden="true">
                        &middot;
                      </span>
                      <span
                        style={{
                          color: m.status === 'active' ? 'var(--sage-ink)' : 'var(--danger-ink)',
                        }}
                      >
                        {m.status === 'active' ? 'Active' : 'Left'}
                      </span>
                    </div>
                  </div>

                  {/* Contribution & Balance Strip */}
                  <div className="surface-glass-subtle px-3 sm:px-3.5 py-2.5 grid grid-cols-3 gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="text-[10px] font-medium text-[var(--ink-muted)] uppercase tracking-wider">
                        Paid
                      </div>
                      <div className="font-mono-tabular font-bold text-[var(--ink-primary)] mt-0.5 truncate">
                        {formatMoneyExact(fin.totalPaidMinor, trip.currency)}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[10px] font-medium text-[var(--ink-muted)] uppercase tracking-wider">
                        Share
                      </div>
                      <div className="font-mono-tabular font-bold text-[var(--ink-secondary)] mt-0.5 truncate">
                        {formatMoneyExact(fin.totalConsumedMinor, trip.currency)}
                      </div>
                    </div>
                    <div className="text-right min-w-0">
                      <div className="text-[10px] font-medium text-[var(--ink-muted)] uppercase tracking-wider">
                        Balance
                      </div>
                      <div
                        className="font-mono-tabular font-extrabold mt-0.5 truncate"
                        style={{
                          color:
                            fin.netBalanceMinor === 0
                              ? 'var(--ink-secondary)'
                              : fin.netBalanceMinor > 0
                                ? 'var(--sage-ink)'
                                : 'var(--coral-ink)',
                        }}
                      >
                        {fin.netBalanceMinor === 0
                          ? 'Settled'
                          : fin.netBalanceMinor > 0
                            ? `+${formatMoneyExact(fin.netBalanceMinor, trip.currency)}`
                            : `-${formatMoneyExact(Math.abs(fin.netBalanceMinor), trip.currency)}`}
                      </div>
                    </div>
                  </div>

                  {/* Contact Info or Inline Editor */}
                  {isEditingThis ? (
                    <form
                      onSubmit={(e) => handleSaveContact(e, m.id)}
                      className="rounded-xl border border-[var(--accent-ink)] bg-[var(--bg-canvas)]/90 p-3.5 space-y-3"
                    >
                      <div className="text-xs font-bold text-[var(--ink-primary)]">
                        Edit Contact &amp; UPI Details for {m.name}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-[var(--ink-secondary)] mb-1">
                            Email Address
                          </label>
                          <input
                            type="email"
                            value={editEmail}
                            onChange={(e) => setEditEmail(e.target.value)}
                            placeholder="name@example.com"
                            className={inputClass}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-[var(--ink-secondary)] mb-1">
                            Phone Number
                          </label>
                          <input
                            type="text"
                            value={editPhone}
                            onChange={(e) => setEditPhone(e.target.value)}
                            placeholder="+91 98200 00101"
                            className={`${inputClass} font-mono-tabular`}
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-[var(--ink-secondary)] mb-1">
                            UPI ID
                          </label>
                          <input
                            type="text"
                            value={editUpiId}
                            onChange={(e) => setEditUpiId(e.target.value)}
                            placeholder="name@okaxis"
                            className={`${inputClass} font-mono-tabular`}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-[var(--ink-secondary)] mb-1">
                            Stored UPI QR Image (Optional)
                          </label>
                          <div className="flex flex-wrap items-center gap-2 min-h-[40px]">
                            <label className="rounded-xl inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[38px] text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer">
                              <QrCodeIcon className="w-3.5 h-3.5" />
                              {editUpiQr ? 'Replace QR' : 'Store QR Image'}
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                onChange={handleEditQrUpload}
                                className="sr-only"
                              />
                            </label>
                            {editUpiQr && (
                              <button
                                type="button"
                                onClick={() => setEditUpiQr('')}
                                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 min-h-[38px] text-[11px] font-medium text-[var(--danger-ink)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                              >
                                Remove QR
                              </button>
                            )}
                          </div>
                          {editUpiQr && (
                            <div className="text-[10px] text-[var(--sage-ink)] mt-1">
                              QR image ready to store on profile.
                            </div>
                          )}
                          {editQrError && (
                            <div className="text-[10px] text-[var(--danger-ink)] mt-1">
                              {editQrError}
                            </div>
                          )}
                        </div>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[var(--ink-secondary)] mb-1">
                          Contact / Preference Note
                        </label>
                        <input
                          type="text"
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          placeholder="Preferred app or coordination note"
                          className={inputClass}
                        />
                      </div>
                      <div className="grid grid-cols-2 sm:flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingContactId(null)}
                          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingContact}
                          className="btn-glow-accent rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2 min-h-[40px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer disabled:opacity-50"
                        >
                          {savingContact ? 'Saving...' : 'Save Contact'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="border-t border-[var(--border-hairline)] pt-3 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-2 min-w-0">
                          <MailIcon className="w-3.5 h-3.5 text-[var(--accent-ink)] shrink-0" />
                          {mailHref ? (
                            <a
                              href={mailHref}
                              className="font-mono-tabular text-[var(--accent-ink)] hover:underline truncate"
                            >
                              {m.email}
                            </a>
                          ) : (
                            <span className="text-[var(--ink-muted)]">No email added</span>
                          )}
                        </div>
                        {m.email && (
                          <button
                            type="button"
                            onClick={() => handleCopy(m.email, `email-${m.id}`, `${m.name}'s email`)}
                            className="text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                          >
                            {copiedKey === `email-${m.id}` ? 'Copied' : 'Copy'}
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-2 min-w-0">
                          <PhoneIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)] shrink-0" />
                          {telHref ? (
                            <a
                              href={telHref}
                              className="font-mono-tabular text-[var(--cobalt-ink)] hover:underline truncate"
                            >
                              {m.phone}
                            </a>
                          ) : (
                            <span className="text-[var(--ink-muted)]">No phone added</span>
                          )}
                        </div>
                        {m.phone && (
                          <button
                            type="button"
                            onClick={() => handleCopy(m.phone, `phone-${m.id}`, `${m.name}'s phone`)}
                            className="text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                          >
                            {copiedKey === `phone-${m.id}` ? 'Copied' : 'Copy'}
                          </button>
                        )}
                      </div>

                      {/* UPI ID Row with Copy & Open QR option */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[var(--border-hairline)]">
                        <div className="inline-flex items-center gap-2 min-w-0">
                          <QrCodeIcon className="w-3.5 h-3.5 text-[var(--sage-ink)] shrink-0" />
                          {memberUpiId ? (
                            <span className="font-mono-tabular text-[var(--ink-primary)] truncate">
                              UPI: {memberUpiId}
                            </span>
                          ) : m.upiQr ? (
                            <span className="text-[var(--ink-primary)]">UPI QR stored</span>
                          ) : (
                            <span className="text-[var(--ink-muted)]">No UPI ID added</span>
                          )}
                        </div>

                        {hasUpiQr && (
                          <div className="inline-flex items-center gap-2 shrink-0">
                            {memberUpiId && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopy(memberUpiId, `upi-${m.id}`, `${m.name}'s UPI ID`)
                                }
                                className="text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                              >
                                {copiedKey === `upi-${m.id}` ? 'Copied' : 'Copy'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setActiveUpiQrMemberId(m.id)}
                              className="rounded-lg inline-flex items-center gap-1 border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 min-h-[32px] text-[11px] font-semibold text-[var(--sage-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap"
                            >
                              <QrCodeIcon className="w-3 h-3" />
                              Open QR
                            </button>
                          </div>
                        )}
                      </div>

                      {m.contactNote && (
                        <div className="pt-1.5 border-t border-[var(--border-hairline)] text-[11px] text-[var(--ink-secondary)]">
                          {m.contactNote}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Contact + Admin Footer Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-hairline)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => jumpToMessageMember(m.id)}
                      className="rounded-xl inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-3 py-2 min-h-[38px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                    >
                      <MessageIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                      Message {m.name}
                    </button>

                    {mailHref && (
                      <a
                        href={mailHref}
                        className="rounded-xl inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-3 py-2 min-h-[38px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                      >
                        <MailIcon className="w-3.5 h-3.5" />
                        Email
                      </a>
                    )}

                    {canEditContact && !isEditingThis && (
                      <button
                        type="button"
                        onClick={() => startEditContact(m)}
                        className="rounded-xl inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-3 py-2 min-h-[38px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <EditIcon className="w-3.5 h-3.5" />
                        Edit Contact
                      </button>
                    )}
                  </div>

                  {(isAdmin || isSelf) && !isClosed && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {m.status === 'active' ? (
                        <button
                          type="button"
                          onClick={() => setLeaveModalMemberId(m.id)}
                          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2.5 py-2 min-h-[38px] text-[11px] font-semibold text-[var(--danger-ink)] hover:bg-[var(--danger-tint)] transition-colors cursor-pointer"
                        >
                          Mark Left / Inactive
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setLeaveModalMemberId(m.id)}
                            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2.5 py-2 min-h-[38px] text-[11px] font-semibold text-[var(--danger-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                          >
                            Edit Leave Point
                          </button>
                          <button
                            type="button"
                            disabled={busyMemberId === m.id}
                            onClick={() => handleMemberQuickUpdate(m.id, { status: 'active' })}
                            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2.5 py-2 min-h-[38px] text-[11px] font-semibold text-[var(--sage-ink)] hover:bg-[var(--sage-tint)] transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {busyMemberId === m.id ? 'Updating...' : 'Rejoin Active'}
                          </button>
                        </>
                      )}

                      {isAdmin && (
                        <button
                          type="button"
                          disabled={busyMemberId === m.id}
                          onClick={() =>
                            handleMemberQuickUpdate(m.id, {
                              role: m.role === 'admin' ? 'member' : 'admin',
                            })
                          }
                          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-2 min-h-[38px] text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          {busyMemberId === m.id
                            ? 'Updating...'
                            : m.role === 'admin'
                              ? 'Set Member'
                              : 'Make Admin'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* 3. ACTIVITY POLLS */}
      <ActivityPollsSection
        polls={polls}
        members={members}
        stops={stops}
        actingMember={actingMember}
        isTripClosed={isClosed}
        onCreatePoll={onCreatePoll || (async () => false)}
        onVotePoll={onVotePoll || (async () => false)}
        onTogglePollStatus={onTogglePollStatus || (async () => false)}
        onDeletePoll={onDeletePoll || (async () => false)}
      />

      {/* 4. TRIP MESSAGE & CONTACT BOARD */}
      <section className="surface-glass-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] pb-3.5">
          <div>
            <h3 className="font-display text-xl font-bold tracking-tight text-[var(--ink-primary)] inline-flex items-center gap-2">
              <MessageIcon className="w-5 h-5 text-[var(--accent-ink)]" />
              <span>Trip Message &amp; Contact Board ({messages.length})</span>
            </h3>
            <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
              Post announcements to everyone or send a direct message to a specific traveler.
            </p>
          </div>
          {actingMember && (
            <span className="text-xs font-mono-tabular text-[var(--ink-secondary)]">
              Sending as <strong className="text-[var(--ink-primary)]">{actingMember.name}</strong>
            </span>
          )}
        </div>

        <form
          onSubmit={handlePostMessage}
          className="surface-glass-subtle p-4 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-start">
            <div className="md:col-span-4">
              <label
                htmlFor="message-recipient"
                className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5"
              >
                Send To
              </label>
              <select
                id="message-recipient"
                value={effectiveRecipientId}
                onChange={(e) => {
                  onClearFocusedRecipient();
                  setRecipientId(e.target.value);
                }}
                className={inputClass}
              >
                <option value="all">Everyone on This Trip</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    Direct to {m.name} {m.id === actingMember?.id ? '(Self note)' : ''}
                  </option>
                ))}
              </select>

              <div className="flex flex-wrap gap-1.5 mt-2.5">
                {[
                  {
                    label: 'Share UPI',
                    text: `You can pay me via ${actingMember?.contactNote || 'UPI / bank transfer'}.`,
                  },
                  {
                    label: 'Meetup timing',
                    text: 'Let us meet 20 minutes before departure at the main gate.',
                  },
                  {
                    label: 'Receipt check',
                    text: 'Uploaded my latest trip expense. Check your split when free!',
                  },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setMessageBody(preset.text)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 min-h-[34px] text-[11px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                  >
                    + {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="md:col-span-8 flex flex-col gap-2">
              <label
                htmlFor="message-body"
                className="block text-xs font-semibold text-[var(--ink-secondary)]"
              >
                Message
              </label>
              <textarea
                id="message-body"
                ref={composerRef}
                rows={3}
                maxLength={500}
                required
                value={messageBody}
                onChange={(e) => setMessageBody(e.target.value)}
                placeholder="Write a coordination note, train/cab update, or settlement message..."
                className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/90 px-3.5 py-2.5 text-base sm:text-sm text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)] focus:ring-2 focus:ring-[var(--accent-tint)]"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono-tabular text-[var(--ink-muted)]">
                  {messageBody.length}/500 characters
                </span>
                <button
                  type="submit"
                  disabled={sendingMsg || !messageBody.trim()}
                  className="btn-glow-accent rounded-xl inline-flex items-center gap-2 bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2 min-h-[42px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <SendIcon className="w-3.5 h-3.5" />
                  {sendingMsg ? 'Sending...' : 'Send Message'}
                </button>
              </div>
              {messageError && (
                <div role="alert" className="text-xs font-semibold text-[var(--danger-ink)]">
                  {messageError}
                </div>
              )}
            </div>
          </div>
        </form>

        {messages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 px-4 py-6 text-center">
            <p className="text-sm font-semibold text-[var(--ink-primary)]">No messages posted yet</p>
            <p className="text-xs text-[var(--ink-secondary)] mt-1">
              Send the first group announcement, meetup time, or payment note above.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {messages.map((msg) => {
              const senderAccent = memberAccentMap.get(msg.senderMemberId) || getMemberAccent(0);
              const isDirect = Boolean(msg.recipientMemberId);
              return (
                <li key={msg.id} className="py-3.5 flex items-start gap-3">
                  <div
                    className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center font-mono-tabular text-[11px] font-bold text-[var(--accent-on-bg)]"
                    style={{ backgroundColor: senderAccent.solidBg }}
                  >
                    {getMemberInitials(msg.senderName)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-[var(--ink-primary)]">
                          {msg.senderName}
                        </span>
                        <span
                          className="text-[11px] font-mono-tabular font-semibold"
                          style={{
                            color: isDirect ? 'var(--warning-ink)' : 'var(--accent-ink)',
                          }}
                        >
                          · {isDirect ? `Direct to ${msg.recipientName || 'Member'}` : 'To Everyone'}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono-tabular text-[var(--ink-muted)]">
                        {msg.createdAt.slice(0, 16).replace('T', ' ')}
                      </span>
                    </div>
                    <p className="text-sm text-[var(--ink-primary)] mt-1 leading-relaxed">
                      {msg.body}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 5. ADD LATE JOINER / MEMBER FORM */}
      {!isClosed && (
        <form
          onSubmit={handleJoinSubmit}
          className="surface-glass-card p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center gap-2">
            <PlusIcon className="w-4 h-4 text-[var(--accent-ink)]" />
            <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]">
              Add a Member (or Late Joiner)
            </h3>
          </div>
          {memberFormError && (
            <div
              role="alert"
              className="rounded-xl border border-[var(--danger-ink)] bg-[var(--danger-tint)] px-3.5 py-2.5 text-xs font-semibold text-[var(--danger-ink)]"
            >
              {memberFormError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                Person Name *
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Vikram"
                className={inputClass}
              />
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                Join Date &amp; Time *
              </label>
              <input
                type="datetime-local"
                required
                value={newJoinedAt}
                onChange={(e) => setNewJoinedAt(e.target.value)}
                className={`${inputClass} font-mono-tabular`}
              />
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                Email (Optional)
              </label>
              <input
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="vikram@example.com"
                className={inputClass}
              />
            </div>
            <div className="min-w-0">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                Phone (Optional)
              </label>
              <input
                type="text"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="+91 98200 00105"
                className={`${inputClass} font-mono-tabular`}
              />
            </div>
            <div>
              <button
                type="submit"
                disabled={adding}
                className="btn-glow-accent w-full rounded-xl inline-flex items-center justify-center gap-2 bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2.5 min-h-[44px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-50 cursor-pointer"
              >
                <PlusIcon className="w-3.5 h-3.5" />
                {adding ? 'Adding...' : 'Add to Trip'}
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                UPI ID (Optional)
              </label>
              <input
                type="text"
                value={newUpiId}
                onChange={(e) => setNewUpiId(e.target.value)}
                placeholder="e.g. vikram@okaxis"
                className={`${inputClass} font-mono-tabular`}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                Store UPI QR Image (Optional)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <label className="rounded-xl inline-flex items-center gap-1.5 border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer">
                  <QrCodeIcon className="w-3.5 h-3.5" />
                  {newUpiQr ? 'Replace QR' : 'Upload UPI QR'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleNewQrUpload}
                    className="sr-only"
                  />
                </label>
                {newUpiQr && (
                  <button
                    type="button"
                    onClick={() => setNewUpiQr('')}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 min-h-[40px] text-xs font-medium text-[var(--danger-ink)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
              {newUpiQr && (
                <div className="text-[11px] text-[var(--sage-ink)] mt-1">
                  UPI QR image attached for storage.
                </div>
              )}
              {newQrError && (
                <div className="text-[11px] text-[var(--danger-ink)] mt-1">{newQrError}</div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                Contact Note (Optional)
              </label>
              <input
                type="text"
                value={newContactNote}
                onChange={(e) => setNewContactNote(e.target.value)}
                placeholder="Preferred contact channel"
                className={inputClass}
              />
            </div>
          </div>
        </form>
      )}

      {/* 6. AUDIT / COLLABORATION ACTIVITY LOG */}
      <div className="surface-glass-card p-5 sm:p-6">
        <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)] mb-3">
          Recent Group Activity
        </h3>
        {auditLog.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/70 px-4 py-5 text-center">
            <p className="text-xs text-[var(--ink-secondary)]">No activity recorded yet.</p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)] text-xs">
            {auditLog.slice(0, 12).map((entry) => (
              <li
                key={entry.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1"
              >
                <div>
                  <span className="font-bold text-[var(--ink-primary)]">{entry.actorName}</span>{' '}
                  <span className="text-[var(--ink-secondary)]">/ {entry.action}:</span>{' '}
                  <span className="text-[var(--ink-primary)]">{entry.details}</span>
                </div>
                <span className="font-mono-tabular text-[var(--ink-muted)] shrink-0">
                  {entry.createdAt.slice(0, 16).replace('T', ' ')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Compact Stored UPI QR Modal */}
      {activeUpiQrMember && (
        <UpiQrModal
          member={activeUpiQrMember}
          currency={trip.currency}
          tripName={trip.name}
          onClose={() => setActiveUpiQrMemberId(null)}
        />
      )}

      {/* Mark Left / Inactive Modal */}
      {leaveModalMemberId && (
        <MemberLeaveModal
          trip={trip}
          stops={stops}
          members={members}
          expenses={expenses}
          actingMember={actingMember}
          initialMemberId={leaveModalMemberId}
          onUpdateMember={onUpdateMember}
          onClose={() => setLeaveModalMemberId(null)}
        />
      )}
    </div>
  );
}

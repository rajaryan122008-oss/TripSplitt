import { motion } from 'motion/react';
import {
  formatMoneyExact,
  type MemberFinancialSummary,
  type TripAnalytics,
} from '../shared/finance.ts';
import type { AppRoute, WorkspaceTab } from '../shared/routing.ts';
import type { FullTripData, TripMember } from '../shared/types.ts';
import {
  CheckIcon,
  CopyIcon,
  HomeIcon,
  MapRouteIcon,
  MessageIcon,
  QrCodeIcon,
  ReceiptIcon,
  ScaleArrowsIcon,
  ScaleIcon,
  UsersIcon,
} from './Icons.tsx';

interface TripWorkspaceHeroProps {
  tripData: FullTripData;
  analytics: TripAnalytics;
  actingMember: TripMember | null;
  actingSummary: MemberFinancialSummary | null;
  sseStatus: 'idle' | 'connected' | 'reconnecting';
  copiedInvite: boolean;
  activeTab: WorkspaceTab;
  onNavigate: (path: string, nextRoute: AppRoute) => void;
  onSwitchMember: (memberId: string) => void;
  onCopyShareUrl: () => void;
  onOpenInviteModal: () => void;
  onOpenGroupContact: () => void;
  onSelectWorkspaceTab: (tab: WorkspaceTab) => void;
}

export function TripWorkspaceHero({
  tripData,
  analytics,
  actingMember,
  actingSummary,
  sseStatus,
  copiedInvite,
  activeTab,
  onNavigate,
  onSwitchMember,
  onCopyShareUrl,
  onOpenInviteModal,
  onOpenGroupContact,
  onSelectWorkspaceTab,
}: TripWorkspaceHeroProps) {
  const pendingSettlementCount = analytics.simplifiedSettlements.filter(
    (t) =>
      !tripData.settlementRecords.some(
        (sr) =>
          sr.fromMemberId === t.fromMemberId &&
          sr.toMemberId === t.toMemberId &&
          sr.amountMinor === t.amountMinor
      )
  ).length;

  const tabs = [
    {
      id: 'route' as const,
      label: 'Route',
      count: tripData.stops.length,
      icon: <MapRouteIcon className="w-4 h-4" />,
    },
    {
      id: 'expenses' as const,
      label: 'Costs',
      count: tripData.expenses.length,
      icon: <ReceiptIcon className="w-4 h-4" />,
    },
    {
      id: 'members' as const,
      label: 'Group',
      count: tripData.members.length,
      icon: <UsersIcon className="w-4 h-4" />,
    },
    {
      id: 'settlement' as const,
      label: 'Settle Up',
      count: pendingSettlementCount,
      icon: <ScaleArrowsIcon className="w-4 h-4" />,
    },
  ];

  return (
    <section className="surface-glass-card p-3.5 sm:p-6 space-y-3.5 sm:space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3.5 sm:gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] sm:text-xs font-mono-tabular text-[var(--ink-secondary)]">
            <button
              type="button"
              onClick={() => onNavigate('/', { page: 'hub' })}
              className="hidden md:inline-flex items-center gap-1 text-[var(--accent-ink)] font-semibold hover:underline cursor-pointer py-0.5"
              title="Back to Home / All Trips"
            >
              <HomeIcon className="w-3.5 h-3.5" />
              <span>Home</span>
            </button>
            <span className="hidden md:inline text-[var(--border-strong)]" aria-hidden="true">
              &middot;
            </span>
            <span className="font-semibold text-[var(--accent-ink)] tracking-wide">
              {tripData.trip.joinCode}
            </span>
            <span className="text-[var(--border-strong)]" aria-hidden="true">
              &middot;
            </span>
            <span>
              {tripData.trip.startDate} to {tripData.trip.endDate}
            </span>
            <span className="text-[var(--border-strong)]" aria-hidden="true">
              &middot;
            </span>
            <span>{tripData.trip.currency}</span>
            <span className="text-[var(--border-strong)]" aria-hidden="true">
              &middot;
            </span>
            <span
              className={
                tripData.trip.status === 'closed'
                  ? 'text-[var(--danger-ink)] font-semibold'
                  : 'text-[var(--sage-ink)] font-semibold'
              }
            >
              {tripData.trip.status === 'closed' ? 'Closed' : 'Open'}
            </span>
            {sseStatus === 'connected' && (
              <>
                <span className="hidden sm:inline text-[var(--border-strong)]" aria-hidden="true">
                  &middot;
                </span>
                <span className="hidden sm:inline text-[var(--accent-ink)]">Live sync</span>
              </>
            )}
            {sseStatus === 'reconnecting' && (
              <>
                <span className="text-[var(--border-strong)]" aria-hidden="true">
                  &middot;
                </span>
                <span className="text-[var(--warning-ink)]">Reconnecting...</span>
              </>
            )}
          </div>

          <h1 className="font-display text-xl sm:text-3xl font-bold text-[var(--ink-primary)] [text-wrap:balance]">
            {tripData.trip.name}
          </h1>
          <p className="text-xs sm:text-sm text-[var(--ink-secondary)] break-words line-clamp-1 sm:line-clamp-none">
            {tripData.stops.map((s) => s.name).join(' → ')}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 no-print shrink-0">
          {/* Identity Switcher */}
          <div className="col-span-2 sm:w-auto rounded-xl sm:rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 flex items-center justify-between sm:justify-start gap-2 min-h-[44px] sm:min-h-[40px]">
            <label
              htmlFor="acting-member-select"
              className="text-xs text-[var(--ink-secondary)] whitespace-nowrap"
            >
              Viewing as:
            </label>
            <select
              id="acting-member-select"
              value={actingMember?.id || ''}
              onChange={(e) => onSwitchMember(e.target.value)}
              className="bg-transparent text-sm sm:text-xs font-semibold text-[var(--ink-primary)] focus:outline-none cursor-pointer flex-1 sm:flex-none text-right sm:text-left"
            >
              {tripData.members.map((m) => (
                <option
                  key={m.id}
                  value={m.id}
                  className="bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                >
                  {m.name} ({m.role === 'admin' ? 'Admin' : 'Member'})
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={onCopyShareUrl}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl sm:rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap min-h-[44px] sm:min-h-[40px]"
          >
            {copiedInvite ? (
              <CheckIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" />
            ) : (
              <CopyIcon className="w-3.5 h-3.5 text-[var(--ink-secondary)]" />
            )}
            <span className="sm:hidden">{copiedInvite ? 'Copied' : 'Copy Link'}</span>
            <span className="hidden sm:inline">{copiedInvite ? 'Link Copied' : 'Copy Invite Link'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenInviteModal}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl sm:rounded-md bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3.5 py-2 text-xs font-semibold hover:bg-[var(--accent-bg-hover)] transition-colors cursor-pointer whitespace-nowrap min-h-[44px] sm:min-h-[40px]"
          >
            <QrCodeIcon className="w-3.5 h-3.5" />
            Invite QR
          </button>

          <button
            type="button"
            onClick={onOpenGroupContact}
            className="hidden sm:inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)] px-3 py-2 text-xs font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap min-h-[40px]"
          >
            <MessageIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)]" />
            Contact Group
          </button>
        </div>
      </div>

      {/* Mobile Compact 2-Card Summary Strip (keeps primary workspace tab visible immediately) */}
      <div className="grid grid-cols-2 md:hidden gap-2.5">
        <button
          type="button"
          onClick={() => onSelectWorkspaceTab('expenses')}
          className="text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/75 p-3 cursor-pointer active:scale-[0.99] transition-transform"
        >
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
            <ReceiptIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)]" />
            <span>Group Spend</span>
          </div>
          <div className="font-mono-tabular text-base font-bold text-[var(--ink-primary)] mt-1">
            {formatMoneyExact(analytics.totalTripMinor, tripData.trip.currency)}
          </div>
          <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5">
            {tripData.expenses.length} logged
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectWorkspaceTab('settlement')}
          className="text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/75 p-3 cursor-pointer active:scale-[0.99] transition-transform"
        >
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
            <ScaleIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" />
            <span>Your Balance</span>
          </div>
          <div
            className="font-mono-tabular text-base font-bold mt-1"
            style={{
              color:
                !actingSummary || actingSummary.netBalanceMinor === 0
                  ? 'var(--ink-primary)'
                  : actingSummary.netBalanceMinor > 0
                    ? 'var(--sage-ink)'
                    : 'var(--danger-ink)',
            }}
          >
            {!actingSummary || actingSummary.netBalanceMinor === 0
              ? 'Settled (0)'
              : actingSummary.netBalanceMinor > 0
                ? `+${formatMoneyExact(actingSummary.netBalanceMinor, tripData.trip.currency)}`
                : `-${formatMoneyExact(Math.abs(actingSummary.netBalanceMinor), tripData.trip.currency)}`}
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 truncate">
            {!actingSummary || actingSummary.netBalanceMinor === 0
              ? 'No transfer owed'
              : actingSummary.netBalanceMinor > 0
                ? 'To receive'
                : 'Owed in settlement'}
          </div>
        </button>
      </div>

      {/* Desktop & Tablet 4-Card Scannable Glassmorphic Financial & Trip KPI Summary */}
      <div className="hidden md:grid md:grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onSelectWorkspaceTab('route')}
          className="group text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/75 hover:border-[var(--accent-ink)]/60 hover:bg-[var(--bg-subtle)] transition-all p-3.5 cursor-pointer"
        >
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)] group-hover:text-[var(--accent-ink)] transition-colors">
            <MapRouteIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
            <span>Route Progress</span>
          </div>
          <div className="font-mono-tabular text-base sm:text-lg font-bold text-[var(--ink-primary)] mt-1">
            {tripData.stops.length} stops · {Math.max(0, tripData.stops.length - 1)} legs
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 truncate">
            {tripData.trip.origin} → {tripData.trip.destination}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectWorkspaceTab('expenses')}
          className="group text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/75 hover:border-[var(--cobalt-ink)]/60 hover:bg-[var(--bg-subtle)] transition-all p-3.5 cursor-pointer"
        >
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)] group-hover:text-[var(--cobalt-ink)] transition-colors">
            <ReceiptIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)]" />
            <span>Total Group Spend</span>
          </div>
          <div className="font-mono-tabular text-base sm:text-lg font-bold text-[var(--ink-primary)] mt-1">
            {formatMoneyExact(analytics.totalTripMinor, tripData.trip.currency)}
          </div>
          <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5">
            {tripData.expenses.length}{' '}
            {tripData.expenses.length === 1 ? 'expense' : 'expenses'} logged
          </div>
        </button>

        <button
          type="button"
          onClick={() => onSelectWorkspaceTab('settlement')}
          className={`group text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/75 hover:bg-[var(--bg-subtle)] transition-all p-3.5 cursor-pointer ${
            !actingSummary || actingSummary.netBalanceMinor === 0
              ? 'hover:border-[var(--border-strong)]'
              : actingSummary.netBalanceMinor > 0
                ? 'hover:border-[var(--sage-ink)]/60'
                : 'hover:border-[var(--danger-ink)]/60'
          }`}
        >
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)] truncate">
            <ScaleIcon className="w-3.5 h-3.5 text-[var(--sage-ink)]" />
            <span>
              {actingMember ? `${actingMember.name}'s Net Balance` : 'Your Net Balance'}
            </span>
          </div>
          <div
            className="font-mono-tabular text-base sm:text-lg font-bold mt-1"
            style={{
              color:
                !actingSummary || actingSummary.netBalanceMinor === 0
                  ? 'var(--ink-primary)'
                  : actingSummary.netBalanceMinor > 0
                    ? 'var(--sage-ink)'
                    : 'var(--danger-ink)',
            }}
          >
            {!actingSummary || actingSummary.netBalanceMinor === 0
              ? 'Settled (0)'
              : actingSummary.netBalanceMinor > 0
                ? `+${formatMoneyExact(actingSummary.netBalanceMinor, tripData.trip.currency)}`
                : `-${formatMoneyExact(Math.abs(actingSummary.netBalanceMinor), tripData.trip.currency)}`}
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
            {!actingSummary || actingSummary.netBalanceMinor === 0
              ? 'No transfer owed'
              : actingSummary.netBalanceMinor > 0
                ? 'To receive in settlement'
                : 'Owed in settlement'}
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenGroupContact}
          className="group text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/75 hover:border-[var(--warning-ink)]/60 hover:bg-[var(--bg-subtle)] transition-all p-3.5 cursor-pointer"
        >
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)] group-hover:text-[var(--warning-ink)] transition-colors">
            <UsersIcon className="w-3.5 h-3.5 text-[var(--warning-ink)]" />
            <span>Group &amp; Polls</span>
          </div>
          <div className="font-mono-tabular text-base sm:text-lg font-bold text-[var(--ink-primary)] mt-1">
            {tripData.members.length} members · {(tripData.polls || []).length} polls
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
            {analytics.activeMemberCount} active · {(tripData.messages || []).length} notes
          </div>
        </button>
      </div>

      {/* Segmented Workspace Tabs (Desktop & Tablet) */}
      <div className="hidden md:flex justify-center border-t border-[var(--border-hairline)] pt-4 no-print">
        <div className="inline-flex items-center gap-1.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/80 backdrop-blur-md p-1.5 shadow-sm overflow-x-auto max-w-full">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectWorkspaceTab(tab.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative inline-flex items-center gap-2 rounded-xl px-4 py-2.5 min-h-[40px] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-200 ${
                  isActive
                    ? 'text-[var(--accent-on-bg)]'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)]/65'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="workspace-tab-active"
                    aria-hidden="true"
                    transition={{
                      type: 'spring',
                      stiffness: 420,
                      damping: 34,
                    }}
                    className="absolute inset-0 rounded-xl bg-[var(--accent-bg)] shadow-xs"
                  />
                )}
                <span className="relative z-10 inline-flex items-center gap-2">
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <span
                      className={`font-mono-tabular text-[11px] px-1.5 py-0.5 rounded-md transition-colors duration-200 ${
                        isActive
                          ? 'bg-black/15 text-[var(--accent-on-bg)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

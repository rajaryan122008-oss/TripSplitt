import type { RefObject } from 'react';
import { formatMoneyExact } from '../shared/finance.ts';
import type { AppRoute, ThemeMode, WorkspaceTab } from '../shared/routing.ts';
import type { FullTripData, TripMember, TripNotification } from '../shared/types.ts';
import {
  ArrowRightIcon,
  BellIcon,
  BellRingIcon,
  ClockIcon,
  HomeIcon,
  MoonIcon,
  SunIcon,
  WalletIcon,
} from './Icons.tsx';

interface AppHeaderProps {
  route: AppRoute;
  theme: ThemeMode;
  isInsideTrip: boolean;
  tripData: FullTripData | null;
  actingMember: TripMember | null;
  notifContainerRef: RefObject<HTMLDivElement | null>;
  notifPanelOpen: boolean;
  unreadNotifCount: number;
  loadingNotifications: boolean;
  visibleNotifications: TripNotification[];
  markingAllRead: boolean;
  markingNotifId: string | null;
  onNavigate: (path: string, nextRoute: AppRoute) => void;
  onToggleNotifPanel: () => void;
  onMarkAllRead: () => void;
  onMarkNotificationRead: (notif: TripNotification) => void;
  onViewSettlementFromNotif: (notif: TripNotification) => void;
  onToggleTheme: () => void;
  onSelectWorkspaceTab: (tab: WorkspaceTab, opts?: { openExpenseForm?: boolean }) => void;
}

export function AppHeader({
  route,
  theme,
  isInsideTrip,
  tripData,
  actingMember,
  notifContainerRef,
  notifPanelOpen,
  unreadNotifCount,
  loadingNotifications,
  visibleNotifications,
  markingAllRead,
  markingNotifId,
  onNavigate,
  onToggleNotifPanel,
  onMarkAllRead,
  onMarkNotificationRead,
  onViewSettlementFromNotif,
  onToggleTheme,
  onSelectWorkspaceTab,
}: AppHeaderProps) {
  return (
    <header className="surface-glass-nav no-print sticky top-0 z-30">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-6">
        {/* Zone 1: Clean Brand Wordmark & Direct Home Navigation Option */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('/', { page: 'hub' })}
            className="inline-flex items-center gap-2.5 font-display text-lg sm:text-xl font-bold tracking-tight text-[var(--ink-primary)] whitespace-nowrap cursor-pointer transition-opacity hover:opacity-85"
            title="TripSplit Home"
          >
            <div className="w-8 h-8 rounded-lg bg-[var(--accent-tint)] border border-[var(--accent-ink)]/30 flex items-center justify-center shrink-0 text-[var(--accent-ink)] shadow-xs">
              <svg viewBox="0 0 24 24" fill="none" className="w-4.5 h-4.5" aria-hidden="true">
                <path d="M4 19L10 6L14 12L20 4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="10" cy="6" r="2" fill="currentColor" />
                <circle cx="20" cy="4" r="2" fill="currentColor" />
                <circle cx="4" cy="19" r="2" fill="currentColor" />
                <path d="M14 12L18 20" stroke="var(--coral-ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="2 3" />
                <circle cx="18" cy="20" r="2" fill="var(--coral-ink)" />
              </svg>
            </div>
            <span className="font-extrabold tracking-tight">TripSplit</span>
          </button>

          {/* Home / Back to All Trips (shown outside hub to avoid redundancy on homepage) */}
          {route.page !== 'hub' && (
            <button
              type="button"
              onClick={() => onNavigate('/', { page: 'hub' })}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer min-h-[40px]"
              title="Navigate to Home Page"
            >
              <HomeIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
              <span className="sm:hidden">Trips</span>
              <span className="hidden sm:inline">Home</span>
            </button>
          )}
        </div>

        {/* Zone 2: Global Breadcrumb / Directory Navigation (Desktop) */}
        {isInsideTrip && tripData ? (
          <nav aria-label="Workspace breadcrumb" className="hidden md:flex items-center gap-3 text-xs sm:text-sm text-[var(--ink-secondary)] min-w-0">
            <button
              type="button"
              onClick={() => onNavigate('/', { page: 'hub' })}
              className="font-medium hover:text-[var(--ink-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1"
              title="Go to Home"
            >
              All Trips
            </button>
            <span className="text-[var(--border-strong)]" aria-hidden="true">/</span>
            <span className="font-medium text-[var(--ink-primary)] truncate max-w-[260px]">
              {tripData.trip.name}
            </span>
            <span className="font-mono-tabular text-xs font-semibold text-[var(--accent-ink)] shrink-0">
              {tripData.trip.joinCode}
            </span>
          </nav>
        ) : (
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[var(--ink-secondary)]">
            <button
              type="button"
              onClick={() => onNavigate('/', { page: 'hub' })}
              className={`whitespace-nowrap shrink-0 cursor-pointer transition-colors py-1 border-b-2 ${
                route.page === 'hub'
                  ? 'text-[var(--accent-ink)] font-semibold border-[var(--accent-ink)]'
                  : 'border-transparent hover:text-[var(--ink-primary)]'
              }`}
            >
              All Trips
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/join', { page: 'join', code: '' })}
              className={`whitespace-nowrap shrink-0 cursor-pointer transition-colors py-1 border-b-2 ${
                route.page === 'join'
                  ? 'text-[var(--accent-ink)] font-semibold border-[var(--accent-ink)]'
                  : 'border-transparent hover:text-[var(--ink-primary)]'
              }`}
            >
              Join by Code
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/terms', { page: 'terms' })}
              className={`whitespace-nowrap shrink-0 cursor-pointer transition-colors py-1 border-b-2 ${
                route.page === 'terms'
                  ? 'text-[var(--accent-ink)] font-semibold border-[var(--accent-ink)]'
                  : 'border-transparent hover:text-[var(--ink-primary)]'
              }`}
            >
              Terms
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/privacy', { page: 'privacy' })}
              className={`whitespace-nowrap shrink-0 cursor-pointer transition-colors py-1 border-b-2 ${
                route.page === 'privacy'
                  ? 'text-[var(--accent-ink)] font-semibold border-[var(--accent-ink)]'
                  : 'border-transparent hover:text-[var(--ink-primary)]'
              }`}
            >
              Privacy
            </button>
          </nav>
        )}

        {/* Zone 3: Notification Bell + Theme Toggle + Primary Action */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Persistent In-App Notification Bell & Popover */}
          <div ref={notifContainerRef} className="relative">
            <button
              type="button"
              onClick={onToggleNotifPanel}
              aria-label={`Payment notifications${unreadNotifCount > 0 ? `, ${unreadNotifCount} unread` : ''}`}
              aria-expanded={notifPanelOpen}
              aria-haspopup="dialog"
              className="relative inline-flex items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/85 px-2.5 py-2 text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer min-h-[40px] min-w-[40px]"
              title="Payment Reminders"
            >
              {unreadNotifCount > 0 ? (
                <BellRingIcon className="w-4 h-4 text-[var(--coral-ink)]" />
              ) : (
                <BellIcon className="w-4 h-4 text-[var(--ink-secondary)]" />
              )}
              {unreadNotifCount > 0 && (
                <span
                  data-testid="notification-unread-badge"
                  className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--coral-bg)] text-white font-mono-tabular text-[10px] font-bold inline-flex items-center justify-center shadow-sm"
                >
                  {unreadNotifCount > 99 ? '99+' : unreadNotifCount}
                </span>
              )}
            </button>

            {notifPanelOpen && (
              <div
                role="dialog"
                aria-label="Payment reminder notifications"
                className="fixed sm:absolute right-3 left-3 sm:left-auto sm:right-0 top-16 sm:top-full sm:mt-2 w-auto sm:w-[390px] surface-modal z-50 overflow-hidden animate-modal-enter"
              >
                <div className="px-4 py-3 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 bg-[var(--bg-elevated)]/60">
                  <div>
                    <div className="flex items-center gap-2">
                      <BellRingIcon className="w-4 h-4 text-[var(--coral-ink)]" />
                      <h3 className="font-display text-sm font-bold text-[var(--ink-primary)]">
                        Payment Reminders
                      </h3>
                      {unreadNotifCount > 0 && (
                        <span className="font-mono-tabular text-[11px] font-bold text-[var(--coral-ink)]">
                          {unreadNotifCount} unread
                        </span>
                      )}
                    </div>
                    {isInsideTrip && actingMember && (
                      <p className="text-[11px] text-[var(--ink-muted)] mt-0.5">
                        Inbox for {actingMember.name}
                      </p>
                    )}
                  </div>

                  {unreadNotifCount > 0 && (
                    <button
                      type="button"
                      disabled={markingAllRead}
                      onClick={onMarkAllRead}
                      className="text-[11px] font-semibold text-[var(--accent-ink)] hover:underline cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      {markingAllRead ? 'Marking...' : 'Mark all as read'}
                    </button>
                  )}
                </div>

                <div className="max-h-[380px] overflow-y-auto divide-y divide-[var(--border-hairline)]">
                  {loadingNotifications && visibleNotifications.length === 0 ? (
                    <div className="p-5 space-y-2.5">
                      <div className="skeleton-block h-4 w-48" />
                      <div className="skeleton-block h-3 w-full" />
                    </div>
                  ) : visibleNotifications.length === 0 ? (
                    <div className="p-6 text-center space-y-2">
                      <div className="w-10 h-10 rounded-full bg-[var(--bg-elevated)] mx-auto inline-flex items-center justify-center text-[var(--ink-muted)]">
                        <BellIcon className="w-5 h-5" />
                      </div>
                      <p className="text-xs font-semibold text-[var(--ink-primary)]">
                        No payment reminders right now
                      </p>
                      <p className="text-[11px] text-[var(--ink-muted)] leading-relaxed">
                        {isInsideTrip && actingMember
                          ? `When a creditor reminds ${actingMember.name} about a pending settlement, it appears here.`
                          : 'Open a trip workspace to receive and manage your in-app payment reminders.'}
                      </p>
                    </div>
                  ) : (
                    visibleNotifications.map((notif) => (
                      <div
                        key={notif.id}
                        className={`p-4 space-y-2.5 transition-colors ${
                          notif.isRead
                            ? 'bg-transparent opacity-80'
                            : 'bg-[var(--accent-tint)]/35'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                notif.isRead ? 'bg-[var(--border-strong)]' : 'bg-[var(--coral-bg)]'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="text-xs font-bold text-[var(--ink-primary)] truncate">
                              {notif.tripName || 'Trip Settlement'}
                            </span>
                          </div>
                          <span className="font-mono-tabular text-xs font-extrabold text-[var(--coral-ink)] shrink-0">
                            {formatMoneyExact(notif.amountMinor, notif.currency)}
                          </span>
                        </div>

                        <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                          {notif.message}
                        </p>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono-tabular text-[var(--ink-muted)]">
                            <ClockIcon className="w-3 h-3" />
                            <span>
                              From {notif.senderName} · {notif.createdAt.slice(0, 16).replace('T', ' ')}
                            </span>
                          </span>

                          <div className="flex items-center gap-2">
                            {!notif.isRead && (
                              <button
                                type="button"
                                disabled={markingNotifId === notif.id}
                                onClick={() => onMarkNotificationRead(notif)}
                                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {markingNotifId === notif.id ? 'Saving...' : 'Mark as read'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onViewSettlementFromNotif(notif)}
                              className="rounded-lg bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-2.5 py-1 text-[11px] font-bold hover:bg-[var(--accent-bg-hover)] transition-colors cursor-pointer inline-flex items-center gap-1"
                            >
                              <span>View Settlement</span>
                              <ArrowRightIcon className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/85 px-2.5 sm:px-3 py-2 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap shrink-0 min-h-[40px] min-w-[40px]"
          >
            {theme === 'light' ? (
              <>
                <MoonIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                <span className="hidden sm:inline">Dark</span>
              </>
            ) : (
              <>
                <SunIcon className="w-3.5 h-3.5 text-[var(--warning-ink)]" />
                <span className="hidden sm:inline">Light</span>
              </>
            )}
          </button>

          {isInsideTrip && tripData && (
            <button
              type="button"
              onClick={() => onSelectWorkspaceTab('expenses', { openExpenseForm: true })}
              disabled={tripData.trip.status === 'closed'}
              className="btn-glow-accent inline-flex items-center gap-1.5 sm:gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3 sm:px-4 py-2 text-xs font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer min-h-[40px]"
            >
              <WalletIcon className="w-3.5 h-3.5" />
              <span className="sm:hidden">+ Expense</span>
              <span className="hidden sm:inline">Add Expense</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile Secondary Nav Strip when outside a trip */}
      {!isInsideTrip && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/90 px-3 py-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar text-xs font-medium text-[var(--ink-secondary)]"
        >
          <button
            type="button"
            onClick={() => onNavigate('/', { page: 'hub' })}
            className={`rounded-lg px-3 py-1.5 min-h-[36px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              route.page === 'hub'
                ? 'bg-[var(--accent-tint)] text-[var(--accent-ink)] font-semibold'
                : 'hover:text-[var(--ink-primary)]'
            }`}
          >
            All Trips
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/join', { page: 'join', code: '' })}
            className={`rounded-lg px-3 py-1.5 min-h-[36px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              route.page === 'join'
                ? 'bg-[var(--accent-tint)] text-[var(--accent-ink)] font-semibold'
                : 'hover:text-[var(--ink-primary)]'
            }`}
          >
            Join by Code
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/terms', { page: 'terms' })}
            className={`rounded-lg px-3 py-1.5 min-h-[36px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              route.page === 'terms'
                ? 'bg-[var(--accent-tint)] text-[var(--accent-ink)] font-semibold'
                : 'hover:text-[var(--ink-primary)]'
            }`}
          >
            Terms
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/privacy', { page: 'privacy' })}
            className={`rounded-lg px-3 py-1.5 min-h-[36px] whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              route.page === 'privacy'
                ? 'bg-[var(--accent-tint)] text-[var(--accent-ink)] font-semibold'
                : 'hover:text-[var(--ink-primary)]'
            }`}
          >
            Privacy
          </button>
        </nav>
      )}
    </header>
  );
}

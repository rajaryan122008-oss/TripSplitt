import { motion } from 'motion/react';
import type { TripAnalytics } from '../shared/finance.ts';
import type { AppRoute, ThemeMode, ToastMessage, WorkspaceTab } from '../shared/routing.ts';
import type { FullTripData } from '../shared/types.ts';
import {
  CheckCircleIcon,
  CloseIcon,
  MapRouteIcon,
  ReceiptIcon,
  ScaleArrowsIcon,
  UsersIcon,
} from './Icons.tsx';

interface AppFooterProps {
  theme: ThemeMode;
  isInsideTrip: boolean;
  onToggleTheme: () => void;
  onNavigate: (path: string, nextRoute: AppRoute) => void;
}

export function AppFooter({
  theme,
  isInsideTrip,
  onToggleTheme,
  onNavigate,
}: AppFooterProps) {
  return (
    <footer
      className={`border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] mt-8 sm:mt-12 no-print ${
        isInsideTrip ? 'pb-24 md:pb-0' : ''
      }`}
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[var(--ink-secondary)] text-center sm:text-left">
        <div>TripSplit · Collaborative Group Trip Planner &amp; Settlement Ledger</div>
        <div className="flex flex-wrap items-center justify-center gap-5 sm:gap-6">
          <button
            type="button"
            onClick={onToggleTheme}
            className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
          >
            {theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/', { page: 'hub' })}
            className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
          >
            All Trips
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/terms', { page: 'terms' })}
            className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
          >
            Terms of Service
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/privacy', { page: 'privacy' })}
            className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
          >
            Privacy Policy
          </button>
        </div>
      </div>
    </footer>
  );
}

interface ToastStackProps {
  toasts: ToastMessage[];
  isInsideTrip: boolean;
  onDismiss: (id: number) => void;
}

export function ToastStack({ toasts, isInsideTrip, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className={`fixed right-3 sm:right-5 z-50 flex flex-col gap-2 max-w-xs sm:max-w-sm w-full pointer-events-none no-print ${
        isInsideTrip ? 'bottom-20 md:bottom-5' : 'bottom-5'
      }`}
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className={`pointer-events-auto animate-toast-enter surface-modal px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs font-medium ${
            toast.kind === 'error'
              ? 'border-[var(--danger-ink)] text-[var(--danger-ink)]'
              : toast.kind === 'success'
                ? 'border-[var(--accent-ink)] text-[var(--ink-primary)]'
                : 'border-[var(--border-strong)] text-[var(--ink-primary)]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircleIcon
              className={`w-4 h-4 shrink-0 ${
                toast.kind === 'error'
                  ? 'text-[var(--danger-ink)]'
                  : toast.kind === 'success'
                    ? 'text-[var(--sage-ink)]'
                    : 'text-[var(--accent-ink)]'
              }`}
            />
            <span className="truncate">{toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
            className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] p-0.5 cursor-pointer shrink-0"
          >
            <CloseIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

interface MobileBottomNavProps {
  tripData: FullTripData;
  analytics: TripAnalytics | null;
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
}

export function MobileBottomNav({
  tripData,
  analytics,
  activeTab,
  onSelectTab,
}: MobileBottomNavProps) {
  const pendingSettlementCount = (analytics?.simplifiedSettlements ?? []).filter(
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
    <nav
      aria-label="Trip sections"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border-hairline)] surface-glass-nav grid grid-cols-4 pb-[env(safe-area-inset-bottom)] no-print"
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectTab(tab.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 py-2 min-h-[56px] text-[11px] font-bold transition-all cursor-pointer ${
              isActive
                ? 'text-[var(--accent-ink)] bg-[var(--accent-tint)]/55'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {isActive && (
              <motion.span
                layoutId="mobile-tab-active"
                aria-hidden="true"
                transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                className="absolute top-0 inset-x-3 h-0.5 rounded-full bg-[var(--accent-ink)]"
              />
            )}
            <span className="relative inline-flex items-center justify-center">
              {tab.icon}
              {tab.count > 0 && (
                <span className="ml-1 font-mono-tabular text-[10px] font-bold opacity-80">
                  {tab.count}
                </span>
              )}
            </span>
            <span>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

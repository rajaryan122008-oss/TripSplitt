import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRightIcon,
  BellIcon,
  BellRingIcon,
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  HomeIcon,
  MapRouteIcon,
  MessageIcon,
  MoonIcon,
  QrCodeIcon,
  ReceiptIcon,
  RouteCompassIcon,
  ScaleArrowsIcon,
  ScaleIcon,
  SunIcon,
  UsersIcon,
  WalletIcon,
} from './components/Icons.tsx';
import type { JoinTripResult } from './components/JoinTripView.tsx';
import { TripHubView } from './components/TripHubView.tsx';

const ExpensesTab = lazy(() =>
  import('./components/ExpensesTab.tsx').then((m) => ({ default: m.ExpensesTab }))
);
const InviteModal = lazy(() =>
  import('./components/InviteQrModal.tsx').then((m) => ({ default: m.InviteModal }))
);
const JoinTripView = lazy(() =>
  import('./components/JoinTripView.tsx').then((m) => ({ default: m.JoinTripView }))
);
const PrivacyPolicyView = lazy(() =>
  import('./components/LegalViews.tsx').then((m) => ({ default: m.PrivacyPolicyView }))
);
const TermsOfServiceView = lazy(() =>
  import('./components/LegalViews.tsx').then((m) => ({ default: m.TermsOfServiceView }))
);
const MembersTab = lazy(() =>
  import('./components/MembersTab.tsx').then((m) => ({ default: m.MembersTab }))
);
const RoutePlannerTab = lazy(() =>
  import('./components/RoutePlannerTab.tsx').then((m) => ({ default: m.RoutePlannerTab }))
);
const SettlementTab = lazy(() =>
  import('./components/SettlementTab.tsx').then((m) => ({ default: m.SettlementTab }))
);
import {
  computeEqualSplits,
  computeTripAnalytics,
  formatMoneyExact,
} from './shared/finance.ts';
import {
  buildTripInviteUrl,
  normalizeBaseOrigin,
  resolveEffectiveShareOrigin,
  type InviteConfigResponse,
} from './shared/shareUrl.ts';
import type {
  ExpenseCategory,
  FullTripData,
  MemberRole,
  SplitType,
  StopSuggestionResult,
  TravelMode,
  TripExpense,
  TripNotification,
  TripSummary,
} from './shared/types.ts';

type WorkspaceTab = 'route' | 'expenses' | 'members' | 'settlement';
type ThemeMode = 'light' | 'dark';

interface ToastMessage {
  id: number;
  kind: 'success' | 'info' | 'error';
  text: string;
}

type AppRoute =
  | { page: 'hub' }
  | { page: 'trip'; code: string }
  | { page: 'join'; code: string }
  | { page: 'terms' }
  | { page: 'privacy' };

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function parseLocationPath(pathname: string, search = ''): AppRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/terms') return { page: 'terms' };
  if (clean === '/privacy') return { page: 'privacy' };
  if (clean.startsWith('/trip/')) {
    const code = safeDecodeSegment(clean.slice(6));
    if (code) return { page: 'trip', code };
  }
  if (clean.startsWith('/join/')) {
    const code = safeDecodeSegment(clean.slice(6));
    if (code) return { page: 'join', code };
  }
  if (search) {
    try {
      const params = new URLSearchParams(search);
      const queryCode = (params.get('join') || (clean === '/join' ? params.get('code') : '') || '').trim();
      if (queryCode) {
        return { page: 'join', code: queryCode };
      }
    } catch {
      // Ignore malformed search query
    }
  }
  if (clean === '/join') {
    return { page: 'join', code: '' };
  }
  return { page: 'hub' };
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('tripsplit_theme_explicit');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage read errors
  }
  return 'dark';
}

function getInitialCustomShareOrigin(): string {
  try {
    const saved = window.localStorage.getItem('tripsplit_custom_share_origin');
    if (saved) {
      return normalizeBaseOrigin(saved) || '';
    }
  } catch {
    // Ignore storage read errors
  }
  return '';
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [route, setRoute] = useState<AppRoute>(() =>
    parseLocationPath(window.location.pathname, window.location.search)
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('route');
  const prefersReducedMotion = useReducedMotion();
  const prevTabIndexRef = useRef<number>(0);
  const [tabDirection, setTabDirection] = useState<1 | -1>(1);
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [loadingTrips, setLoadingTrips] = useState(true);

  const [tripData, setTripData] = useState<FullTripData | null>(null);
  const [joinPreview, setJoinPreview] = useState<FullTripData | null>(null);
  const [joinPreviewLoading, setJoinPreviewLoading] = useState(false);
  const [joinPreviewError, setJoinPreviewError] = useState<string | null>(null);
  const [loadingTrip, setLoadingTrip] = useState(false);

  const [inviteConfig, setInviteConfig] = useState<InviteConfigResponse | null>(null);
  const [customShareOrigin, setCustomShareOrigin] = useState<string>(getInitialCustomShareOrigin);

  // Per-trip Bearer tokens held strictly in React memory
  const [tokensByTripId, setTokensByTripId] = useState<
    Record<string, { memberId: string; token: string }>
  >({});
  const [sseStatus, setSseStatus] = useState<'idle' | 'connected' | 'reconnecting'>('idle');
  const [bannerNotice, setBannerNotice] = useState<{
    kind: 'error' | 'info';
    text: string;
  } | null>(null);
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const [expenseFormFocusTick, setExpenseFormFocusTick] = useState(0);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [focusedRecipientId, setFocusedRecipientId] = useState<string | null>(null);
  const [pendingExpenseIds, setPendingExpenseIds] = useState<string[]>([]);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [notifications, setNotifications] = useState<TripNotification[]>([]);
  const [loadingNotifications, setLoadingNotifications] = useState(false);
  const [notifPanelOpen, setNotifPanelOpen] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [markingNotifId, setMarkingNotifId] = useState<string | null>(null);
  const workspaceContentRef = useRef<HTMLDivElement | null>(null);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);
  const inFlightMutationsRef = useRef(0);
  const toastSeqRef = useRef(1);
  const tokensByTripIdRef = useRef(tokensByTripId);
  tokensByTripIdRef.current = tokensByTripId;

  const pushToast = useCallback((kind: ToastMessage['kind'], text: string) => {
    const id = toastSeqRef.current++;
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const updateCustomShareOrigin = useCallback((nextOrigin: string) => {
    const cleaned = nextOrigin.trim() ? normalizeBaseOrigin(nextOrigin) || '' : '';
    setCustomShareOrigin(cleaned);
    try {
      if (cleaned) {
        window.localStorage.setItem('tripsplit_custom_share_origin', cleaned);
      } else {
        window.localStorage.removeItem('tripsplit_custom_share_origin');
      }
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const resolvedShare = useMemo(
    () =>
      resolveEffectiveShareOrigin(
        inviteConfig,
        customShareOrigin,
        typeof window !== 'undefined' ? window.location.origin : ''
      ),
    [inviteConfig, customShareOrigin]
  );

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'light' ? 'dark' : 'light';
      try {
        window.localStorage.setItem('tripsplit_theme_explicit', next);
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  };

  const selectWorkspaceTab = useCallback(
    (nextTab: WorkspaceTab, options?: { openExpenseForm?: boolean }) => {
      const tabOrder: WorkspaceTab[] = ['route', 'expenses', 'members', 'settlement'];
      const nextIndex = tabOrder.indexOf(options?.openExpenseForm ? 'expenses' : nextTab);
      if (nextIndex !== -1 && nextIndex !== prevTabIndexRef.current) {
        setTabDirection(nextIndex > prevTabIndexRef.current ? 1 : -1);
        prevTabIndexRef.current = nextIndex;
      }

      if (options?.openExpenseForm) {
        setActiveTab('expenses');
        setShowExpenseForm(true);
        setExpenseFormFocusTick((n) => n + 1);
        return;
      }

      setShowExpenseForm(false);
      setActiveTab(nextTab);

      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (nextTab === 'route') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          } else {
            workspaceContentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
      });
    },
    []
  );

  const fetchNotificationsInbox = useCallback(async () => {
    const entries = Object.entries(tokensByTripIdRef.current);
    if (entries.length === 0) {
      setNotifications([]);
      return;
    }
    setLoadingNotifications(true);
    try {
      const res = await fetch('/api/notifications/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessions: entries.map(([tripId, session]) => ({
            tripId,
            token: session.token,
          })),
        }),
      });
      if (!res.ok) return;
      const json = (await res.json()) as { notifications?: TripNotification[] };
      if (Array.isArray(json.notifications)) {
        setNotifications(json.notifications);
      }
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingNotifications(false);
    }
  }, []);

  useEffect(() => {
    void fetchNotificationsInbox();
  }, [tokensByTripId, fetchNotificationsInbox]);

  useEffect(() => {
    if (!notifPanelOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target as Node)) {
        setNotifPanelOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNotifPanelOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [notifPanelOpen]);

  const ensureSessionForMember = useCallback(
    async (tripId: string, memberId: string) => {
      try {
        const res = await fetch(`/api/trips/${encodeURIComponent(tripId)}/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memberId }),
        });
        const json = await res.json();
        if (res.ok && json.token) {
          setTokensByTripId((prev) => ({
            ...prev,
            [tripId]: { memberId: json.memberId, token: json.token },
          }));
        }
      } catch {
        // Ignore transient session error
      }
    },
    []
  );

  const tripCacheRef = useRef<Map<string, FullTripData>>(new Map());
  const tripsRef = useRef<TripSummary[]>([]);

  const loadTripWorkspace = useCallback(
    async (code: string, options?: { preferredMemberId?: string }) => {
      const cleanCode = code.trim().toUpperCase();
      const cached = tripCacheRef.current.get(cleanCode);
      if (cached) {
        setTripData(cached);
        setLoadingTrip(false);
      } else {
        setLoadingTrip(true);
      }
      try {
        const res = await fetch(`/api/trips/${encodeURIComponent(cleanCode)}`);
        const json = await res.json();
        if (!res.ok || !json.data) {
          if (!cached) setTripData(null);
          setBannerNotice({
            kind: 'error',
            text: json.error || 'Could not load that trip workspace.',
          });
          return;
        }
        const loaded = json.data as FullTripData;
        tripCacheRef.current.set(cleanCode, loaded);
        setTripData(loaded);

        const preferred =
          options?.preferredMemberId &&
          loaded.members.find((m) => m.id === options.preferredMemberId);
        if (preferred) {
          void ensureSessionForMember(loaded.trip.id, preferred.id);
        } else {
          setTokensByTripId((prev) => {
            if (!prev[loaded.trip.id] && loaded.members.length > 0) {
              const defaultMember =
                loaded.members.find((m) => m.role === 'admin') || loaded.members[0];
              void ensureSessionForMember(loaded.trip.id, defaultMember.id);
            }
            return prev;
          });
        }
      } catch {
        if (!cached) {
          setBannerNotice({ kind: 'error', text: 'Network error while loading trip.' });
        }
      } finally {
        setLoadingTrip(false);
      }
    },
    [ensureSessionForMember]
  );

  const pendingOpenTabRef = useRef<WorkspaceTab | null>(null);

  const openTrip = useCallback(
    (
      code: string,
      options?: { tab?: WorkspaceTab; memberId?: string; preloadedData?: FullTripData }
    ) => {
      const cleanCode = code.trim().toUpperCase();
      const targetTab = options?.tab || 'route';
      if (options?.preloadedData) {
        tripCacheRef.current.set(cleanCode, options.preloadedData);
        setTripData(options.preloadedData);
        setLoadingTrip(false);
      } else {
        const cached = tripCacheRef.current.get(cleanCode);
        if (cached) {
          setTripData(cached);
          setLoadingTrip(false);
        } else {
          setLoadingTrip(true);
        }
      }
      pendingOpenTabRef.current = targetTab !== 'route' ? targetTab : null;
      setActiveTab(targetTab);
      setShowExpenseForm(false);
      setBannerNotice(null);
      window.history.pushState({}, '', `/trip/${encodeURIComponent(cleanCode)}`);
      setRoute({ page: 'trip', code: cleanCode });
      if (targetTab === 'route') {
        window.scrollTo({ top: 0 });
      } else {
        window.requestAnimationFrame(() => {
          workspaceContentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
      void loadTripWorkspace(cleanCode, { preferredMemberId: options?.memberId });
    },
    [loadTripWorkspace]
  );

  const navigate = useCallback(
    (nextPath: string, nextRoute?: AppRoute) => {
      const [pathPart, searchPart = ''] = nextPath.split('?');
      const resolved = nextRoute || parseLocationPath(pathPart, searchPart ? `?${searchPart}` : '');
      if (resolved.page === 'trip') {
        openTrip(resolved.code);
        return;
      }
      window.history.pushState({}, '', nextPath);
      setRoute(resolved);
      if (resolved.page === 'hub' || resolved.page === 'join') {
        window.scrollTo({ top: 0 });
      }
      setActiveTab('route');
      setShowExpenseForm(false);
      setBannerNotice(null);
    },
    [openTrip]
  );

  useEffect(() => {
    const onPop = () => {
      setRoute(parseLocationPath(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const fetchTripsList = useCallback(async (isInitial = false) => {
    if (isInitial && tripsRef.current.length === 0) {
      setLoadingTrips(true);
    }
    try {
      const res = await fetch('/api/trips');
      const json = await res.json();
      if (res.ok && Array.isArray(json.trips)) {
        setTrips(json.trips);
        tripsRef.current = json.trips;
        for (const t of json.trips) {
          const upper = t.joinCode.toUpperCase();
          if (!tripCacheRef.current.has(upper)) {
            void fetch(`/api/trips/${encodeURIComponent(upper)}`)
              .then((r) => r.json())
              .then((j) => {
                if (j.data) {
                  tripCacheRef.current.set(upper, j.data as FullTripData);
                }
              })
              .catch(() => {});
          }
        }
      }
    } catch {
      if (isInitial && tripsRef.current.length === 0) {
        setBannerNotice({ kind: 'error', text: 'Unable to reach server to load trips.' });
      }
    } finally {
      setLoadingTrips(false);
    }
  }, []);

  useEffect(() => {
    void fetchTripsList(true);
    void fetch(`/api/trips/RAJ-2026`)
      .then((r) => r.json())
      .then((j) => {
        if (j.data) {
          tripCacheRef.current.set('RAJ-2026', j.data as FullTripData);
        }
      })
      .catch(() => {});
    void fetch('/api/invite-config')
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg: InviteConfigResponse | null) => {
        if (cfg && typeof cfg.mode === 'string') {
          setInviteConfig(cfg);
        }
      })
      .catch(() => {});
  }, [fetchTripsList]);


  const tripVersionRef = useRef<number>(0);
  useEffect(() => {
    tripVersionRef.current = tripData?.trip.version ?? 0;
  }, [tripData?.trip.version]);

  const syncTripSilently = useCallback(async (code: string) => {
    try {
      const res = await fetch(`/api/trips/${encodeURIComponent(code)}`);
      if (!res.ok) return;
      const json = await res.json();
      if (json.data) {
        const fresh = json.data as FullTripData;
        tripCacheRef.current.set(fresh.trip.joinCode.toUpperCase(), fresh);
        setTripData(fresh);
      }
    } catch {
      // Ignore silent sync error; next tick or SSE will retry
    }
  }, []);

  const notifySyncChannel = useCallback((tripId: string, joinCode: string, version: number) => {
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel('tripsplit_sync');
        ch.postMessage({ tripId, joinCode, version });
        ch.close();
      }
    } catch {
      // Ignore BroadcastChannel unavailability
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (route.page === 'trip') {
      setJoinPreview(null);
      setJoinPreviewError(null);
      setJoinPreviewLoading(false);
      void loadTripWorkspace(route.code);
    } else if (route.page === 'join') {
      const cleanCode = route.code.trim().toUpperCase();
      if (!cleanCode) {
        setJoinPreview(null);
        setJoinPreviewError(null);
        setJoinPreviewLoading(false);
        return () => {
          cancelled = true;
        };
      }
      setJoinPreview(null);
      setJoinPreviewError(null);
      setJoinPreviewLoading(true);
      fetch(`/api/trips/${encodeURIComponent(cleanCode)}`)
        .then(async (r) => {
          const j = await r.json().catch(() => ({}));
          if (cancelled) return;
          if (!r.ok || !j.data) {
            setJoinPreview(null);
            setJoinPreviewError(
              j.error || `No trip matched code "${cleanCode}". Check the invite link or enter another code above.`
            );
            return;
          }
          const loaded = j.data as FullTripData;
          tripCacheRef.current.set(loaded.trip.joinCode.toUpperCase(), loaded);
          setJoinPreview(loaded);
          setJoinPreviewError(null);
        })
        .catch(() => {
          if (!cancelled) {
            setJoinPreview(null);
            setJoinPreviewError('Unable to reach the server to verify this invite link. Check your connection and try again.');
          }
        })
        .finally(() => {
          if (!cancelled) {
            setJoinPreviewLoading(false);
          }
        });
    } else {
      setJoinPreview(null);
      setJoinPreviewError(null);
      setJoinPreviewLoading(false);
      setSseStatus('idle');
    }
    return () => {
      cancelled = true;
    };
  }, [route, loadTripWorkspace]);

  // Real-time SSE stream for Saved Trips directory on Hub / Join views
  useEffect(() => {
    if (route.page !== 'hub' && route.page !== 'join') return;
    void fetchTripsList(false);
    const es = new EventSource('/api/trips/stream');

    es.addEventListener('trips_update', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as { trips?: TripSummary[] };
        if (Array.isArray(payload.trips)) {
          setTrips(payload.trips);
          tripsRef.current = payload.trips;
        }
      } catch {
        // Ignore malformed SSE payload
      }
    });

    es.addEventListener('notification_ping', () => {
      void fetchNotificationsInbox();
    });

    const onFocus = () => {
      void fetchTripsList(false);
      void fetchNotificationsInbox();
    };
    window.addEventListener('focus', onFocus);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('tripsplit_sync');
        bc.onmessage = () => {
          void fetchTripsList(false);
          void fetchNotificationsInbox();
        };
      }
    } catch {
      bc = null;
    }

    const pollHubId = window.setInterval(() => {
      if (!document.hidden) {
        void fetchTripsList(false);
        void fetchNotificationsInbox();
      }
    }, 10000);

    return () => {
      es.close();
      window.removeEventListener('focus', onFocus);
      window.clearInterval(pollHubId);
      bc?.close();
    };
  }, [route.page, fetchTripsList, fetchNotificationsInbox]);

  // Real-time SSE + BroadcastChannel + version-check fallback when inside a trip workspace
  useEffect(() => {
    if (route.page !== 'trip' || !tripData?.trip.id) return;
    const tripCode = tripData.trip.joinCode;
    const tripId = tripData.trip.id;
    const es = new EventSource(`/api/trips/${encodeURIComponent(tripCode)}/stream`);

    es.addEventListener('connected', (ev) => {
      setSseStatus('connected');
      try {
        const info = JSON.parse((ev as MessageEvent).data) as { version?: number };
        if (typeof info.version === 'number' && info.version !== tripVersionRef.current) {
          void syncTripSilently(tripCode);
        }
      } catch {
        // Ignore
      }
    });

    es.addEventListener('trip_update', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as {
          type: string;
          actorName: string;
          data: FullTripData;
        };
        if (
          payload.data &&
          inFlightMutationsRef.current === 0 &&
          payload.data.trip.version > tripVersionRef.current
        ) {
          tripCacheRef.current.set(payload.data.trip.joinCode.toUpperCase(), payload.data);
          setTripData(payload.data);
          if (payload.type === 'member_joined' && payload.actorName) {
            pushToast('info', `${payload.actorName} joined the trip`);
          }
        }
      } catch {
        // Ignore malformed SSE payload
      }
    });

    es.addEventListener('notification_ping', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as {
          tripId?: string;
          recipientMemberId?: string;
        };
        const currentSession = payload.tripId ? tokensByTripIdRef.current[payload.tripId] : undefined;
        if (!payload.recipientMemberId || currentSession?.memberId === payload.recipientMemberId) {
          void fetchNotificationsInbox();
        }
      } catch {
        void fetchNotificationsInbox();
      }
    });

    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        // Serverless deployments return 204 No Content and rely on version polling
        setSseStatus('idle');
      } else {
        setSseStatus('reconnecting');
      }
    };

    // Instant cross-tab sync within the same browser
    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('tripsplit_sync');
        bc.onmessage = (ev) => {
          const msg = ev.data as { tripId?: string; version?: number } | null;
          if (
            inFlightMutationsRef.current === 0 &&
            msg?.tripId === tripId &&
            msg.version !== tripVersionRef.current
          ) {
            void syncTripSilently(tripCode);
            void fetchNotificationsInbox();
          }
        };
      }
    } catch {
      bc = null;
    }

    // Immediate sync on tab focus / visibility return + lightweight version polling fallback
    const checkVersionAndSync = async () => {
      if (inFlightMutationsRef.current > 0) return;
      try {
        const res = await fetch(`/api/trips/${encodeURIComponent(tripCode)}/version`);
        if (!res.ok) return;
        const json = (await res.json()) as { version?: number };
        if (
          inFlightMutationsRef.current === 0 &&
          typeof json.version === 'number' &&
          json.version !== tripVersionRef.current
        ) {
          await syncTripSilently(tripCode);
          await fetchNotificationsInbox();
        }
      } catch {
        // Ignore transient network hiccup
      }
    };

    const onVisibility = () => {
      if (!document.hidden) {
        void checkVersionAndSync();
      }
    };
    const onFocus = () => {
      void checkVersionAndSync();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    const pollId = window.setInterval(() => {
      void checkVersionAndSync();
    }, 4500);

    return () => {
      es.close();
      bc?.close();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.clearInterval(pollId);
      setSseStatus('idle');
    };
  }, [route.page, tripData?.trip.id, tripData?.trip.joinCode, syncTripSilently, fetchNotificationsInbox]);

  const activeSession = tripData ? tokensByTripId[tripData.trip.id] : undefined;
  const actingMember = useMemo(() => {
    if (!tripData) return null;
    if (activeSession) {
      const found = tripData.members.find((m) => m.id === activeSession.memberId);
      if (found) return found;
    }
    return tripData.members[0] || null;
  }, [tripData, activeSession]);

  const authHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (activeSession?.token) {
      headers.Authorization = `Bearer ${activeSession.token}`;
    }
    return headers;
  }, [activeSession]);

  const handleApiMutation = useCallback(
    async (
      url: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body?: Record<string, unknown>
    ): Promise<boolean> => {
      setBannerNotice(null);
      inFlightMutationsRef.current += 1;
      try {
        const res = await fetch(url, {
          method,
          headers: authHeaders(),
          body: body ? JSON.stringify(body) : undefined,
        });
        const json = await res.json();
        if (res.status === 409 && json.data) {
          setTripData(json.data as FullTripData);
          setBannerNotice({
            kind: 'info',
            text: json.error || 'Concurrent edit detected. Synced with latest trip state.',
          });
          return false;
        }
        if (!res.ok) {
          if (json.data) {
            setTripData(json.data as FullTripData);
          }
          setBannerNotice({
            kind: 'error',
            text: json.error || 'Action could not be completed.',
          });
          return false;
        }
        if (json.data) {
          const updated = json.data as FullTripData;
          tripCacheRef.current.set(updated.trip.joinCode.toUpperCase(), updated);
          setTripData(updated);
          notifySyncChannel(updated.trip.id, updated.trip.joinCode, updated.trip.version);
        }
        if (typeof json.notice === 'string' && json.notice) {
          setBannerNotice({ kind: 'info', text: json.notice });
        }
        return true;
      } catch {
        setBannerNotice({ kind: 'error', text: 'Network error while saving changes.' });
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
      }
    },
    [authHeaders, notifySyncChannel]
  );

  const handleCreateExpense = useCallback(
    async (payload: {
      title: string;
      description?: string;
      amountMinor: number;
      category: ExpenseCategory;
      expenseDate: string;
      isFixedAdvance: boolean;
      paidByMemberId: string;
      splitType: SplitType;
      participantIds: string[];
      exactSplits: Array<{ memberId: string; amountMinor: number }>;
      overrideMemberIds: string[];
    }): Promise<boolean> => {
      if (!tripData) return false;
      setBannerNotice(null);
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nowIso = new Date().toISOString();
      const optimisticSplits =
        payload.splitType === 'equal'
          ? computeEqualSplits(payload.amountMinor, payload.participantIds)
          : payload.exactSplits;

      const optimisticExpense: TripExpense = {
        id: tempId,
        tripId: tripData.trip.id,
        title: payload.title,
        description: payload.description || '',
        amountMinor: payload.amountMinor,
        category: payload.category,
        expenseDate: payload.expenseDate,
        isFixedAdvance: payload.isFixedAdvance,
        paidByMemberId: payload.paidByMemberId,
        splitType: payload.splitType,
        includedOverrideIds: payload.overrideMemberIds,
        splits: optimisticSplits,
        createdByMemberId: actingMember?.id || payload.paidByMemberId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      setPendingExpenseIds((prev) => [...prev, tempId]);
      setTripData((curr) =>
        curr ? { ...curr, expenses: [...curr.expenses, optimisticExpense] } : curr
      );
      inFlightMutationsRef.current += 1;

      const clientRequestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      try {
        const res = await fetch(
          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/expenses`,
          {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ ...payload, clientRequestId }),
          }
        );
        const json = await res.json();
        if (!res.ok) {
          if (json.data) {
            setTripData(json.data as FullTripData);
          } else {
            setTripData((curr) =>
              curr
                ? { ...curr, expenses: curr.expenses.filter((item) => item.id !== tempId) }
                : curr
            );
          }
          setBannerNotice({
            kind: 'error',
            text: json.error || 'Could not add expense.',
          });
          return false;
        }
        if (json.data) {
          const updated = json.data as FullTripData;
          if (inFlightMutationsRef.current <= 1) {
            setTripData(updated);
          } else {
            const serverCreated = updated.expenses[updated.expenses.length - 1];
            if (serverCreated) {
              setTripData((curr) =>
                curr
                  ? {
                      ...curr,
                      expenses: curr.expenses.map((item) =>
                        item.id === tempId ? serverCreated : item
                      ),
                    }
                  : curr
              );
            }
          }
          notifySyncChannel(updated.trip.id, updated.trip.joinCode, updated.trip.version);
        }
        pushToast('success', `Added "${payload.title}"`);
        return true;
      } catch {
        setTripData((curr) =>
          curr
            ? { ...curr, expenses: curr.expenses.filter((item) => item.id !== tempId) }
            : curr
        );
        setBannerNotice({ kind: 'error', text: 'Network error while saving expense.' });
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        setPendingExpenseIds((prev) => prev.filter((id) => id !== tempId));
      }
    },
    [tripData, actingMember?.id, authHeaders, notifySyncChannel, pushToast]
  );

  const handleUpdateExpense = useCallback(
    async (
      expenseId: string,
      expectedUpdatedAt: string,
      payload: {
        title: string;
        description?: string;
        amountMinor: number;
        category: ExpenseCategory;
        expenseDate: string;
        isFixedAdvance: boolean;
        paidByMemberId: string;
        splitType: SplitType;
        participantIds: string[];
        exactSplits: Array<{ memberId: string; amountMinor: number }>;
        overrideMemberIds: string[];
      }
    ): Promise<boolean> => {
      if (!tripData) return false;
      setBannerNotice(null);
      const previousExpense = tripData.expenses.find((item) => item.id === expenseId) || null;
      const optimisticSplits =
        payload.splitType === 'equal'
          ? computeEqualSplits(payload.amountMinor, payload.participantIds)
          : payload.exactSplits;

      setPendingExpenseIds((prev) => (prev.includes(expenseId) ? prev : [...prev, expenseId]));
      setTripData((curr) => {
        if (!curr) return curr;
        return {
          ...curr,
          expenses: curr.expenses.map((item) =>
            item.id === expenseId
              ? {
                  ...item,
                  title: payload.title,
                  description: payload.description ?? item.description ?? '',
                  amountMinor: payload.amountMinor,
                  category: payload.category,
                  expenseDate: payload.expenseDate,
                  isFixedAdvance: payload.isFixedAdvance,
                  paidByMemberId: payload.paidByMemberId,
                  splitType: payload.splitType,
                  includedOverrideIds: payload.overrideMemberIds,
                  splits: optimisticSplits,
                }
              : item
          ),
        };
      });
      inFlightMutationsRef.current += 1;

      try {
        const res = await fetch(
          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/expenses/${encodeURIComponent(expenseId)}`,
          {
            method: 'PATCH',
            headers: authHeaders(),
            body: JSON.stringify({ ...payload, expectedUpdatedAt }),
          }
        );
        const json = await res.json();
        if (res.status === 409 && json.data) {
          setTripData(json.data as FullTripData);
          setBannerNotice({
            kind: 'info',
            text: json.error || 'Concurrent edit detected. Synced with latest expense.',
          });
          return false;
        }
        if (!res.ok) {
          if (json.data) {
            setTripData(json.data as FullTripData);
          } else if (previousExpense) {
            setTripData((curr) =>
              curr
                ? {
                    ...curr,
                    expenses: curr.expenses.map((item) =>
                      item.id === expenseId ? previousExpense : item
                    ),
                  }
                : curr
            );
          }
          setBannerNotice({
            kind: 'error',
            text: json.error || 'Could not update expense.',
          });
          return false;
        }
        if (json.data) {
          const updated = json.data as FullTripData;
          if (inFlightMutationsRef.current <= 1) {
            setTripData(updated);
          } else {
            const serverUpdated = updated.expenses.find((item) => item.id === expenseId);
            if (serverUpdated) {
              setTripData((curr) =>
                curr
                  ? {
                      ...curr,
                      expenses: curr.expenses.map((item) =>
                        item.id === expenseId ? serverUpdated : item
                      ),
                    }
                  : curr
              );
            }
          }
          notifySyncChannel(updated.trip.id, updated.trip.joinCode, updated.trip.version);
        }
        pushToast('success', `Updated "${payload.title}"`);
        return true;
      } catch {
        if (previousExpense) {
          setTripData((curr) =>
            curr
              ? {
                  ...curr,
                  expenses: curr.expenses.map((item) =>
                    item.id === expenseId ? previousExpense : item
                  ),
                }
              : curr
          );
        }
        setBannerNotice({ kind: 'error', text: 'Network error while saving expense changes.' });
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
        setPendingExpenseIds((prev) => prev.filter((id) => id !== expenseId));
      }
    },
    [tripData, authHeaders, notifySyncChannel, pushToast]
  );

  const handleDeleteExpense = useCallback(
    async (expenseId: string, expectedUpdatedAt?: string): Promise<boolean> => {
      if (!tripData) return false;
      setBannerNotice(null);
      const deletedIdx = tripData.expenses.findIndex((item) => item.id === expenseId);
      const deletedSnapshot = deletedIdx >= 0 ? tripData.expenses[deletedIdx] : null;
      const versionTimestamp = expectedUpdatedAt || deletedSnapshot?.updatedAt;

      setTripData((curr) =>
        curr
          ? { ...curr, expenses: curr.expenses.filter((item) => item.id !== expenseId) }
          : curr
      );
      inFlightMutationsRef.current += 1;

      try {
        const res = await fetch(
          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/expenses/${encodeURIComponent(expenseId)}`,
          {
            method: 'DELETE',
            headers: authHeaders(),
            body: versionTimestamp ? JSON.stringify({ expectedUpdatedAt: versionTimestamp }) : undefined,
          }
        );
        const json = await res.json();
        if (!res.ok) {
          if (json.data) {
            setTripData(json.data as FullTripData);
          } else if (deletedSnapshot) {
            setTripData((curr) => {
              if (!curr || curr.expenses.some((item) => item.id === expenseId)) return curr;
              const next = curr.expenses.slice();
              next.splice(Math.min(deletedIdx, next.length), 0, deletedSnapshot);
              return { ...curr, expenses: next };
            });
          }
          setBannerNotice({
            kind: 'error',
            text: json.error || 'Could not delete expense.',
          });
          return false;
        }
        if (json.data) {
          const updated = json.data as FullTripData;
          if (inFlightMutationsRef.current <= 1) {
            setTripData(updated);
          }
          notifySyncChannel(updated.trip.id, updated.trip.joinCode, updated.trip.version);
        }
        if (deletedSnapshot) {
          pushToast('info', `Removed "${deletedSnapshot.title}"`);
        }
        return true;
      } catch {
        if (deletedSnapshot) {
          setTripData((curr) => {
            if (!curr || curr.expenses.some((item) => item.id === expenseId)) return curr;
            const next = curr.expenses.slice();
            next.splice(Math.min(deletedIdx, next.length), 0, deletedSnapshot);
            return { ...curr, expenses: next };
          });
        }
        setBannerNotice({ kind: 'error', text: 'Network error while deleting expense.' });
        return false;
      } finally {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1);
      }
    },
    [tripData, authHeaders, notifySyncChannel, pushToast]
  );

  const handleCreateTrip = async (payload: {
    name: string;
    origin: string;
    destination: string;
    startDate: string;
    endDate: string;
    currency: string;
    creatorName: string;
    creatorEmail: string;
    creatorPhone: string;
    initialTravelMode: TravelMode;
  }) => {
    setBannerNotice(null);
    try {
      const res = await fetch('/api/trips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.data) {
        setBannerNotice({ kind: 'error', text: json.error || 'Failed to create trip.' });
        return;
      }
      const created = json.data as FullTripData;
      tripCacheRef.current.set(created.trip.joinCode.toUpperCase(), created);
      setTokensByTripId((prev) => ({
        ...prev,
        [created.trip.id]: { memberId: json.memberId, token: json.token },
      }));
      setTripData(created);
      await fetchTripsList();
      openTrip(created.trip.joinCode, {
        tab: 'route',
        memberId: json.memberId,
        preloadedData: created,
      });
      pushToast('success', `Created trip ${created.trip.joinCode}`);
    } catch {
      setBannerNotice({ kind: 'error', text: 'Network error creating trip.' });
    }
  };

  const handleJoinTrip = async (payload: {
    joinCode: string;
    name: string;
    joinedAt: string;
    email: string;
    phone: string;
  }): Promise<JoinTripResult> => {
    setBannerNotice(null);
    try {
      const res = await fetch(`/api/trips/${encodeURIComponent(payload.joinCode)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: payload.name,
          joinedAt: payload.joinedAt,
          email: payload.email,
          phone: payload.phone,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.data) {
        const msg = json.error || 'Could not join trip.';
        return {
          ok: false,
          error: msg,
          duplicateMember: json.duplicate ? json.existingMember : undefined,
        };
      }
      const joinedData = json.data as FullTripData;
      tripCacheRef.current.set(joinedData.trip.joinCode.toUpperCase(), joinedData);
      setTokensByTripId((prev) => ({
        ...prev,
        [joinedData.trip.id]: { memberId: json.memberId, token: json.token },
      }));
      setTripData(joinedData);
      await fetchTripsList();
      openTrip(joinedData.trip.joinCode, {
        tab: 'route',
        memberId: json.memberId,
        preloadedData: joinedData,
      });
      pushToast('success', `Joined ${joinedData.trip.name}`);
      return { ok: true };
    } catch {
      const msg = 'Network error joining trip.';
      return { ok: false, error: msg };
    }
  };

  const analytics = useMemo(() => {
    if (!tripData) return null;
    return computeTripAnalytics(
      tripData.members,
      tripData.expenses,
      tripData.trip.startDate,
      tripData.trip.endDate
    );
  }, [tripData]);

  const actingSummary = useMemo(() => {
    if (!analytics || !actingMember) return null;
    return analytics.memberSummaries.find((s) => s.memberId === actingMember.id) || null;
  }, [analytics, actingMember]);

  const copyShareUrl = async () => {
    if (!tripData) return;
    if (!resolvedShare.origin) {
      setShowInviteModal(true);
      pushToast('info', 'Publish app or enter your public HTTPS domain in Invite QR first');
      return;
    }
    const shareUrl = buildTripInviteUrl(resolvedShare.origin, tripData.trip.joinCode);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedInvite(true);
      pushToast(
        resolvedShare.isExternalReady ? 'success' : 'info',
        resolvedShare.isExternalReady
          ? `Copied external invite link for ${tripData.trip.joinCode}`
          : `Copied local network link (${tripData.trip.joinCode}) — same Wi-Fi only`
      );
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setBannerNotice({
        kind: 'error',
        text: `Clipboard permission denied. Share code ${tripData.trip.joinCode} or use Invite QR.`,
      });
    }
  };

  const isInsideTrip = route.page === 'trip' && tripData !== null;

  const visibleNotifications = useMemo(() => {
    if (isInsideTrip && tripData && actingMember) {
      // Show notifications belonging to the currently active trip member first, plus any from other sessions
      const sameTrip = notifications.filter(
        (n) => n.tripId === tripData.trip.id && n.recipientMemberId === actingMember.id
      );
      const otherTrips = notifications.filter((n) => n.tripId !== tripData.trip.id);
      return [...sameTrip, ...otherTrips].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    return notifications;
  }, [isInsideTrip, tripData, actingMember, notifications]);

  const unreadNotifCount = useMemo(
    () => visibleNotifications.filter((n) => !n.isRead).length,
    [visibleNotifications]
  );

  const handleMarkNotificationRead = async (notif: TripNotification) => {
    const session = tokensByTripIdRef.current[notif.tripId];
    if (!session?.token || notif.isRead) return;
    setMarkingNotifId(notif.id);
    try {
      const res = await fetch(
        `/api/trips/${encodeURIComponent(notif.tripId)}/notifications/${encodeURIComponent(notif.id)}/read`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.token}`,
          },
        }
      );
      if (res.ok) {
        setNotifications((prev) =>
          prev.map((item) => (item.id === notif.id ? { ...item, isRead: true } : item))
        );
        void fetchNotificationsInbox();
      }
    } catch {
      // Ignore transient error
    } finally {
      setMarkingNotifId(null);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    const unreadTripIds = Array.from(
      new Set(visibleNotifications.filter((n) => !n.isRead).map((n) => n.tripId))
    );
    if (unreadTripIds.length === 0) return;
    setMarkingAllRead(true);
    try {
      await Promise.all(
        unreadTripIds.map(async (tid) => {
          const session = tokensByTripIdRef.current[tid];
          if (!session?.token) return;
          await fetch(`/api/trips/${encodeURIComponent(tid)}/notifications/read-all`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.token}`,
            },
          });
        })
      );
      setNotifications((prev) => prev.map((item) => ({ ...item, isRead: true })));
      await fetchNotificationsInbox();
      pushToast('info', 'All payment reminders marked as read');
    } catch {
      // Ignore transient error
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleViewSettlementFromNotif = (notif: TripNotification) => {
    setNotifPanelOpen(false);
    const targetCode = notif.tripJoinCode || notif.tripId;
    if (isInsideTrip && tripData && tripData.trip.id === notif.tripId) {
      selectWorkspaceTab('settlement');
    } else {
      openTrip(targetCode, { tab: 'settlement' });
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-canvas)] ambient-app-bg text-[var(--ink-primary)]">
      {/* Clean 3-Zone Glassmorphic Top Navigation Bar */}
      <header className="surface-glass-nav no-print sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-6">
          {/* Zone 1: Clean Brand Wordmark & Direct Home Navigation Option */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/', { page: 'hub' })}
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
                onClick={() => navigate('/', { page: 'hub' })}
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
          {isInsideTrip ? (
            <nav aria-label="Workspace breadcrumb" className="hidden md:flex items-center gap-3 text-xs sm:text-sm text-[var(--ink-secondary)] min-w-0">
              <button
                type="button"
                onClick={() => navigate('/', { page: 'hub' })}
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
                onClick={() => navigate('/', { page: 'hub' })}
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
                onClick={() => navigate('/join', { page: 'join', code: '' })}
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
                onClick={() => navigate('/terms', { page: 'terms' })}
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
                onClick={() => navigate('/privacy', { page: 'privacy' })}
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
                onClick={() => {
                  setNotifPanelOpen((open) => !open);
                  void fetchNotificationsInbox();
                }}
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
                        onClick={() => void handleMarkAllNotificationsRead()}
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
                                  onClick={() => void handleMarkNotificationRead(notif)}
                                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {markingNotifId === notif.id ? 'Saving...' : 'Mark as read'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleViewSettlementFromNotif(notif)}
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
              onClick={toggleTheme}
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

            {isInsideTrip && (
              <button
                type="button"
                onClick={() => selectWorkspaceTab('expenses', { openExpenseForm: true })}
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
              onClick={() => navigate('/', { page: 'hub' })}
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
              onClick={() => navigate('/join', { page: 'join', code: '' })}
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
              onClick={() => navigate('/terms', { page: 'terms' })}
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
              onClick={() => navigate('/privacy', { page: 'privacy' })}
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

      {/* Main Content */}
      <div className="flex-1">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={route.page === 'trip' ? `trip-${route.code}` : route.page}
            initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{ duration: prefersReducedMotion ? 0.01 : 0.24, ease: [0.22, 1, 0.36, 1] }}
          >
            <Suspense fallback={null}>
              {route.page === 'terms' && (
                <TermsOfServiceView onBack={() => navigate('/', { page: 'hub' })} />
              )}

              {route.page === 'privacy' && (
                <PrivacyPolicyView onBack={() => navigate('/', { page: 'hub' })} />
              )}

              {route.page === 'hub' && (
                <TripHubView
                  trips={trips}
                  loadingTrips={loadingTrips}
                  initialPanel="create"
                  onOpenTrip={openTrip}
                  onCreateTrip={handleCreateTrip}
                  onJoinTrip={handleJoinTrip}
                  authError={bannerNotice?.kind === 'error' ? bannerNotice.text : null}
                />
              )}

              {route.page === 'join' && (
                <JoinTripView
                  routeCode={route.code}
                  previewTrip={joinPreview}
                  loadingPreview={joinPreviewLoading}
                  previewError={joinPreviewError}
                  onLookupCode={(nextCode) =>
                    navigate(`/join/${encodeURIComponent(nextCode.trim().toUpperCase())}`, {
                      page: 'join',
                      code: nextCode.trim().toUpperCase(),
                    })
                  }
                  onJoinTrip={handleJoinTrip}
                  onOpenTripAsMember={(code, memberId) => openTrip(code, { memberId })}
                  onBackToHub={() => navigate('/', { page: 'hub' })}
                />
              )}
            </Suspense>

            {route.page === 'trip' && (
              <main className="max-w-7xl mx-auto px-3 sm:px-6 py-3.5 sm:py-6 pb-24 md:pb-8 space-y-4 sm:space-y-6">
            {loadingTrip && !tripData ? (
              <div className="space-y-5" aria-busy="true" aria-label={`Loading trip ${route.code}`}>
                <section className="surface-glass-card p-5 sm:p-6 space-y-5">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-2.5 flex-1">
                      <div className="skeleton-block h-3.5 w-64" />
                      <div className="skeleton-block h-8 w-80 max-w-full" />
                      <div className="skeleton-block h-3.5 w-52" />
                    </div>
                    <div className="flex gap-2">
                      <div className="skeleton-block h-10 w-36" />
                      <div className="skeleton-block h-10 w-28" />
                      <div className="skeleton-block h-10 w-24" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    {[1, 2, 3, 4].map((slot) => (
                      <div
                        key={slot}
                        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5 space-y-2"
                      >
                        <div className="skeleton-block h-3 w-24" />
                        <div className="skeleton-block h-6 w-28" />
                      </div>
                    ))}
                  </div>
                </section>
                <div className="surface-glass-card p-5 space-y-4">
                  <div className="skeleton-block h-5 w-48" />
                  <div className="skeleton-block h-28 w-full" />
                  <div className="skeleton-block h-28 w-full" />
                </div>
              </div>
            ) : !tripData || !analytics ? (
              <div className="surface-glass-card border-[var(--danger-ink)] p-6 sm:p-8 space-y-4">
                <h1 className="font-display text-2xl font-semibold text-[var(--ink-primary)]">
                  Trip Could Not Be Loaded
                </h1>
                <p className="text-sm text-[var(--ink-secondary)]">
                  {bannerNotice?.text ||
                    'Verify the join code or return to the trip directory.'}
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void loadTripWorkspace(route.code)}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 min-h-[40px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  >
                    Retry Loading
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/', { page: 'hub' })}
                    className="rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2 min-h-[40px] text-xs font-semibold hover:bg-[var(--accent-bg-hover)] transition-colors cursor-pointer"
                  >
                    Back to All Trips
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Elevated Glassmorphic Trip Command Header & Financial Summary Strip */}
                <section className="surface-glass-card p-3.5 sm:p-6 space-y-3.5 sm:space-y-5">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3.5 sm:gap-4">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] sm:text-xs font-mono-tabular text-[var(--ink-secondary)]">
                        <button
                          type="button"
                          onClick={() => navigate('/', { page: 'hub' })}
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
                          onChange={(e) => {
                            const nextId = e.target.value;
                            const chosen = tripData.members.find((m) => m.id === nextId);
                            void ensureSessionForMember(tripData.trip.id, nextId);
                            if (chosen) {
                              pushToast('info', `Viewing workspace as ${chosen.name}`);
                            }
                          }}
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
                        onClick={copyShareUrl}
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
                        onClick={() => setShowInviteModal(true)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl sm:rounded-md bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3.5 py-2 text-xs font-semibold hover:bg-[var(--accent-bg-hover)] transition-colors cursor-pointer whitespace-nowrap min-h-[44px] sm:min-h-[40px]"
                      >
                        <QrCodeIcon className="w-3.5 h-3.5" />
                        Invite QR
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setFocusedRecipientId(null);
                          selectWorkspaceTab('members');
                        }}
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
                      onClick={() => selectWorkspaceTab('expenses')}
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
                      onClick={() => selectWorkspaceTab('settlement')}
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
                      onClick={() => selectWorkspaceTab('route')}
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
                      onClick={() => selectWorkspaceTab('expenses')}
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
                      onClick={() => selectWorkspaceTab('settlement')}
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
                      onClick={() => {
                        setFocusedRecipientId(null);
                        selectWorkspaceTab('members');
                      }}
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
                      {(
                        [
                          {
                            id: 'route',
                            label: 'Route',
                            count: tripData.stops.length,
                            icon: <MapRouteIcon className="w-4 h-4" />,
                          },
                          {
                            id: 'expenses',
                            label: 'Costs',
                            count: tripData.expenses.length,
                            icon: <ReceiptIcon className="w-4 h-4" />,
                          },
                          {
                            id: 'members',
                            label: 'Group',
                            count: tripData.members.length,
                            icon: <UsersIcon className="w-4 h-4" />,
                          },
                          {
                            id: 'settlement',
                            label: 'Settle Up',
                            count: analytics.simplifiedSettlements.filter(
                              (t) =>
                                !tripData.settlementRecords.some(
                                  (sr) =>
                                    sr.fromMemberId === t.fromMemberId &&
                                    sr.toMemberId === t.toMemberId &&
                                    sr.amountMinor === t.amountMinor
                                )
                            ).length,
                            icon: <ScaleArrowsIcon className="w-4 h-4" />,
                          },
                        ] as const
                      ).map((tab) => {
                        const isActive = activeTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => selectWorkspaceTab(tab.id)}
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

                {/* Error / Concurrent Conflict Banner */}
                {bannerNotice && (
                  <div
                    role="alert"
                    className={`rounded-lg border px-4 py-3 text-xs font-medium flex items-center justify-between gap-4 bg-[var(--bg-surface)] animate-panel-enter ${
                      bannerNotice.kind === 'error'
                        ? 'border-[var(--danger-ink)] text-[var(--danger-ink)]'
                        : 'border-[var(--warning-ink)] text-[var(--warning-ink)]'
                    }`}
                  >
                    <span>{bannerNotice.text}</span>
                    <button
                      type="button"
                      onClick={() => setBannerNotice(null)}
                      className="underline text-xs cursor-pointer shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Active Workspace Tab Content */}
                <div
                  id="workspace-tab-content"
                  ref={workspaceContentRef}
                  className="scroll-mt-20"
                >
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={activeTab}
                      initial={
                        prefersReducedMotion ? false : { opacity: 0, x: tabDirection * 14 }
                      }
                      animate={{ opacity: 1, x: 0 }}
                      exit={
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, x: tabDirection * -10 }
                      }
                      transition={{
                        duration: prefersReducedMotion ? 0.01 : 0.22,
                        ease: [0.22, 1, 0.36, 1],
                      }}
                    >
                  <Suspense fallback={null}>
                  {activeTab === 'route' && (
                    <RoutePlannerTab
                      trip={tripData.trip}
                      stops={tripData.stops}
                      isReadOnly={tripData.trip.status === 'closed'}
                      onAddStop={async (payload) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/stops`,
                          'POST',
                          { ...payload, expectedVersion: tripData.trip.version }
                        );
                        if (ok) pushToast('success', `Added stop "${payload.name}"`);
                        return ok;
                      }}
                      onUpdateStop={async (stopId, payload) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/stops/${encodeURIComponent(stopId)}`,
                          'PATCH',
                          { ...payload, expectedVersion: tripData.trip.version }
                        );
                        if (ok) pushToast('success', 'Route stop updated');
                        return ok;
                      }}
                      onReorderStops={async (orderedStopIds) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/stops/reorder`,
                          'POST',
                          { orderedStopIds, expectedVersion: tripData.trip.version }
                        );
                        if (ok) pushToast('info', 'Route order updated');
                        return ok;
                      }}
                      onDeleteStop={async (stopId) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/stops/${encodeURIComponent(stopId)}`,
                          'DELETE',
                          { expectedVersion: tripData.trip.version }
                        );
                        if (ok) pushToast('info', 'Stop removed from route');
                        return ok;
                      }}
                      onFetchStopGuide={async (stopId, options) => {
                        try {
                          const res = await fetch(
                            `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/stops/${encodeURIComponent(stopId)}/suggestions`,
                            {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                forceRefresh: Boolean(options?.forceRefresh),
                              }),
                            }
                          );
                          const json = await res.json();
                          if (!res.ok) {
                            return {
                              suggestion: null,
                              error:
                                json?.error ||
                                'Could not fetch Places & Food Tips right now. Please try again.',
                            };
                          }
                          return {
                            suggestion: (json.suggestion as StopSuggestionResult) || null,
                          };
                        } catch {
                          return {
                            suggestion: null,
                            error: 'Network error while fetching Places & Food Tips. Check your connection.',
                          };
                        }
                      }}
                    />
                  )}

                  {activeTab === 'expenses' && (
                    <ExpensesTab
                      trip={tripData.trip}
                      stops={tripData.stops}
                      members={tripData.members}
                      expenses={tripData.expenses}
                      memberSummaries={analytics.memberSummaries}
                      analytics={analytics}
                      settlementRecords={tripData.settlementRecords}
                      actingMember={actingMember}
                      showForm={showExpenseForm}
                      setShowForm={setShowExpenseForm}
                      formFocusTick={expenseFormFocusTick}
                      pendingExpenseIds={pendingExpenseIds}
                      onUpdateMember={async (memberId, payload) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/members/${encodeURIComponent(memberId)}`,
                          'PATCH',
                          payload as Record<string, unknown>
                        );
                        if (ok) pushToast('success', 'Member trip window updated');
                        return ok;
                      }}
                      onCreateExpense={handleCreateExpense}
                      onUpdateExpense={handleUpdateExpense}
                      onDeleteExpense={handleDeleteExpense}
                    />
                  )}

                  {activeTab === 'members' && (
                    <MembersTab
                      trip={tripData.trip}
                      stops={tripData.stops}
                      members={tripData.members}
                      expenses={tripData.expenses}
                      analytics={analytics}
                      messages={tripData.messages || []}
                      polls={tripData.polls || []}
                      auditLog={tripData.auditLog}
                      actingMember={actingMember}
                      focusedRecipientId={focusedRecipientId}
                      onClearFocusedRecipient={() => setFocusedRecipientId(null)}
                      onNotify={pushToast}
                      onAddMember={async (payload) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/join`,
                          'POST',
                          payload
                        );
                        if (ok) pushToast('success', `Added ${payload.name} to trip`);
                        return ok;
                      }}
                      onUpdateMember={async (memberId, payload) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/members/${encodeURIComponent(memberId)}`,
                          'PATCH',
                          payload as Record<string, unknown>
                        );
                        if (ok) pushToast('success', 'Member status updated');
                        return ok;
                      }}
                      onUpdateContact={async (memberId, payload) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/members/${encodeURIComponent(memberId)}/contact`,
                          'PATCH',
                          payload
                        );
                        if (ok) pushToast('success', 'Contact & UPI details saved');
                        return ok;
                      }}
                      onSendMessage={async (recipientMemberId, body) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/messages`,
                          'POST',
                          { recipientMemberId, body }
                        );
                        if (ok) pushToast('success', 'Message posted');
                        return ok;
                      }}
                      onCreatePoll={async (payload) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/polls`,
                          'POST',
                          payload
                        );
                        if (ok) pushToast('success', 'Activity poll published');
                        return ok;
                      }}
                      onVotePoll={async (pollId, optionId) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/polls/${encodeURIComponent(pollId)}/vote`,
                          'POST',
                          { optionId }
                        );
                        if (ok) pushToast('info', 'Vote updated');
                        return ok;
                      }}
                      onTogglePollStatus={async (pollId, status) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/polls/${encodeURIComponent(pollId)}`,
                          'PATCH',
                          { status }
                        );
                        if (ok) {
                          pushToast(
                            'info',
                            status === 'closed' ? 'Poll closed' : 'Poll reopened'
                          );
                        }
                        return ok;
                      }}
                      onDeletePoll={async (pollId) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/polls/${encodeURIComponent(pollId)}`,
                          'DELETE',
                          {}
                        );
                        if (ok) pushToast('info', 'Activity poll deleted');
                        return ok;
                      }}
                      onOpenInviteModal={() => setShowInviteModal(true)}
                      resolvedShare={resolvedShare}
                    />
                  )}

                  {activeTab === 'settlement' && (
                    <SettlementTab
                      trip={tripData.trip}
                      stops={tripData.stops}
                      members={tripData.members}
                      expenses={tripData.expenses}
                      analytics={analytics}
                      settlementRecords={tripData.settlementRecords}
                      actingMember={actingMember}
                      onNotify={pushToast}
                      onToggleTripStatus={async (nextStatus) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}`,
                          'PATCH',
                          { status: nextStatus, expectedVersion: tripData.trip.version }
                        );
                        if (ok) {
                          pushToast(
                            'success',
                            nextStatus === 'closed' ? 'Trip closed & locked' : 'Trip reopened'
                          );
                        }
                        return ok;
                      }}
                      onToggleSettlementPaid={async (
                        fromMemberId,
                        toMemberId,
                        amountMinor,
                        desiredPaid
                      ) => {
                        const ok = await handleApiMutation(
                          `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/settlements/toggle`,
                          'POST',
                          { fromMemberId, toMemberId, amountMinor, desiredPaid }
                        );
                        if (ok) {
                          pushToast(
                            desiredPaid ? 'success' : 'info',
                            desiredPaid ? 'Transfer marked as paid' : 'Transfer marked pending'
                          );
                        }
                        return ok;
                      }}
                      onSendReminder={async (recipientMemberId, amountMinor, body) => {
                        setBannerNotice(null);
                        try {
                          const res = await fetch(
                            `/api/trips/${encodeURIComponent(tripData.trip.joinCode)}/notifications`,
                            {
                              method: 'POST',
                              headers: authHeaders(),
                              body: JSON.stringify({
                                recipientMemberId,
                                amountMinor,
                                message: body,
                              }),
                            }
                          );
                          const json = await res.json();
                          if (!res.ok) {
                            if (res.status === 409) {
                              pushToast(
                                'info',
                                json.error || 'Unread payment reminder already pending.'
                              );
                              return { ok: false, duplicate: true, error: json.error };
                            }
                            setBannerNotice({
                              kind: 'error',
                              text: json.error || 'Could not send payment reminder.',
                            });
                            return { ok: false, error: json.error };
                          }
                          if (json.data) {
                            const updated = json.data as FullTripData;
                            setTripData(updated);
                            notifySyncChannel(
                              updated.trip.id,
                              updated.trip.joinCode,
                              updated.trip.version
                            );
                          }
                          pushToast('success', 'In-app payment reminder sent');
                          return { ok: true };
                        } catch {
                          setBannerNotice({
                            kind: 'error',
                            text: 'Network error while sending payment reminder.',
                          });
                          return {
                            ok: false,
                            error: 'Network error while sending payment reminder.',
                          };
                        }
                      }}
                    />
                  )}
                  </Suspense>
                    </motion.div>
                  </AnimatePresence>
                </div>
              </>
            )}
              </main>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Clean Footer */}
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
              onClick={toggleTheme}
              className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
            >
              {theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
            </button>
            <button
              type="button"
              onClick={() => navigate('/', { page: 'hub' })}
              className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
            >
              All Trips
            </button>
            <button
              type="button"
              onClick={() => navigate('/terms', { page: 'terms' })}
              className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
            >
              Terms of Service
            </button>
            <button
              type="button"
              onClick={() => navigate('/privacy', { page: 'privacy' })}
              className="hover:text-[var(--ink-primary)] transition-colors cursor-pointer py-1"
            >
              Privacy Policy
            </button>
          </div>
        </div>
      </footer>

      {/* Toast Notification Stack */}
      {toasts.length > 0 && (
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
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss notification"
                className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] p-0.5 cursor-pointer shrink-0"
              >
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Sticky Thumb-Friendly Mobile Bottom Navigation Bar */}
      {isInsideTrip && (
        <nav
          aria-label="Trip sections"
          className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[var(--border-hairline)] surface-glass-nav grid grid-cols-4 pb-[env(safe-area-inset-bottom)] no-print"
        >
          {(
            [
              {
                id: 'route',
                label: 'Route',
                count: tripData.stops.length,
                icon: <MapRouteIcon className="w-4 h-4" />,
              },
              {
                id: 'expenses',
                label: 'Costs',
                count: tripData.expenses.length,
                icon: <ReceiptIcon className="w-4 h-4" />,
              },
              {
                id: 'members',
                label: 'Group',
                count: tripData.members.length,
                icon: <UsersIcon className="w-4 h-4" />,
              },
              {
                id: 'settlement',
                label: 'Settle Up',
                count: (analytics?.simplifiedSettlements ?? []).filter(
                  (t) =>
                    !tripData.settlementRecords.some(
                      (sr) =>
                        sr.fromMemberId === t.fromMemberId &&
                        sr.toMemberId === t.toMemberId &&
                        sr.amountMinor === t.amountMinor
                    )
                ).length,
                icon: <ScaleArrowsIcon className="w-4 h-4" />,
              },
            ] as const
          ).map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => selectWorkspaceTab(tab.id)}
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
      )}
      {/* Invite Modal (Join Code + Invite Link + Scannable QR Code) */}
      {isInsideTrip && showInviteModal && (
        <Suspense fallback={null}>
          <InviteModal
            trip={tripData.trip}
            resolvedShare={resolvedShare}
            inviteConfig={inviteConfig}
            customShareOrigin={customShareOrigin}
            onChangeCustomShareOrigin={updateCustomShareOrigin}
            onNotify={pushToast}
            onClose={() => setShowInviteModal(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

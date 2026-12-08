import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  normalizeClientDestKey,
  pickTripCoverImage,
  TRAVEL_MEDIA,
  useDestinationImages,
} from '../assets/travelMedia.ts';
import {
  CURRENCY_META,
  formatMoney,
  getMemberAccent,
  getMemberInitials,
  TRAVEL_MODE_LABELS,
} from '../shared/finance.ts';
import type { FullTripData, TravelMode, Trip, TripSummary } from '../shared/types.ts';
import {
  ArrowRightIcon,
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  MapRouteIcon,
  PinMarkerIcon,
  PlusIcon,
  QrCodeIcon,
  ReceiptIcon,
  RouteCompassIcon,
  ScaleArrowsIcon,
  ScaleIcon,
  UsersIcon,
  WalletIcon,
} from './Icons.tsx';
import type { JoinTripResult } from './JoinTripView.tsx';

const TRAVEL_MODES: TravelMode[] = [
  'train',
  'car_cab',
  'bus',
  'flight',
  'bike',
  'walking',
];

interface TripHubViewProps {
  trips: TripSummary[];
  loadingTrips: boolean;
  initialPanel?: 'create' | 'join';
  prefillJoinCode?: string;
  onOpenTrip: (joinCode: string, options?: { memberId?: string }) => void;
  onCreateTrip: (payload: {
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
  }) => Promise<void>;
  onJoinTrip: (payload: {
    joinCode: string;
    name: string;
    joinedAt: string;
    email: string;
    phone: string;
  }) => Promise<JoinTripResult>;
  authError: string | null;
}

function getDefaultJoinedAt(trip?: Trip | null): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const localNow = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  if (!trip) return localNow;
  const minVal = `${trip.startDate}T08:00`;
  const maxVal = `${trip.endDate}T21:00`;
  if (localNow < minVal) return minVal;
  if (localNow > maxVal) return `${trip.endDate}T12:00`;
  return localNow;
}

function MemberAvatarStack({ names, max = 4 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  const extra = Math.max(0, names.length - max);
  if (shown.length === 0) return null;

  return (
    <div className="flex items-center -space-x-2">
      {shown.map((memberName, idx) => {
        const accent = getMemberAccent(idx);
        return (
          <span
            key={`${memberName}-${idx}`}
            title={memberName}
            className="w-7 h-7 rounded-full inline-flex items-center justify-center text-[10px] font-bold border-2 border-[var(--bg-surface)] shadow-xs"
            style={{
              backgroundColor: accent.tint,
              color: accent.ink,
            }}
          >
            {getMemberInitials(memberName)}
          </span>
        );
      })}
      {extra > 0 && (
        <span className="w-7 h-7 rounded-full inline-flex items-center justify-center text-[10px] font-mono-tabular font-bold border-2 border-[var(--bg-surface)] bg-[var(--bg-elevated)] text-[var(--ink-secondary)]">
          +{extra}
        </span>
      )}
    </div>
  );
}

export function TripHubView({
  trips,
  loadingTrips,
  initialPanel = 'create',
  prefillJoinCode = '',
  onOpenTrip,
  onCreateTrip,
  onJoinTrip,
  authError,
}: TripHubViewProps) {
  const [activePanel, setActivePanel] = useState<'create' | 'join'>(initialPanel);
  const prefersReducedMotion = useReducedMotion();
  const [tripSearch, setTripSearch] = useState('');
  const [lifecycleFilter, setLifecycleFilter] = useState<'all' | 'active' | 'upcoming' | 'completed'>('all');
  const [showGuide, setShowGuide] = useState(false);
  const [failedCoverUrls, setFailedCoverUrls] = useState<Record<string, boolean>>({});
  const destinationImages = useDestinationImages(trips);

  // Create Trip Form state
  const [name, setName] = useState('');
  const [origin, setOrigin] = useState('');
  const [destination, setDestination] = useState('');
  const [startDate, setStartDate] = useState('2026-12-10');
  const [endDate, setEndDate] = useState('2026-12-15');
  const [currency, setCurrency] = useState('INR');
  const [initialTravelMode, setInitialTravelMode] = useState<TravelMode>('train');
  const [creatorName, setCreatorName] = useState('');
  const [creatorEmail, setCreatorEmail] = useState('');
  const [creatorPhone, setCreatorPhone] = useState('');
  const [creating, setCreating] = useState(false);

  // Join Trip Form state
  const [joinCode, setJoinCode] = useState(prefillJoinCode || 'RAJ-2026');
  const [joinName, setJoinName] = useState('');
  const [joinEmail, setJoinEmail] = useState('');
  const [joinPhone, setJoinPhone] = useState('');
  const [joinedAt, setJoinedAt] = useState(() => getDefaultJoinedAt(null));
  const [joining, setJoining] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [duplicateMember, setDuplicateMember] = useState<JoinTripResult['duplicateMember'] | null>(null);

  useEffect(() => {
    setActivePanel(initialPanel);
  }, [initialPanel]);

  useEffect(() => {
    if (prefillJoinCode) {
      setJoinCode(prefillJoinCode.toUpperCase());
    }
  }, [prefillJoinCode]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setDuplicateMember(null);
    if (!name.trim() || !origin.trim() || !destination.trim() || !creatorName.trim()) {
      setFormError('Fill in trip name, starting city, destination, and your name.');
      return;
    }
    if (endDate < startDate) {
      setFormError('End date cannot be earlier than start date.');
      return;
    }
    setCreating(true);
    await onCreateTrip({
      name: name.trim(),
      origin: origin.trim(),
      destination: destination.trim(),
      startDate,
      endDate,
      currency,
      creatorName: creatorName.trim(),
      creatorEmail: creatorEmail.trim(),
      creatorPhone: creatorPhone.trim(),
      initialTravelMode,
    });
    setCreating(false);
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (joining) return;
    setFormError(null);
    setDuplicateMember(null);
    if (!joinCode.trim() || !joinName.trim()) {
      setFormError('Enter both the trip invite code and your name.');
      return;
    }
    setJoining(true);
    const result = await onJoinTrip({
      joinCode: joinCode.trim().toUpperCase(),
      name: joinName.trim(),
      joinedAt,
      email: joinEmail.trim(),
      phone: joinPhone.trim(),
    });
    setJoining(false);
    if (!result.ok) {
      setFormError(result.error || 'Could not join trip.');
      if (result.duplicateMember) {
        setDuplicateMember(result.duplicateMember);
      }
    }
  };

  const scrollToConsole = (panel: 'create' | 'join') => {
    setActivePanel(panel);
    setFormError(null);
    const el = document.getElementById('trip-workspace-console');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const demoTrip = trips.find((t) => t.joinCode === 'RAJ-2026') || trips[0];
  const todayIso = new Date().toISOString().slice(0, 10);

  const getTripLifecycle = (t: TripSummary): 'active' | 'upcoming' | 'completed' => {
    if (t.status === 'closed') return 'completed';
    if (t.startDate > todayIso) return 'upcoming';
    return 'active';
  };

  const portfolioStats = useMemo(() => {
    let activeCount = 0;
    let upcomingCount = 0;
    let completedCount = 0;
    let totalPendingTransfers = 0;
    const spendByCurrency = new Map<string, number>();
    const pendingByCurrency = new Map<string, number>();

    for (const t of trips) {
      const lc = getTripLifecycle(t);
      if (lc === 'completed') completedCount += 1;
      else if (lc === 'upcoming') upcomingCount += 1;
      else activeCount += 1;

      if (t.totalMinor > 0) {
        spendByCurrency.set(t.currency, (spendByCurrency.get(t.currency) || 0) + t.totalMinor);
      }
      if (t.pendingTransferCount > 0) {
        totalPendingTransfers += t.pendingTransferCount;
        pendingByCurrency.set(
          t.currency,
          (pendingByCurrency.get(t.currency) || 0) + t.pendingTransferMinor
        );
      }
    }

    const spendDisplay =
      spendByCurrency.size === 0
        ? formatMoney(0, 'INR')
        : Array.from(spendByCurrency.entries())
            .map(([cur, amt]) => formatMoney(amt, cur))
            .join(' + ');

    const pendingDisplay =
      pendingByCurrency.size === 0
        ? 'All settled'
        : Array.from(pendingByCurrency.entries())
            .map(([cur, amt]) => formatMoney(amt, cur))
            .join(' + ');

    return {
      activeCount,
      upcomingCount,
      completedCount,
      totalPendingTransfers,
      spendDisplay,
      pendingDisplay,
    };
  }, [trips, todayIso]);

  const filteredTrips = useMemo(() => {
    const q = tripSearch.trim().toLowerCase();
    return trips.filter((t) => {
      if (lifecycleFilter !== 'all' && getTripLifecycle(t) !== lifecycleFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.joinCode.toLowerCase().includes(q) ||
        t.origin.toLowerCase().includes(q) ||
        t.destination.toLowerCase().includes(q)
      );
    });
  }, [trips, tripSearch, lifecycleFilter, todayIso]);

  const inputClass =
    'w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 backdrop-blur-sm px-3.5 py-2.5 min-h-[44px] text-base sm:text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)] focus:ring-2 focus:ring-[var(--accent-tint)] transition-all';

  const workflowCards = [
    {
      step: '01',
      title: 'Plan multi-stop routes',
      desc: 'Add intermediate stops, reorder legs in real time, and set separate transport modes per leg from train to cab or flight.',
      badge: 'Route Planner',
      image: TRAVEL_MEDIA.spitiMountains,
      icon: <MapRouteIcon className="w-4 h-4 text-[var(--hero-accent)]" />,
      preview: 'Delhi → Jaipur → Ajmer → Udaipur',
    },
    {
      step: '02',
      title: 'Sync group & polls',
      desc: 'Invite friends via QR or 8-char code. Share contact & UPI details, vote on Activity Polls, and keep live travel notes.',
      badge: 'Group & Polls',
      image: TRAVEL_MEDIA.goaCoast,
      icon: <UsersIcon className="w-4 h-4 text-[#d4b483]" />,
      preview: 'Shared directory + instant polls',
    },
    {
      step: '03',
      title: 'Track shared expenses',
      desc: 'Log pre-booked stays or meals on the road. Late-joiner & early-leaver date windows protect balances down to whole paise.',
      badge: 'Fair Splits',
      image: TRAVEL_MEDIA.skylineTwilight,
      icon: <ReceiptIcon className="w-4 h-4 text-[#93b4d8]" />,
      preview: 'Stay · Food · Transport · Activities',
    },
    {
      step: '04',
      title: 'Settle & remind fairly',
      desc: 'Graph debt simplification cancels circular IOUs into minimum payments with 1-tap UPI QR and persistent in-app reminders.',
      badge: 'Zero Debts',
      image: TRAVEL_MEDIA.coastalRoadtrip,
      icon: <ScaleArrowsIcon className="w-4 h-4 text-[#85bfa3]" />,
      preview: 'Minimal UPI transfers + reminders',
    },
  ];

  const featuredMembers =
    demoTrip?.memberNames && demoTrip.memberNames.length > 0
      ? demoTrip.memberNames
      : ['Aman', 'Riya', 'Karan', 'Neha'];

  const demoTotalTransfers = demoTrip?.totalTransferCount || 3;
  const demoSettledTransfers = Math.max(0, demoTotalTransfers - (demoTrip?.pendingTransferCount || 0));
  const demoProgressPct =
    demoTotalTransfers === 0
      ? demoTrip && demoTrip.totalMinor > 0
        ? 100
        : 0
      : Math.round((demoSettledTransfers / demoTotalTransfers) * 100);

  return (
    <div className="space-y-10 sm:space-y-20 pb-14 sm:pb-20">
      {/* 1. IMMERSIVE FULL-WIDTH PHOTOGRAPHIC HERO */}
      <section className="relative overflow-hidden border-b border-[var(--border-hairline)]">
        {/* Background Travel Photograph */}
        <div className="absolute inset-0 bg-[#0b0c0e]" aria-hidden="true">
          <img
            src={TRAVEL_MEDIA.heroExpedition.src}
            alt={TRAVEL_MEDIA.heroExpedition.alt}
            className="w-full h-full object-cover object-center scale-[1.02]"
            referrerPolicy="no-referrer"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(108deg, rgba(11, 12, 14, 0.92) 0%, rgba(14, 15, 19, 0.78) 54%, rgba(11, 12, 14, 0.46) 100%)',
            }}
          />
          <div
            className="absolute inset-x-0 bottom-0 h-32"
            style={{
              background:
                'linear-gradient(to top, rgba(11, 12, 14, 0.92), transparent)',
            }}
          />
        </div>

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 py-10 sm:py-16 lg:py-24">
          <div className="max-w-3xl space-y-5 sm:space-y-6 text-white">
            <div className="inline-flex items-center gap-2 text-xs font-mono-tabular font-semibold text-[var(--hero-accent)] tracking-wide uppercase">
              <RouteCompassIcon className="w-4 h-4 text-[var(--hero-accent)] shrink-0" />
              <span>Collaborative Route &amp; Settlement Studio</span>
            </div>

            <h1 className="font-display text-3xl sm:text-5xl lg:text-[56px] font-extrabold tracking-tight text-white leading-[1.08] [text-wrap:balance]">
              Every journey is better when shared.
            </h1>

            <p className="text-sm sm:text-lg text-zinc-200/95 leading-relaxed max-w-xl">
              Plan multi-stop expeditions, track shared stays and meals with late-joiner fairness,
              and settle debts cleanly with instant UPI QR and in-app reminders.
            </p>

            {/* Primary Hero CTAs */}
            <div className="pt-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <button
                type="button"
                onClick={() => scrollToConsole('create')}
                className="btn-glow-accent inline-flex items-center justify-center gap-2.5 rounded-xl bg-[var(--hero-cta-bg)] text-[var(--hero-cta-ink)] px-6 py-3.5 min-h-[48px] text-sm font-extrabold hover:bg-[var(--hero-cta-hover)] cursor-pointer whitespace-nowrap"
              >
                <PlusIcon className="w-4 h-4" />
                <span>Start a Trip</span>
              </button>

              <button
                type="button"
                onClick={() => onOpenTrip('RAJ-2026')}
                className="surface-glass-dark inline-flex items-center justify-center gap-2.5 rounded-xl text-white px-6 py-3.5 min-h-[48px] text-sm font-bold hover:bg-white/15 transition-all cursor-pointer whitespace-nowrap"
              >
                <span>Explore Live Demo</span>
                <ArrowRightIcon className="w-4 h-4 text-[var(--hero-accent)]" />
              </button>
            </div>

            {/* Trust Highlights */}
            <div className="pt-1 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-medium text-zinc-300">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircleIcon className="w-4 h-4 text-[#85bfa3] shrink-0" />
                <span>Deterministic paise math</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ClockIcon className="w-4 h-4 text-[#d4b483] shrink-0" />
                <span>Late-joiner date windows</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <QrCodeIcon className="w-4 h-4 text-[var(--hero-accent)] shrink-0" />
                <span>1-Tap UPI QR &amp; reminders</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 2. ASYMMETRICAL FEATURED LIVE DEMO JOURNEY */}
      {demoTrip && (
        <section className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="surface-glass-card overflow-hidden shadow-xl">
            <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
              {/* Photographic Stage */}
              <div className="lg:col-span-7 relative h-52 sm:h-auto sm:min-h-[380px] overflow-hidden bg-[#0b0b0f] group">
                <img
                  src={TRAVEL_MEDIA.rajasthanFort.src}
                  alt={TRAVEL_MEDIA.rajasthanFort.alt}
                  className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                  referrerPolicy="no-referrer"
                  loading="lazy"
                />
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{
                    background:
                      'linear-gradient(to top, rgba(5, 5, 7, 0.88) 0%, rgba(5, 5, 7, 0.25) 52%, transparent 100%)',
                  }}
                />

                {/* Top Featured Label */}
                <div className="absolute top-3.5 left-3.5 sm:top-4 sm:left-4 inline-flex items-center gap-2 px-3 py-1.5 rounded-full surface-glass-dark text-white text-[11px] sm:text-xs font-semibold">
                  <span className="w-2 h-2 rounded-full bg-[#d4ad64]" aria-hidden="true" />
                  <span>Featured Live Journey</span>
                </div>

                {/* Mobile Single-line Photo Caption */}
                <div className="sm:hidden absolute inset-x-3.5 bottom-3 text-white flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[var(--hero-accent-soft)] truncate">
                    <PinMarkerIcon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{demoTrip.origin} → {demoTrip.destination}</span>
                  </span>
                  <span className="font-mono-tabular text-[11px] text-zinc-200 shrink-0">
                    {demoTrip.memberCount} travelers
                  </span>
                </div>

                {/* Secondary Twilight Destination Inset Card (Desktop & Tablet) */}
                <div className="hidden sm:block absolute top-4 right-4 w-44 rounded-xl overflow-hidden border border-white/20 shadow-2xl">
                  <img
                    src={TRAVEL_MEDIA.udaipurPalace.src}
                    alt={TRAVEL_MEDIA.udaipurPalace.alt}
                    className="w-full h-24 object-cover"
                    referrerPolicy="no-referrer"
                    loading="lazy"
                  />
                  <div className="bg-[#050507]/88 backdrop-blur-md px-2.5 py-1.5 text-[10px] text-zinc-200 flex items-center justify-between">
                    <span className="font-semibold">Lake Pichola</span>
                    <span className="font-mono-tabular text-[var(--hero-accent)]">Final Stop</span>
                  </div>
                </div>

                {/* Bottom Glass Overlay on Photo (Desktop & Tablet) */}
                <div className="hidden sm:flex absolute inset-x-4 bottom-4 surface-glass-dark rounded-2xl p-4 text-white flex-row items-center justify-between gap-3">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-mono-tabular text-[var(--hero-accent)]">
                      <PinMarkerIcon className="w-3.5 h-3.5" />
                      <span>
                        {demoTrip.origin} → Jaipur → Ajmer → Pushkar → {demoTrip.destination}
                      </span>
                    </div>
                    <div className="text-xs text-zinc-300 mt-1">
                      Includes Day 4 late joiner window &amp; active group polls
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <MemberAvatarStack names={featuredMembers} max={4} />
                    <span className="text-xs font-mono-tabular text-zinc-300">
                      {demoTrip.memberCount} members
                    </span>
                  </div>
                </div>
              </div>

              {/* Glassmorphic Fintech Summary Panel */}
              <div className="lg:col-span-5 p-4 sm:p-8 flex flex-col justify-between space-y-5">
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-mono-tabular">
                    <span className="inline-flex items-center gap-1.5 font-extrabold text-[var(--accent-ink)] tracking-wider">
                      <QrCodeIcon className="w-3.5 h-3.5" />
                      CODE: {demoTrip.joinCode}
                    </span>
                    <span className="text-[var(--ink-muted)] truncate">
                      {demoTrip.startDate} to {demoTrip.endDate}
                    </span>
                  </div>

                  <div>
                    <h2 className="font-display text-xl sm:text-3xl font-extrabold text-[var(--ink-primary)]">
                      {demoTrip.name}
                    </h2>
                    <p className="text-xs sm:text-sm text-[var(--ink-secondary)] mt-1.5 leading-relaxed">
                      Explore a complete multi-stop trip ledger with real expenses, travel legs,
                      member contacts, and debt-simplified UPI settlements.
                    </p>
                  </div>

                  {/* Mobile Route & Member Strip */}
                  <div className="sm:hidden flex items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-mono-tabular text-[var(--ink-secondary)] truncate">
                      {demoTrip.origin} → Jaipur → {demoTrip.destination}
                    </span>
                    <MemberAvatarStack names={featuredMembers} max={4} />
                  </div>

                  {/* Highlight Bento */}
                  <div className="grid grid-cols-2 gap-2.5 sm:gap-3 pt-1">
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 p-3 sm:p-3.5">
                      <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                        <WalletIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                        <span>Total Tracked</span>
                      </div>
                      <div className="font-mono-tabular font-extrabold text-base sm:text-lg text-[var(--ink-primary)] mt-1">
                        {formatMoney(demoTrip.totalMinor, demoTrip.currency)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 p-3 sm:p-3.5">
                      <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                        <MapRouteIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)]" />
                        <span>Stops &amp; Legs</span>
                      </div>
                      <div className="font-mono-tabular font-extrabold text-base sm:text-lg text-[var(--accent-ink)] mt-1">
                        {demoTrip.stopCount} stops
                      </div>
                    </div>

                    <div className="col-span-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 p-3 sm:p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-secondary)]">
                          <ScaleIcon className="w-3.5 h-3.5 text-[var(--coral-ink)]" />
                          <span>Settlement Progress</span>
                        </span>
                        <span
                          className="font-mono-tabular font-bold text-right"
                          style={{
                            color:
                              demoTrip.pendingTransferCount > 0
                                ? 'var(--coral-ink)'
                                : 'var(--sage-ink)',
                          }}
                        >
                          {demoTrip.pendingTransferCount > 0
                            ? `${demoTrip.pendingTransferCount} pending (${formatMoney(demoTrip.pendingTransferMinor, demoTrip.currency)})`
                            : 'All settled'}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${Math.max(12, demoProgressPct)}%`,
                            background:
                              demoTrip.pendingTransferCount > 0
                                ? 'linear-gradient(90deg, var(--accent-ink), var(--coral-bg))'
                                : 'var(--sage-ink)',
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="pt-1 space-y-2">
                  <button
                    type="button"
                    onClick={() => onOpenTrip(demoTrip.joinCode)}
                    className="btn-glow-accent w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-3.5 min-h-[48px] text-sm font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
                  >
                    <span>Explore Trip</span>
                    <ArrowRightIcon className="w-4 h-4" />
                  </button>
                  <p className="text-[11px] text-center text-[var(--ink-muted)]">
                    Switch between Aman, Riya, Karan, and Neha inside the workspace to test reminders
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 3. DESTINATION SHOWCASE & 4-STEP WORKFLOW */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 sm:gap-4 mb-6 sm:mb-10">
          <div className="space-y-1.5 sm:space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-bold tracking-wider uppercase text-[var(--accent-ink)]">
              <RouteCompassIcon className="w-4 h-4" />
              <span>Built For Real Road Trips &amp; Holidays</span>
            </div>
            <h2 className="font-display text-2xl sm:text-4xl font-extrabold text-[var(--ink-primary)] tracking-tight">
              From alpine passes to coastal settlements.
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-[var(--ink-secondary)] max-w-md">
            Designed around how groups actually travel: changing stops mid-way, joining late, and
            settling cleanly without spreadsheet chaos.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-5">
          {workflowCards.map((item) => (
            <article
              key={item.step}
              className="surface-glass-card surface-glass-interactive overflow-hidden flex flex-row md:flex-col justify-between group"
            >
              <div className="flex flex-row md:flex-col flex-1 min-w-0">
                <div className="relative w-28 sm:w-32 md:w-full shrink-0 md:h-44 overflow-hidden bg-[#0b0b0f]">
                  <img
                    src={item.image.src}
                    alt={item.image.alt}
                    className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                    referrerPolicy="no-referrer"
                    loading="lazy"
                  />
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'linear-gradient(to top, rgba(5, 5, 7, 0.88) 0%, rgba(5, 5, 7, 0.25) 55%, transparent 100%)',
                    }}
                  />
                  <div className="hidden md:inline-flex absolute top-3 left-3 surface-glass-dark rounded-lg px-2.5 py-1 items-center gap-1.5 text-[11px] font-semibold text-white">
                    {item.icon}
                    <span>{item.badge}</span>
                  </div>
                  <div className="absolute bottom-2 left-2 right-2 md:bottom-3 md:left-3 md:right-3 flex items-center justify-between text-white">
                    <span className="font-mono-tabular text-[11px] md:text-xs font-bold text-[var(--hero-accent)]">
                      STEP {item.step}
                    </span>
                    <span className="hidden md:inline text-[11px] text-zinc-200 truncate max-w-[160px]">
                      {item.image.region}
                    </span>
                  </div>
                </div>

                <div className="p-3.5 md:p-5 space-y-1.5 min-w-0 flex-1">
                  <div className="md:hidden inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--accent-ink)]">
                    <span>{item.badge}</span>
                  </div>
                  <h3 className="font-display text-base md:text-lg font-bold text-[var(--ink-primary)] leading-snug">
                    {item.title}
                  </h3>
                  <p className="text-xs text-[var(--ink-secondary)] leading-relaxed line-clamp-3 md:line-clamp-none">
                    {item.desc}
                  </p>
                </div>
              </div>

              <div className="hidden md:flex px-5 pb-4 pt-3 border-t border-[var(--border-hairline)]/70 text-[11px] font-mono-tabular text-[var(--ink-muted)] items-center gap-1.5">
                <PinMarkerIcon className="w-3.5 h-3.5 text-[var(--accent-ink)] shrink-0" />
                <span className="truncate">{item.preview}</span>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* 4. GLASSMORPHIC TRIP CREATION & JOIN CONSOLE */}
      <section id="trip-workspace-console" className="max-w-7xl mx-auto px-4 sm:px-6 scroll-mt-20">
        <div className="surface-glass-card p-4 sm:p-8 lg:p-10 relative overflow-hidden">
          <div className="max-w-xl mx-auto text-center mb-6 sm:mb-8 space-y-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-bold uppercase tracking-wider text-[var(--accent-ink)]">
              <PlusIcon className="w-3.5 h-3.5" />
              <span>Instant Shared Workspace</span>
            </div>
            <h2 className="font-display text-xl sm:text-3xl font-extrabold text-[var(--ink-primary)]">
              {activePanel === 'create' ? 'Start a New Group Expedition' : 'Join an Ongoing Trip'}
            </h2>
            <p className="text-xs sm:text-sm text-[var(--ink-secondary)]">
              Persistent SQLite storage with real-time Server-Sent Events across every traveler.
            </p>
          </div>

          {/* Segmented Mode Selector */}
          <div className="max-w-md mx-auto grid grid-cols-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/80 p-1 mb-6 sm:mb-8 shadow-inner">
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setActivePanel('create');
              }}
              className={`relative rounded-lg py-2.5 min-h-[44px] text-xs font-bold transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 ${
                activePanel === 'create'
                  ? 'text-[var(--accent-on-bg)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {activePanel === 'create' && (
                <motion.span
                  layoutId="hub-console-tab"
                  aria-hidden="true"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-lg bg-[var(--accent-bg)] shadow-xs"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                <PlusIcon className="w-3.5 h-3.5" />
                <span>Start a New Trip</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setActivePanel('join');
              }}
              className={`relative rounded-lg py-2.5 text-xs font-bold transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5 ${
                activePanel === 'join'
                  ? 'text-[var(--accent-on-bg)]'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {activePanel === 'join' && (
                <motion.span
                  layoutId="hub-console-tab"
                  aria-hidden="true"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  className="absolute inset-0 rounded-lg bg-[var(--accent-bg)] shadow-xs"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                <UsersIcon className="w-3.5 h-3.5" />
                <span>Join with Invite Code</span>
              </span>
            </button>
          </div>

          {(formError || authError) && (
            <div
              role="alert"
              className="max-w-2xl mx-auto mb-6 rounded-xl border border-[var(--danger-ink)] bg-[var(--danger-tint)] px-4 py-3 text-xs font-semibold text-[var(--danger-ink)] space-y-2.5"
            >
              <p>{formError || authError}</p>
              {duplicateMember && (
                <button
                  type="button"
                  onClick={() => onOpenTrip(joinCode.trim().toUpperCase(), { memberId: duplicateMember.id })}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3.5 py-2 text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
                >
                  <CheckCircleIcon className="w-3.5 h-3.5" />
                  <span>Continue as {duplicateMember.name} &amp; Open Dashboard</span>
                </button>
              )}
            </div>
          )}

          <AnimatePresence mode="wait" initial={false}>
            {activePanel === 'create' ? (
              <motion.form
                key="create-panel"
                initial={prefersReducedMotion ? false : { opacity: 0, x: -12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: 12 }}
                transition={{
                  duration: prefersReducedMotion ? 0.01 : 0.22,
                  ease: [0.22, 1, 0.36, 1],
                }}
                onSubmit={handleCreate}
                className="max-w-3xl mx-auto space-y-5"
              >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Trip Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Spiti Valley Expedition"
                    className={inputClass}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Starting City (Origin) *
                  </label>
                  <input
                    type="text"
                    required
                    value={origin}
                    onChange={(e) => setOrigin(e.target.value)}
                    placeholder="e.g. Chandigarh"
                    className={inputClass}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Final Destination *
                  </label>
                  <input
                    type="text"
                    required
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    placeholder="e.g. Kaza"
                    className={inputClass}
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Start Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className={`${inputClass} font-mono-tabular`}
                  />
                </div>

                <div className="min-w-0">
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    End Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className={`${inputClass} font-mono-tabular`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Base Currency *
                  </label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className={inputClass}
                  >
                    {Object.entries(CURRENCY_META).map(([code, meta]) => (
                      <option key={code} value={code}>
                        {meta.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Initial Travel Mode *
                  </label>
                  <select
                    value={initialTravelMode}
                    onChange={(e) => setInitialTravelMode(e.target.value as TravelMode)}
                    className={inputClass}
                  >
                    {TRAVEL_MODES.map((m) => (
                      <option key={m} value={m}>
                        {TRAVEL_MODE_LABELS[m]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2 pt-3 border-t border-[var(--border-hairline)]">
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Your Name (Trip Creator &amp; Admin) *
                  </label>
                  <input
                    type="text"
                    required
                    value={creatorName}
                    onChange={(e) => setCreatorName(e.target.value)}
                    placeholder="e.g. Aman Sharma"
                    className={inputClass}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Your Email (Optional)
                  </label>
                  <input
                    type="email"
                    value={creatorEmail}
                    onChange={(e) => setCreatorEmail(e.target.value)}
                    placeholder="aman@example.com"
                    className={inputClass}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Your Phone / UPI Number (Optional)
                  </label>
                  <input
                    type="text"
                    value={creatorPhone}
                    onChange={(e) => setCreatorPhone(e.target.value)}
                    placeholder="+91 98200 00101"
                    className={`${inputClass} font-mono-tabular`}
                  />
                </div>
              </div>

              <div className="pt-4">
                <button
                  type="submit"
                  disabled={creating}
                  className="btn-glow-accent w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-6 py-3.5 min-h-[48px] text-sm font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <PlusIcon className="w-4 h-4" />
                  <span>
                    {creating ? 'Creating Trip Workspace...' : 'Create Trip & Get Shareable Invite Code'}
                  </span>
                </button>
              </div>
              </motion.form>
            ) : (
              <motion.form
                key="join-panel"
                initial={prefersReducedMotion ? false : { opacity: 0, x: 12 }}
                animate={{ opacity: 1, x: 0 }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -12 }}
                transition={{
                  duration: prefersReducedMotion ? 0.01 : 0.22,
                  ease: [0.22, 1, 0.36, 1],
                }}
                onSubmit={handleJoin}
                className="max-w-xl mx-auto space-y-4"
              >
              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                  Trip Invite Code *
                </label>
                <input
                  type="text"
                  required
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="e.g. RAJ-2026"
                  className={`${inputClass} font-mono-tabular uppercase tracking-wider font-bold`}
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                  Your Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={joinName}
                  onChange={(e) => setJoinName(e.target.value)}
                  placeholder="e.g. Neha Verma"
                  className={inputClass}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Email (Optional)
                  </label>
                  <input
                    type="email"
                    value={joinEmail}
                    onChange={(e) => setJoinEmail(e.target.value)}
                    placeholder="neha@example.com"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                    Phone / UPI ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={joinPhone}
                    onChange={(e) => setJoinPhone(e.target.value)}
                    placeholder="+91 98200 00104"
                    className={`${inputClass} font-mono-tabular`}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                  Join Timestamp *
                </label>
                <input
                  type="datetime-local"
                  required
                  value={joinedAt}
                  onChange={(e) => setJoinedAt(e.target.value)}
                  className={`${inputClass} font-mono-tabular`}
                />
                <p className="text-[11px] text-[var(--ink-muted)] mt-1.5">
                  Automatic date-window rule: Earlier expenses incurred before this timestamp are
                  automatically excluded from your balance unless explicitly added by Admin.
                </p>
              </div>

              <div className="pt-3">
                <button
                  type="submit"
                  disabled={joining}
                  className="btn-glow-accent w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-6 py-3.5 min-h-[48px] text-sm font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <UsersIcon className="w-4 h-4" />
                  <span>{joining ? 'Joining Trip...' : 'Join Trip Workspace'}</span>
                </button>
              </div>
              </motion.form>
            )}
          </AnimatePresence>
        </div>
      </section>

      {/* 5. SAVED TRIPS DIRECTORY & PHOTOGRAPHIC TRIP CARDS */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-bold tracking-wider uppercase text-[var(--accent-ink)]">
              <WalletIcon className="w-3.5 h-3.5" />
              <span>Trip Directory &amp; Ledger</span>
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[var(--ink-primary)] tracking-tight mt-0.5">
              Saved Journeys
            </h2>
            <p className="text-xs sm:text-sm text-[var(--ink-secondary)] mt-1">
              {loadingTrips
                ? 'Loading trips...'
                : `${trips.length} trip${trips.length === 1 ? '' : 's'} · ${portfolioStats.activeCount} active, ${portfolioStats.upcomingCount} upcoming, ${portfolioStats.completedCount} completed`}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <input
              type="text"
              value={tripSearch}
              onChange={(e) => setTripSearch(e.target.value)}
              placeholder="Search by name, destination, code..."
              className="w-full sm:w-64 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 backdrop-blur-sm px-3.5 py-2 min-h-[44px] text-base sm:text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)] transition-colors"
            />
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="w-full sm:w-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 backdrop-blur-sm px-4 py-2 min-h-[44px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap"
            >
              {showGuide ? 'Hide Calculation Guide' : 'How Calculations Work'}
            </button>
          </div>
        </div>

        {/* Portfolio Spending & Settlement Overview Strip */}
        {!loadingTrips && trips.length > 0 && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
            <div className="surface-glass-card p-3 sm:p-4 min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-semibold text-[var(--ink-muted)] uppercase tracking-wider">
                <MapRouteIcon className="w-3.5 h-3.5 text-[var(--accent-ink)] shrink-0" />
                <span className="truncate">Active &amp; Upcoming</span>
              </div>
              <div className="font-mono-tabular text-sm sm:text-xl font-extrabold text-[var(--accent-ink)] mt-1.5">
                {portfolioStats.activeCount} active · {portfolioStats.upcomingCount} up
              </div>
            </div>

            <div className="surface-glass-card p-3 sm:p-4 min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-semibold text-[var(--ink-muted)] uppercase tracking-wider">
                <CheckCircleIcon className="w-3.5 h-3.5 text-[var(--sage-ink)] shrink-0" />
                <span className="truncate">Completed Trips</span>
              </div>
              <div className="font-mono-tabular text-base sm:text-xl font-extrabold text-[var(--ink-primary)] mt-1.5">
                {portfolioStats.completedCount}
              </div>
            </div>

            <div className="surface-glass-card p-3 sm:p-4 min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-semibold text-[var(--ink-muted)] uppercase tracking-wider">
                <WalletIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)] shrink-0" />
                <span className="truncate">Tracked Spend</span>
              </div>
              <div className="font-mono-tabular text-base sm:text-xl font-extrabold text-[var(--ink-primary)] mt-1.5 truncate">
                {portfolioStats.spendDisplay}
              </div>
            </div>

            <div className="surface-glass-card p-3 sm:p-4 min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-semibold text-[var(--ink-muted)] uppercase tracking-wider">
                <ScaleArrowsIcon className="w-3.5 h-3.5 text-[var(--coral-ink)] shrink-0" />
                <span className="truncate">Pending Settle</span>
              </div>
              <div
                className="font-mono-tabular text-sm sm:text-xl font-extrabold mt-1.5 truncate"
                style={{
                  color:
                    portfolioStats.totalPendingTransfers > 0
                      ? 'var(--coral-ink)'
                      : 'var(--sage-ink)',
                }}
              >
                {portfolioStats.totalPendingTransfers > 0
                  ? `${portfolioStats.totalPendingTransfers} (${portfolioStats.pendingDisplay})`
                  : 'All settled'}
              </div>
            </div>
          </div>
        )}

        {/* Lifecycle Filter Tabs */}
        {!loadingTrips && trips.length > 0 && (
          <div className="flex sm:inline-flex w-full sm:w-auto overflow-x-auto no-scrollbar rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/80 backdrop-blur-sm p-1 gap-1">
            {(
              [
                { id: 'all', label: `All (${trips.length})` },
                { id: 'active', label: `Active (${portfolioStats.activeCount})` },
                { id: 'upcoming', label: `Upcoming (${portfolioStats.upcomingCount})` },
                { id: 'completed', label: `Completed (${portfolioStats.completedCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setLifecycleFilter(tab.id)}
                className={`rounded-lg px-3.5 py-1.5 min-h-[38px] text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                  lifecycleFilter === tab.id
                    ? 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        <AnimatePresence initial={false}>
          {showGuide && (
            <motion.div
              key="fairness-guide"
              initial={prefersReducedMotion ? false : { opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="surface-glass-card p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-5 text-xs text-[var(--ink-secondary)]"
            >
              <div>
                <p className="font-bold text-[var(--ink-primary)] mb-1 text-sm inline-flex items-center gap-1.5">
                  <ClockIcon className="w-4 h-4 text-[var(--accent-ink)]" />
                  <span>Late Joiners &amp; Early Exits (Date Windows)</span>
                </p>
                <p className="leading-relaxed">
                  When a traveler joins on Day 3 at 14:00, all expenses recorded before that timestamp
                  exclude them from split calculations automatically. Similarly, marking someone as
                  left early excludes them from subsequent costs. Only a Trip Admin has permission to
                  explicitly override participation on a specific expense.
                </p>
              </div>
              <div>
                <p className="font-bold text-[var(--ink-primary)] mb-1 text-sm inline-flex items-center gap-1.5">
                  <ScaleIcon className="w-4 h-4 text-[var(--sage-ink)]" />
                  <span>Deterministic Financial Precision &amp; Debt Simplification</span>
                </p>
                <p className="leading-relaxed">
                  Financial calculations strictly use deterministic math (in whole cents or paise) so
                  uneven splits never lose a single penny. Circular debts (e.g., A owes B ₹100, B owes C
                  ₹100, C owes A ₹100) are resolved into zero transfers, minimizing payments.
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {loadingTrips ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6" aria-busy="true" aria-label="Loading trips">
            {[1, 2, 3].map((card) => (
              <div key={card} className="surface-glass-card overflow-hidden">
                <div className="skeleton-block h-44 w-full rounded-none" />
                <div className="p-5 space-y-3">
                  <div className="skeleton-block h-5 w-44" />
                  <div className="skeleton-block h-3.5 w-60" />
                  <div className="skeleton-block h-10 w-full" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredTrips.length === 0 ? (
          <div className="surface-glass-card p-10 text-center space-y-4">
            <p className="text-sm text-[var(--ink-secondary)]">
              {trips.length === 0
                ? 'No trips created yet. Start your first journey above or join with an invite code.'
                : 'No saved trips match that search or filter.'}
            </p>
            {trips.length > 0 && (tripSearch.trim() || lifecycleFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setTripSearch('');
                  setLifecycleFilter('all');
                }}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                Clear Search Filter
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
            {filteredTrips.map((t, index) => {
              const fallbackCover = pickTripCoverImage(t, index);
              const resolvedDest = destinationImages[normalizeClientDestKey(t.destination)];
              const remoteSrc =
                resolvedDest?.imageUrl && !failedCoverUrls[resolvedDest.imageUrl]
                  ? resolvedDest.imageUrl
                  : t.coverImageUrl && !failedCoverUrls[t.coverImageUrl]
                    ? t.coverImageUrl
                    : '';
              const coverSrc = remoteSrc || fallbackCover.src;
              const coverAlt = remoteSrc
                ? resolvedDest?.altText || t.coverImageAlt || `${t.destination} — ${t.name}`
                : `${t.name} — ${fallbackCover.alt}`;

              const lc = getTripLifecycle(t);
              const lcLabel =
                lc === 'completed' ? 'Completed' : lc === 'upcoming' ? 'Upcoming' : 'Active';
              const lcDot =
                lc === 'completed'
                  ? 'bg-[#8d94a3]'
                  : lc === 'upcoming'
                    ? 'bg-[#7fa7d4]'
                    : 'bg-[#6db594]';

              const memberList =
                t.memberNames && t.memberNames.length > 0
                  ? t.memberNames
                  : Array.from({ length: Math.max(1, Math.min(t.memberCount, 4)) }, (_, i) => `Member ${i + 1}`);

              const totalTransfers = t.totalTransferCount || 0;
              const settledCount = Math.max(0, totalTransfers - t.pendingTransferCount);
              const settledPct =
                totalTransfers === 0
                  ? t.totalMinor > 0
                    ? 100
                    : 0
                  : Math.round((settledCount / totalTransfers) * 100);

              return (
                <article
                  key={`${t.id}-${t.destination}`}
                  onClick={() => onOpenTrip(t.joinCode)}
                  className="surface-glass-card surface-glass-interactive overflow-hidden flex flex-col justify-between cursor-pointer group"
                >
                  {/* Dynamic Destination Photograph */}
                  <div>
                    <div className="relative h-44 sm:h-52 overflow-hidden bg-[#0b0b0f]">
                      <img
                        src={coverSrc}
                        alt={coverAlt}
                        className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        onError={() => {
                          if (remoteSrc) {
                            setFailedCoverUrls((prev) => ({ ...prev, [remoteSrc]: true }));
                          }
                        }}
                      />
                      <div
                        className="absolute inset-0 pointer-events-none"
                        style={{
                          background:
                            'linear-gradient(to top, rgba(5, 5, 7, 0.92) 0%, rgba(5, 5, 7, 0.42) 52%, rgba(5, 5, 7, 0.16) 100%)',
                        }}
                      />

                      {/* Top Glass Metadata Strip */}
                      <div className="absolute top-3 inset-x-3 flex items-center justify-between gap-2">
                        <span className="surface-glass-dark rounded-lg px-2.5 py-1 text-[11px] font-mono-tabular font-bold text-[var(--hero-accent)] tracking-wider">
                          {t.joinCode}
                        </span>
                        <span className="surface-glass-dark rounded-full px-2.5 py-1 inline-flex items-center gap-1.5 text-[11px] font-semibold text-white">
                          <span className={`w-1.5 h-1.5 rounded-full ${lcDot}`} aria-hidden="true" />
                          <span>{lcLabel}</span>
                        </span>
                      </div>

                      {/* Bottom Title & Route Overlay */}
                      <div className="absolute bottom-3 inset-x-3 text-white space-y-1">
                        <h3 className="font-display text-lg sm:text-xl font-extrabold leading-tight line-clamp-1">
                          {t.name}
                        </h3>
                        <div className="flex items-center justify-between gap-2 text-xs text-zinc-200">
                          <span className="inline-flex items-center gap-1.5 truncate">
                            <PinMarkerIcon className="w-3.5 h-3.5 text-[var(--hero-accent)] shrink-0" />
                            <span className="truncate">
                              {t.origin} → {t.destination}
                            </span>
                          </span>
                          <span className="font-mono-tabular text-[11px] text-[var(--hero-accent-soft)] shrink-0">
                            {t.stopCount} stops
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Glass Information Panel Below Photo */}
                    <div className="p-4 sm:p-5 space-y-3.5 sm:space-y-4">
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <div className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)] font-mono-tabular min-w-0 truncate">
                          <ClockIcon className="w-3.5 h-3.5 text-[var(--ink-muted)] shrink-0" />
                          <span className="truncate">
                            {t.startDate} to {t.endDate}
                          </span>
                        </div>
                        <MemberAvatarStack names={memberList} max={4} />
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 px-3 py-2.5">
                          <div className="text-[11px] text-[var(--ink-muted)] inline-flex items-center gap-1">
                            <WalletIcon className="w-3 h-3 text-[var(--accent-ink)]" />
                            <span>Total Tracked</span>
                          </div>
                          <div className="font-mono-tabular font-extrabold text-sm text-[var(--ink-primary)] mt-0.5">
                            {formatMoney(t.totalMinor, t.currency)}
                          </div>
                        </div>

                        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 px-3 py-2.5">
                          <div className="text-[11px] text-[var(--ink-muted)] inline-flex items-center gap-1">
                            <UsersIcon className="w-3 h-3 text-[var(--cobalt-ink)]" />
                            <span>Travelers</span>
                          </div>
                          <div className="font-mono-tabular font-bold text-sm text-[var(--ink-primary)] mt-0.5">
                            {t.memberCount} member{t.memberCount === 1 ? '' : 's'}
                          </div>
                        </div>
                      </div>

                      {/* Settlement Progress Bar */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="inline-flex items-center gap-1 text-[var(--ink-muted)] font-semibold">
                            {t.pendingTransferCount > 0 ? (
                              <ClockIcon className="w-3 h-3 text-[var(--coral-ink)]" />
                            ) : (
                              <CheckCircleIcon className="w-3 h-3 text-[var(--sage-ink)]" />
                            )}
                            <span>Settlement</span>
                          </span>
                          <span
                            className="font-mono-tabular font-bold"
                            style={{
                              color:
                                t.pendingTransferCount > 0
                                  ? 'var(--coral-ink)'
                                  : t.totalMinor > 0
                                    ? 'var(--sage-ink)'
                                    : 'var(--ink-muted)',
                            }}
                          >
                            {t.pendingTransferCount > 0
                              ? `${t.pendingTransferCount} pending (${formatMoney(t.pendingTransferMinor, t.currency)})`
                              : t.totalMinor > 0
                                ? 'All settled'
                                : 'No expenses yet'}
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{
                              width: `${t.totalMinor > 0 ? Math.max(12, settledPct) : 8}%`,
                              background:
                                t.pendingTransferCount > 0
                                  ? 'linear-gradient(90deg, var(--accent-ink), var(--coral-bg))'
                                  : t.totalMinor > 0
                                    ? 'var(--sage-ink)'
                                    : 'var(--border-strong)',
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Explore Trip Action Footer */}
                  <div className="px-4 sm:px-5 pb-4 sm:pb-5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenTrip(t.joinCode);
                      }}
                      className="btn-glow-accent w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2.5 min-h-[44px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
                    >
                      <span>Explore Trip</span>
                      <ArrowRightIcon className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

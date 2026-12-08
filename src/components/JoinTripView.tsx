import React, { useEffect, useState } from 'react';
import { pickTripCoverImage, useSingleDestinationImage } from '../assets/travelMedia.ts';
import { getMemberAccent, getMemberInitials } from '../shared/finance.ts';
import type { FullTripData, Trip } from '../shared/types.ts';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CalendarIcon,
  CheckCircleIcon,
  HomeIcon,
  PinMarkerIcon,
  QrCodeIcon,
  SearchIcon,
  ShieldCheckIcon,
  UsersIcon,
} from './Icons.tsx';

export interface JoinTripResult {
  ok: boolean;
  error?: string;
  duplicateMember?: {
    id: string;
    name: string;
    role: string;
    status: string;
  };
}

interface JoinTripViewProps {
  routeCode: string;
  previewTrip: FullTripData | null;
  loadingPreview: boolean;
  previewError: string | null;
  onLookupCode: (code: string) => void;
  onJoinTrip: (payload: {
    joinCode: string;
    name: string;
    joinedAt: string;
    email: string;
    phone: string;
  }) => Promise<JoinTripResult>;
  onOpenTripAsMember: (code: string, memberId?: string) => void;
  onBackToHub: () => void;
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

export function JoinTripView({
  routeCode,
  previewTrip,
  loadingPreview,
  previewError,
  onLookupCode,
  onJoinTrip,
  onOpenTripAsMember,
  onBackToHub,
}: JoinTripViewProps) {
  const [lookupInput, setLookupInput] = useState(routeCode.toUpperCase());
  const [showCodeSwitcher, setShowCodeSwitcher] = useState(!routeCode);

  const [joinName, setJoinName] = useState('');
  const [joinEmail, setJoinEmail] = useState('');
  const [joinPhone, setJoinPhone] = useState('');
  const [joinedAt, setJoinedAt] = useState(() => getDefaultJoinedAt(previewTrip?.trip));
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [duplicateMember, setDuplicateMember] = useState<JoinTripResult['duplicateMember'] | null>(null);
  const [selectedExistingMemberId, setSelectedExistingMemberId] = useState<string>('');

  useEffect(() => {
    setLookupInput(routeCode.toUpperCase());
    if (!routeCode) {
      setShowCodeSwitcher(true);
    }
    setFormError(null);
    setDuplicateMember(null);
  }, [routeCode]);

  useEffect(() => {
    if (previewTrip?.trip) {
      setJoinedAt(getDefaultJoinedAt(previewTrip.trip));
      setSelectedExistingMemberId((prev) => {
        if (prev && previewTrip.members.some((m) => m.id === prev)) return prev;
        const firstNonAdmin = previewTrip.members.find((m) => m.role !== 'admin');
        return firstNonAdmin?.id || previewTrip.members[0]?.id || '';
      });
    }
  }, [previewTrip]);

  const creator =
    previewTrip?.members.find((m) => m.role === 'admin') || previewTrip?.members[0] || null;
  const fallbackCoverMedia = previewTrip
    ? pickTripCoverImage(previewTrip.trip, 0)
    : null;
  const dynamicDestImage = useSingleDestinationImage(previewTrip?.trip.destination);
  const [failedHeaderUrl, setFailedHeaderUrl] = useState<string | null>(null);
  const resolvedHeaderSrc =
    dynamicDestImage?.imageUrl && dynamicDestImage.imageUrl !== failedHeaderUrl
      ? dynamicDestImage.imageUrl
      : fallbackCoverMedia?.src || '';
  const resolvedHeaderAlt =
    dynamicDestImage?.imageUrl && dynamicDestImage.imageUrl !== failedHeaderUrl
      ? dynamicDestImage.altText
      : fallbackCoverMedia?.alt || '';

  const handleLookupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = lookupInput.trim().toUpperCase();
    if (!cleaned) return;
    onLookupCode(cleaned);
    setShowCodeSwitcher(false);
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !previewTrip) return;
    setFormError(null);
    setDuplicateMember(null);

    if (!joinName.trim()) {
      setFormError('Enter your full name to join the trip.');
      return;
    }

    setSubmitting(true);
    const result = await onJoinTrip({
      joinCode: previewTrip.trip.joinCode,
      name: joinName.trim(),
      joinedAt,
      email: joinEmail.trim(),
      phone: joinPhone.trim(),
    });
    setSubmitting(false);

    if (!result.ok) {
      setFormError(result.error || 'Could not join this trip.');
      if (result.duplicateMember) {
        setDuplicateMember(result.duplicateMember);
      }
    }
  };

  const inputClass =
    'w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 px-3.5 py-2.5 min-h-[46px] text-base sm:text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)] focus:ring-2 focus:ring-[var(--accent-tint)] transition-all';

  return (
    <main className="max-w-4xl mx-auto px-3 sm:px-6 py-5 sm:py-10 pb-16 space-y-5">
      {/* Top Breadcrumb & Code Lookup Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <button
          type="button"
          onClick={onBackToHub}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          <HomeIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
          <span>All Trips</span>
        </button>

        <button
          type="button"
          onClick={() => setShowCodeSwitcher((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
        >
          <SearchIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
          <span>{showCodeSwitcher ? 'Hide Code Lookup' : 'Enter Different Trip Code'}</span>
        </button>
      </div>

      {/* Manual Trip Code Lookup Box */}
      {(showCodeSwitcher || !routeCode) && (
        <section className="surface-glass-card p-4 sm:p-5 space-y-3 animate-panel-enter">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-bold uppercase tracking-wider text-[var(--accent-ink)]">
              <QrCodeIcon className="w-3.5 h-3.5" />
              <span>Join by Trip Code</span>
            </div>
            <p className="text-xs text-[var(--ink-secondary)] mt-1">
              Enter the 8-character invite code shared by your trip organizer (for example{' '}
              <button
                type="button"
                onClick={() => {
                  setLookupInput('RAJ-2026');
                  onLookupCode('RAJ-2026');
                  setShowCodeSwitcher(false);
                }}
                className="font-mono-tabular font-bold text-[var(--accent-ink)] underline cursor-pointer"
              >
                RAJ-2026
              </button>
              ).
            </p>
          </div>
          <form onSubmit={handleLookupSubmit} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={lookupInput}
              onChange={(e) => setLookupInput(e.target.value.toUpperCase())}
              placeholder="e.g. RIS-3515"
              aria-label="Trip invite code"
              className={`${inputClass} flex-1 min-w-0 font-mono-tabular uppercase tracking-wider font-bold`}
            />
            <button
              type="submit"
              disabled={!lookupInput.trim()}
              className="btn-glow-accent rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-2.5 min-h-[46px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-45 cursor-pointer whitespace-nowrap"
            >
              Find Trip
            </button>
          </form>
        </section>
      )}

      {/* Loading State */}
      {loadingPreview && !previewTrip && (
        <section className="surface-glass-card p-5 sm:p-8 space-y-4" aria-busy="true">
          <div className="skeleton-block h-4 w-44" />
          <div className="skeleton-block h-8 w-72 max-w-full" />
          <div className="skeleton-block h-4 w-full max-w-md" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <div className="skeleton-block h-12 w-full" />
            <div className="skeleton-block h-12 w-full" />
          </div>
        </section>
      )}

      {/* Invalid / Expired Code Error */}
      {!loadingPreview && previewError && !previewTrip && (
        <section className="surface-glass-card border-[var(--danger-ink)]/60 p-5 sm:p-8 space-y-4 animate-panel-enter">
          <div className="flex items-start gap-3">
            <AlertTriangleIcon className="w-6 h-6 text-[var(--danger-ink)] shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <div className="text-xs font-mono-tabular font-bold uppercase tracking-wider text-[var(--danger-ink)]">
                {/unable to reach|network|server|database_url/i.test(previewError)
                  ? `Could Not Verify Invite ${routeCode ? `· ${routeCode.toUpperCase()}` : ''}`
                  : `Invalid or Expired Invite ${routeCode ? `· ${routeCode.toUpperCase()}` : ''}`}
              </div>
              <h1 className="font-display text-2xl font-extrabold text-[var(--ink-primary)]">
                {/unable to reach|network|server|database_url/i.test(previewError)
                  ? 'Could not load this invite right now'
                  : "We couldn't find that trip"}
              </h1>
              <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                {previewError}
              </p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setShowCodeSwitcher(true)}
              className="btn-glow-accent rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-2.5 min-h-[46px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
            >
              Try Another Trip Code
            </button>
            <button
              type="button"
              onClick={onBackToHub}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 py-2.5 min-h-[46px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Go to TripSplit Home
            </button>
          </div>
        </section>
      )}

      {/* Loaded Trip Invitation + Join Form */}
      {previewTrip && (
        <section className="surface-glass-card overflow-hidden animate-panel-enter">
          {/* Photographic Destination Header */}
          <div className="relative h-44 sm:h-52 border-b border-[var(--border-hairline)]">
            {resolvedHeaderSrc && (
              <img
                src={resolvedHeaderSrc}
                alt={resolvedHeaderAlt}
                className="w-full h-full object-cover object-center"
                referrerPolicy="no-referrer"
                onError={() => {
                  if (dynamicDestImage?.imageUrl) {
                    setFailedHeaderUrl(dynamicDestImage.imageUrl);
                  }
                }}
              />
            )}
            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(to top, rgba(5, 5, 7, 0.94) 10%, rgba(5, 5, 7, 0.64) 55%, rgba(5, 5, 7, 0.36) 100%)',
              }}
            />
            <div className="absolute inset-x-0 bottom-0 p-4 sm:p-6 text-white space-y-1.5">
              <div className="inline-flex items-center gap-2 text-xs font-mono-tabular font-bold uppercase tracking-wider text-[var(--hero-accent)]">
                <QrCodeIcon className="w-3.5 h-3.5" />
                <span>Trip Invite · {previewTrip.trip.joinCode}</span>
              </div>
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight">
                {previewTrip.trip.name}
              </h1>
              <p className="text-xs sm:text-sm text-zinc-200 truncate">
                {previewTrip.stops.map((s) => s.name).join(' → ')}
              </p>
            </div>
          </div>

          <div className="p-4 sm:p-6 space-y-6">
            {/* Trip Metadata Grid: Destination, Dates, Creator */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
              <div className="surface-glass-subtle p-3.5 space-y-1 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  <PinMarkerIcon className="w-3.5 h-3.5 text-[var(--accent-ink)] shrink-0" />
                  <span>Destination</span>
                </div>
                <div className="text-sm font-bold text-[var(--ink-primary)] truncate">
                  {previewTrip.trip.destination}
                </div>
                <div className="text-[11px] text-[var(--ink-muted)] truncate">
                  From {previewTrip.trip.origin} ({previewTrip.stops.length} stops)
                </div>
              </div>

              <div className="surface-glass-subtle p-3.5 space-y-1 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  <CalendarIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)] shrink-0" />
                  <span>Trip Dates</span>
                </div>
                <div className="font-mono-tabular text-sm font-bold text-[var(--ink-primary)] truncate">
                  {previewTrip.trip.startDate} → {previewTrip.trip.endDate}
                </div>
                <div className="text-[11px] text-[var(--ink-muted)]">
                  Currency: {previewTrip.trip.currency}
                </div>
              </div>

              <div className="surface-glass-subtle p-3.5 space-y-1 min-w-0">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  <ShieldCheckIcon className="w-3.5 h-3.5 text-[var(--sage-ink)] shrink-0" />
                  <span>Trip Creator</span>
                </div>
                <div className="text-sm font-bold text-[var(--ink-primary)] truncate">
                  {creator ? creator.name : 'Trip Organizer'}
                </div>
                <div className="text-[11px] text-[var(--ink-muted)]">
                  {previewTrip.members.length}{' '}
                  {previewTrip.members.length === 1 ? 'traveler' : 'travelers'} joined
                </div>
              </div>
            </div>

            {/* Existing Member Avatars */}
            {previewTrip.members.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-secondary)]">
                <span className="font-medium">In this trip:</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {previewTrip.members.map((m, idx) => {
                    const accent = getMemberAccent(idx);
                    return (
                      <span
                        key={m.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 px-2 py-1 text-[11px] font-medium text-[var(--ink-primary)]"
                      >
                        <span
                          className="w-4 h-4 rounded-full inline-flex items-center justify-center text-[9px] font-bold"
                          style={{ backgroundColor: accent.tint, color: accent.ink }}
                        >
                          {getMemberInitials(m.name)}
                        </span>
                        <span>{m.name}</span>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Closed Trip Notice vs Active Join Form */}
            {previewTrip.trip.status === 'closed' ? (
              <div className="rounded-xl border border-[var(--warning-ink)]/45 bg-[var(--warning-tint)]/25 p-4 sm:p-5 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangleIcon className="w-5 h-5 text-[var(--warning-ink)] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h2 className="text-sm font-bold text-[var(--ink-primary)]">
                      This trip invite has closed
                    </h2>
                    <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                      The organizer closed this trip after settling expenses, so new travelers cannot be added. If you were already part of the trip, you can still open the settled ledger.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenTripAsMember(previewTrip.trip.joinCode, selectedExistingMemberId)}
                  className="btn-glow-accent rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-2.5 min-h-[44px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
                >
                  Open Settled Trip Ledger
                </button>
              </div>
            ) : (
              <form onSubmit={handleJoinSubmit} className="space-y-4 border-t border-[var(--border-hairline)] pt-5">
                <div className="space-y-1">
                  <h2 className="font-display text-lg sm:text-xl font-bold text-[var(--ink-primary)]">
                    Enter your details to join
                  </h2>
                  <p className="text-xs text-[var(--ink-secondary)]">
                    Shared expenses from before your join date and time are automatically excluded from your balance.
                  </p>
                </div>

                {formError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-[var(--danger-ink)] bg-[var(--danger-tint)] p-3.5 text-xs text-[var(--danger-ink)] space-y-2.5"
                  >
                    <p className="font-medium leading-relaxed">{formError}</p>
                    {duplicateMember && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenTripAsMember(previewTrip.trip.joinCode, duplicateMember.id)
                        }
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2.5 min-h-[42px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
                      >
                        <CheckCircleIcon className="w-4 h-4" />
                        <span>Continue as {duplicateMember.name} &amp; Open Trip</span>
                        <ArrowRightIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="min-w-0">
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

                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                      Join Date &amp; Time *
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={joinedAt}
                      onChange={(e) => setJoinedAt(e.target.value)}
                      className={`${inputClass} font-mono-tabular`}
                    />
                  </div>

                  <div className="min-w-0">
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

                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                      Phone / UPI Number (Optional)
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

                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-glow-accent w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-6 py-3.5 min-h-[48px] text-sm font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-50 cursor-pointer"
                >
                  <UsersIcon className="w-4 h-4" />
                  <span>{submitting ? 'Joining Trip...' : `Join ${previewTrip.trip.name}`}</span>
                </button>
              </form>
            )}

            {/* Returning / Already-Registered Traveler Quick Access */}
            {previewTrip.members.length > 0 && (
              <div className="border-t border-[var(--border-hairline)] pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-[var(--ink-secondary)]">
                  Already joined on another device? Open the dashboard as your profile:
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <select
                    aria-label="Select existing traveler profile"
                    value={selectedExistingMemberId}
                    onChange={(e) => setSelectedExistingMemberId(e.target.value)}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[42px] text-base sm:text-xs font-medium text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
                  >
                    {previewTrip.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} {m.role === 'admin' ? '(Creator)' : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenTripAsMember(previewTrip.trip.joinCode, selectedExistingMemberId)
                    }
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)] px-4 py-2 min-h-[42px] text-xs font-semibold hover:bg-[var(--bg-hover)] inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <span>Open Trip Dashboard</span>
                    <ArrowRightIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </main>
  );
}

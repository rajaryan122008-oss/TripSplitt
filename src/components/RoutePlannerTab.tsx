import React, { useEffect, useState } from 'react';
import { TRAVEL_MODE_ACCENTS, TRAVEL_MODE_LABELS } from '../shared/finance.ts';
import type {
  GuideCategories,
  GuideRecommendationItem,
  StopSuggestionResult,
  TravelMode,
  Trip,
  TripStop,
} from '../shared/types.ts';
import { RouteSchematicDiagram } from './AnalyticsCharts.tsx';
import { ConfirmModal } from './ConfirmModal.tsx';
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CalendarIcon,
  ClockIcon,
  CloseIcon,
  EditIcon,
  ExternalLinkIcon,
  FlagIcon,
  LandmarkIcon,
  MapRouteIcon,
  MountainIcon,
  NavigationIcon,
  PinMarkerIcon,
  PlusIcon,
  RefreshIcon,
  RouteCompassIcon,
  TrashIcon,
  TravelModeIcon,
  UtensilsIcon,
} from './Icons.tsx';

type GuideFilterTab =
  | 'all'
  | 'attractions'
  | 'hiddenGems'
  | 'sightseeing'
  | 'restaurants'
  | 'localDishes';

interface CategoryGroup {
  key: keyof GuideCategories;
  label: string;
  shortLabel: string;
  accent: string;
  items: GuideRecommendationItem[];
}

const CATEGORY_META: Record<
  keyof GuideCategories,
  { label: string; shortLabel: string; accent: string }
> = {
  attractions: {
    label: 'Attractions',
    shortLabel: 'Attractions',
    accent: 'var(--accent-ink)',
  },
  hiddenGems: {
    label: 'Hidden Gems',
    shortLabel: 'Hidden Gems',
    accent: 'var(--cobalt-ink)',
  },
  sightseeing: {
    label: 'Sightseeing',
    shortLabel: 'Sightseeing',
    accent: 'var(--sage-ink)',
  },
  restaurants: {
    label: 'Food Spots',
    shortLabel: 'Food Spots',
    accent: 'var(--warning-ink)',
  },
  localDishes: {
    label: 'Local Dishes',
    shortLabel: 'Local Dishes',
    accent: 'var(--coral-ink)',
  },
};

function renderCategoryMiniIcon(cat: keyof GuideCategories, className = 'w-3.5 h-3.5') {
  switch (cat) {
    case 'attractions':
      return <LandmarkIcon className={className} />;
    case 'hiddenGems':
      return <RouteCompassIcon className={className} />;
    case 'sightseeing':
      return <MountainIcon className={className} />;
    case 'restaurants':
    case 'localDishes':
      return <UtensilsIcon className={className} />;
  }
}

function StopPlacesGuidePanel({
  guide,
  loading,
  refreshing,
  error,
  stopName,
  onRefresh,
  onClose,
}: {
  guide?: StopSuggestionResult;
  loading: boolean;
  refreshing: boolean;
  error?: string;
  stopName: string;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const [activeFilter, setActiveFilter] = useState<GuideFilterTab>('all');

  useEffect(() => {
    setActiveFilter('all');
  }, [guide?.generatedAt, stopName]);

  if (loading && !guide) {
    return (
      <div
        className="mt-4 pt-4 border-t border-[var(--border-hairline)] space-y-3 animate-panel-enter"
        aria-busy="true"
        aria-label={`Loading Places & Food Tips for ${stopName}`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="skeleton-block h-4 w-48" />
          <div className="skeleton-block h-8 w-24" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[1, 2].map((n) => (
            <div
              key={n}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3.5 space-y-2"
            >
              <div className="skeleton-block h-3.5 w-24" />
              <div className="skeleton-block h-3.5 w-3/4" />
              <div className="skeleton-block h-3.5 w-2/3" />
              <div className="skeleton-block h-3.5 w-1/2" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error && !guide) {
    return (
      <div
        role="alert"
        className="mt-4 pt-4 border-t border-[var(--border-hairline)] animate-panel-enter"
      >
        <div className="rounded-xl border border-[var(--danger-ink)]/50 bg-[var(--danger-tint)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-[var(--danger-ink)]">
            <AlertTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Could not load Places &amp; Food for {stopName}</p>
              <p className="mt-0.5 opacity-90">{error}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-3 py-1.5 min-h-[36px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 min-h-[36px] text-xs font-semibold text-[var(--ink-primary)] cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!guide) return null;

  const categories = guide.categories;
  const categoryOrder: Array<keyof GuideCategories> = [
    'attractions',
    'hiddenGems',
    'sightseeing',
    'restaurants',
    'localDishes',
  ];

  const groupedCategories: CategoryGroup[] = [];
  if (categories) {
    for (const key of categoryOrder) {
      const items = (categories[key] || []).filter((item) => item.name?.trim());
      if (items.length > 0) {
        groupedCategories.push({
          key,
          label: CATEGORY_META[key].label,
          shortLabel: CATEGORY_META[key].shortLabel,
          accent: CATEGORY_META[key].accent,
          items,
        });
      }
    }
  } else {
    const placeItems = (guide.placesToVisit || []).map((name) => ({ name, description: '' }));
    if (placeItems.length > 0) {
      groupedCategories.push({
        key: 'attractions',
        label: CATEGORY_META.attractions.label,
        shortLabel: CATEGORY_META.attractions.shortLabel,
        accent: CATEGORY_META.attractions.accent,
        items: placeItems,
      });
    }
    const foodItems = (guide.localFood || []).map((name) => ({ name, description: '' }));
    if (foodItems.length > 0) {
      groupedCategories.push({
        key: 'localDishes',
        label: CATEGORY_META.localDishes.label,
        shortLabel: CATEGORY_META.localDishes.shortLabel,
        accent: CATEGORY_META.localDishes.accent,
        items: foodItems,
      });
    }
  }

  const totalItemCount = groupedCategories.reduce((sum, g) => sum + g.items.length, 0);
  const visibleGroups =
    activeFilter === 'all'
      ? groupedCategories
      : groupedCategories.filter((g) => g.key === activeFilter);

  const sourceLabel =
    guide.source === 'gemini-grounded'
      ? 'Search Grounded AI'
      : guide.source === 'gemini'
        ? 'Gemini AI'
        : guide.source === 'wikivoyage'
          ? 'Wikivoyage'
          : 'Regional Reference';

  return (
    <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] space-y-3 animate-panel-enter">
      {/* Compact Header & Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1.5 font-bold text-[var(--accent-ink)]">
              <RouteCompassIcon className="w-3.5 h-3.5 shrink-0" />
              <span>Places &amp; Food · {guide.stopName}</span>
            </span>
            <span className="text-[var(--border-strong)]" aria-hidden="true">
              &middot;
            </span>
            <span className="text-[var(--ink-muted)] font-medium">{sourceLabel}</span>
          </div>
          {guide.estimatedTravelTime && (
            <p className="text-[11px] font-mono-tabular text-[var(--ink-secondary)]">
              {guide.estimatedTravelTime}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 min-h-[34px] text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--accent-ink)]/60 hover:bg-[var(--bg-hover)] disabled:opacity-55 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshIcon className={`w-3.5 h-3.5 text-[var(--accent-ink)] ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-1.5 min-h-[34px] text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer whitespace-nowrap"
          >
            Hide
          </button>
        </div>
      </div>

      {/* Category Filter Tabs */}
      {groupedCategories.length > 1 && (
        <div className="flex overflow-x-auto no-scrollbar gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/75 p-1">
          <button
            type="button"
            onClick={() => setActiveFilter('all')}
            className={`rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              activeFilter === 'all'
                ? 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)] shadow-xs'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            All ({totalItemCount})
          </button>
          {groupedCategories.map((group) => {
            const active = activeFilter === group.key;
            return (
              <button
                key={group.key}
                type="button"
                onClick={() => setActiveFilter(group.key)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 min-h-[32px] text-xs font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {renderCategoryMiniIcon(group.key, 'w-3.5 h-3.5')}
                <span>
                  {group.shortLabel} ({group.items.length})
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Minimal Point-Wise Lists by Category (No Elaboration) */}
      <div
        className={`grid grid-cols-1 ${
          visibleGroups.length > 1 ? 'md:grid-cols-2' : ''
        } gap-3`}
      >
        {visibleGroups.map((group) => (
          <section
            key={group.key}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3.5 space-y-2"
          >
            <div
              className="flex items-center justify-between gap-2 text-xs font-bold pb-1.5 border-b border-[var(--border-hairline)]/70"
              style={{ color: group.accent }}
            >
              <span className="inline-flex items-center gap-1.5">
                {renderCategoryMiniIcon(group.key, 'w-3.5 h-3.5 shrink-0')}
                <span>{group.label}</span>
              </span>
              <span className="font-mono-tabular text-[11px] opacity-80">
                {group.items.length}
              </span>
            </div>

            <ul className="space-y-1.5 text-xs">
              {group.items.map((item, idx) => (
                <li key={`${group.key}-${item.name}-${idx}`} className="flex items-start gap-2">
                  <span
                    className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0"
                    style={{ backgroundColor: group.accent }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 leading-snug">
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {item.name}
                    </span>
                    {item.locationNote && (
                      <span className="text-[var(--ink-muted)]">
                        {' '}
                        &middot; {item.locationNote}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      {/* Compact Grounded Web Citations */}
      {guide.groundingSources && guide.groundingSources.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--ink-muted)]">
          <span className="font-semibold text-[var(--ink-secondary)]">Sources:</span>
          {guide.groundingSources
            .filter((src) => src.uri.startsWith('https://') || src.uri.startsWith('http://'))
            .map((src) => (
              <a
                key={src.uri}
                href={src.uri}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[var(--accent-ink)] hover:underline max-w-[220px] truncate"
              >
                <span className="truncate">{src.title}</span>
                <ExternalLinkIcon className="w-3 h-3 shrink-0" />
              </a>
            ))}
        </div>
      )}
    </div>
  );
}

const TRAVEL_MODES: TravelMode[] = [
  'car_cab',
  'bus',
  'train',
  'flight',
  'bike',
  'walking',
];

interface RoutePlannerTabProps {
  trip: Trip;
  stops: TripStop[];
  isReadOnly: boolean;
  onAddStop: (payload: {
    name: string;
    arrivalAt: string | null;
    departureAt: string | null;
    durationLabel: string;
    notes: string;
    travelModeToNext: TravelMode;
    insertAtPosition: number;
  }) => Promise<boolean>;
  onUpdateStop: (
    stopId: string,
    payload: Partial<{
      name: string;
      arrivalAt: string | null;
      departureAt: string | null;
      durationLabel: string;
      notes: string;
      travelModeToNext: TravelMode | null;
    }>
  ) => Promise<boolean>;
  onReorderStops: (orderedIds: string[]) => Promise<boolean>;
  onDeleteStop: (stopId: string) => Promise<boolean>;
  onFetchStopGuide: (
    stopId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<{ suggestion: StopSuggestionResult | null; error?: string }>;
}

export function RoutePlannerTab({
  trip,
  stops,
  isReadOnly,
  onAddStop,
  onUpdateStop,
  onReorderStops,
  onDeleteStop,
  onFetchStopGuide,
}: RoutePlannerTabProps) {
  const [insertPos, setInsertPos] = useState<number | null>(null);
  const [newName, setNewName] = useState('');
  const [newArrival, setNewArrival] = useState(`${trip.startDate}T12:00`);
  const [newDeparture, setNewDeparture] = useState(`${trip.startDate}T16:00`);
  const [newDuration, setNewDuration] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [newMode, setNewMode] = useState<TravelMode>('car_cab');
  const [submitting, setSubmitting] = useState(false);

  const [editingStopId, setEditingStopId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editArrival, setEditArrival] = useState('');
  const [editDeparture, setEditDeparture] = useState('');
  const [editDuration, setEditDuration] = useState('');
  const [editNotes, setEditNotes] = useState('');

  const [guidesByStop, setGuidesByStop] = useState<Record<string, StopSuggestionResult>>({});
  const [guideErrorsByStop, setGuideErrorsByStop] = useState<Record<string, string>>({});
  const [loadingGuideId, setLoadingGuideId] = useState<string | null>(null);
  const [refreshingGuideId, setRefreshingGuideId] = useState<string | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [reordering, setReordering] = useState(false);
  const [updatingModeStopId, setUpdatingModeStopId] = useState<string | null>(null);
  const [confirmDeleteStop, setConfirmDeleteStop] = useState<TripStop | null>(null);
  const [deletingStop, setDeletingStop] = useState(false);

  // Reset cached guides whenever switching trips or destination changes
  useEffect(() => {
    setGuidesByStop({});
    setGuideErrorsByStop({});
    setLoadingGuideId(null);
    setRefreshingGuideId(null);
  }, [trip.id, trip.destination]);

  // Invalidate guide if an open stop is renamed
  useEffect(() => {
    setGuidesByStop((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const stop of stops) {
        if (next[stop.id] && next[stop.id].stopName.toLowerCase() !== stop.name.toLowerCase()) {
          delete next[stop.id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [stops]);

  const inputClass =
    'w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 px-3.5 py-2.5 min-h-[42px] text-base sm:text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)] focus:ring-2 focus:ring-[var(--accent-tint)] transition-all';

  const openInsertAt = (position: number) => {
    setRouteError(null);
    setEditingStopId(null);
    setInsertPos(position);
    setNewName('');
    setNewArrival(`${trip.startDate}T12:00`);
    setNewDeparture(`${trip.startDate}T16:00`);
    setNewDuration('');
    setNewNotes('');
    setNewMode('car_cab');
  };

  const handleInsertSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRouteError(null);
    if (!newName.trim() || insertPos === null) {
      setRouteError('Enter a city or stopover name.');
      return;
    }
    setSubmitting(true);
    const ok = await onAddStop({
      name: newName.trim(),
      arrivalAt: newArrival || null,
      departureAt: newDeparture || null,
      durationLabel: newDuration.trim(),
      notes: newNotes.trim(),
      travelModeToNext: newMode,
      insertAtPosition: insertPos,
    });
    setSubmitting(false);
    if (ok) {
      setInsertPos(null);
    } else {
      setRouteError('Could not add stop. Check any notice above and try again.');
    }
  };

  const startEditStop = (stop: TripStop) => {
    setRouteError(null);
    setInsertPos(null);
    setEditingStopId(stop.id);
    setEditName(stop.name);
    setEditArrival(stop.arrivalAt || '');
    setEditDeparture(stop.departureAt || '');
    setEditDuration(stop.durationLabel || '');
    setEditNotes(stop.notes || '');
  };

  const handleSaveEdit = async (e: React.FormEvent, stopId: string) => {
    e.preventDefault();
    setRouteError(null);
    if (!editName.trim()) {
      setRouteError('Stop name cannot be empty.');
      return;
    }
    setSubmitting(true);
    const ok = await onUpdateStop(stopId, {
      name: editName.trim(),
      arrivalAt: editArrival || null,
      departureAt: editDeparture || null,
      durationLabel: editDuration.trim(),
      notes: editNotes.trim(),
    });
    setSubmitting(false);
    if (ok) {
      setEditingStopId(null);
    } else {
      setRouteError('Could not save stop changes.');
    }
  };

  const moveStop = async (index: number, direction: -1 | 1) => {
    if (reordering) return;
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= stops.length) return;
    setRouteError(null);
    setReordering(true);
    const ids = stops.map((s) => s.id);
    const [removed] = ids.splice(index, 1);
    ids.splice(targetIndex, 0, removed);
    await onReorderStops(ids);
    setReordering(false);
  };

  const handleTravelModeChange = async (stopId: string, nextMode: TravelMode) => {
    if (updatingModeStopId) return;
    setRouteError(null);
    setUpdatingModeStopId(stopId);
    const ok = await onUpdateStop(stopId, { travelModeToNext: nextMode });
    setUpdatingModeStopId(null);
    if (!ok) {
      setRouteError('Could not save travel mode right now. Please try again.');
    }
  };

  const closeStopGuide = (stopId: string) => {
    setGuidesByStop((prev) => {
      const next = { ...prev };
      delete next[stopId];
      return next;
    });
    setGuideErrorsByStop((prev) => {
      const next = { ...prev };
      delete next[stopId];
      return next;
    });
  };

  const handleLoadGuide = async (
    stopId: string,
    options: { forceRefresh?: boolean; keepOpen?: boolean } = {}
  ) => {
    if (!options.forceRefresh && !options.keepOpen && (guidesByStop[stopId] || guideErrorsByStop[stopId])) {
      closeStopGuide(stopId);
      return;
    }
    setRouteError(null);
    setGuideErrorsByStop((prev) => {
      const next = { ...prev };
      delete next[stopId];
      return next;
    });

    if (options.forceRefresh && guidesByStop[stopId]) {
      setRefreshingGuideId(stopId);
    } else {
      setLoadingGuideId(stopId);
    }

    const res = await onFetchStopGuide(stopId, { forceRefresh: Boolean(options.forceRefresh) });
    setLoadingGuideId(null);
    setRefreshingGuideId(null);

    if (res.suggestion) {
      setGuidesByStop((prev) => ({ ...prev, [stopId]: res.suggestion! }));
    } else {
      setGuideErrorsByStop((prev) => ({
        ...prev,
        [stopId]: res.error || 'Could not fetch travel tips for this stop. Please try again.',
      }));
    }
  };

  const originStop = stops[0];
  const finalStop = stops[stops.length - 1];

  const handleOpenDestinationGuide = () => {
    if (!finalStop) return;
    const targetEl = document.getElementById(`stop-card-${finalStop.id}`);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (!guidesByStop[finalStop.id]) {
      void handleLoadGuide(finalStop.id, { keepOpen: true });
    }
  };

  return (
    <div className="space-y-6">
      <RouteSchematicDiagram stops={stops} />

      {routeError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger-ink)] bg-[var(--danger-tint)] px-4 py-3 text-xs font-semibold text-[var(--danger-ink)] flex items-center justify-between gap-3"
        >
          <span>{routeError}</span>
          <button
            type="button"
            onClick={() => setRouteError(null)}
            className="underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Route Control Strip */}
      <div className="surface-glass-card p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-xs font-mono-tabular font-bold uppercase tracking-wider text-[var(--accent-ink)]">
            <MapRouteIcon className="w-4 h-4" />
            <span>
              Interactive Journey Timeline · {stops.length} {stops.length === 1 ? 'Stop' : 'Stops'} ·{' '}
              {Math.max(0, stops.length - 1)} {Math.max(0, stops.length - 1) === 1 ? 'Leg' : 'Legs'}
            </span>
          </div>
          <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[var(--ink-primary)] tracking-tight">
            {originStop && finalStop && originStop.id !== finalStop.id
              ? `${originStop.name} → ${finalStop.name}`
              : 'Route & Travel Stops'}
          </h2>
          <p className="text-xs sm:text-sm text-[var(--ink-secondary)] max-w-2xl">
            Manage departure, mid-way stopovers, stay windows, and leg-by-leg transport across{' '}
            <span className="font-mono-tabular font-semibold text-[var(--ink-primary)]">
              {trip.startDate}
            </span>{' '}
            to{' '}
            <span className="font-mono-tabular font-semibold text-[var(--ink-primary)]">
              {trip.endDate}
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto shrink-0">
          {finalStop && (
            <button
              type="button"
              onClick={handleOpenDestinationGuide}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--accent-ink)]/45 bg-[var(--accent-tint)]/65 text-[var(--accent-ink)] px-4 py-2.5 min-h-[44px] text-xs font-bold hover:bg-[var(--accent-tint)] transition-all cursor-pointer whitespace-nowrap"
            >
              <RouteCompassIcon className="w-4 h-4 shrink-0" />
              <span>Places &amp; Food Tips · {finalStop.name}</span>
            </button>
          )}
          {!isReadOnly && (
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => openInsertAt(Math.max(1, stops.length - 1))}
                className="btn-glow-accent inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2.5 min-h-[44px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer whitespace-nowrap"
              >
                <PinMarkerIcon className="w-4 h-4 shrink-0" />
                <span>Add Stopover</span>
              </button>
              <button
                type="button"
                onClick={() => openInsertAt(stops.length)}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/85 text-[var(--ink-primary)] px-4 py-2.5 min-h-[44px] text-xs font-bold hover:border-[var(--sage-ink)]/60 hover:bg-[var(--bg-hover)] transition-all cursor-pointer whitespace-nowrap"
              >
                <FlagIcon className="w-4 h-4 text-[var(--sage-ink)] shrink-0" />
                <span>Add Destination</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Add Stop / Stopover Form */}
      {insertPos !== null && (
        <form
          onSubmit={handleInsertSubmit}
          className="surface-glass-card border-[var(--accent-ink)]/70 p-5 sm:p-6 space-y-5 animate-panel-enter"
        >
          <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-[var(--accent-tint)] text-[var(--accent-ink)] inline-flex items-center justify-center">
                {insertPos >= stops.length ? (
                  <FlagIcon className="w-4 h-4" />
                ) : (
                  <PinMarkerIcon className="w-4 h-4" />
                )}
              </span>
              <div>
                <h3 className="font-display text-base sm:text-lg font-bold text-[var(--ink-primary)]">
                  {insertPos >= stops.length
                    ? `Add Destination at Step ${String(insertPos + 1).padStart(2, '0')}`
                    : `Insert Stopover at Step ${String(insertPos + 1).padStart(2, '0')}`}
                </h3>
                <p className="text-xs text-[var(--ink-muted)]">
                  Stops automatically update connected legs and route positions.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setInsertPos(null)}
              className="rounded-xl p-2 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              aria-label="Close stop form"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                City or Place Name *
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Ajmer or Jodhpur"
                className={inputClass}
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                Planned Arrival
              </label>
              <input
                type="datetime-local"
                value={newArrival}
                onChange={(e) => setNewArrival(e.target.value)}
                className={`${inputClass} font-mono-tabular`}
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                Planned Departure
              </label>
              <input
                type="datetime-local"
                value={newDeparture}
                onChange={(e) => setNewDeparture(e.target.value)}
                className={`${inputClass} font-mono-tabular`}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                Duration of Stay (Optional)
              </label>
              <input
                type="text"
                value={newDuration}
                onChange={(e) => setNewDuration(e.target.value)}
                placeholder="e.g. 4 hours or 2 nights"
                className={inputClass}
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                {insertPos === stops.length && stops.length > 0
                  ? `Travel Mode from ${stops[stops.length - 1].name} to This Destination`
                  : 'Travel Mode to Next Stop'}
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {TRAVEL_MODES.map((m) => {
                  const selected = newMode === m;
                  const accent = TRAVEL_MODE_ACCENTS[m];
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setNewMode(m)}
                      aria-pressed={selected}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 min-h-[40px] text-xs font-semibold transition-all cursor-pointer ${
                        selected
                          ? 'shadow-sm'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]/75 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                      style={
                        selected
                          ? {
                              borderColor: accent.ink,
                              backgroundColor: accent.tint,
                              color: accent.ink,
                            }
                          : undefined
                      }
                    >
                      <TravelModeIcon mode={m} className="w-3.5 h-3.5" />
                      <span>{TRAVEL_MODE_LABELS[m]}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
                Notes (Optional)
              </label>
              <input
                type="text"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="Meeting spot, hotel name, station platform, or plan"
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex items-center justify-end gap-2.5 pt-2 border-t border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={() => setInsertPos(null)}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-2.5 min-h-[42px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn-glow-accent rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-2.5 min-h-[42px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Saving Stop...' : 'Save Stop'}
            </button>
          </div>
        </form>
      )}

      {/* Timeline */}
      {stops.length === 0 ? (
        <div className="surface-glass-card p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-tint)] text-[var(--accent-ink)] mx-auto inline-flex items-center justify-center">
            <MapRouteIcon className="w-6 h-6" />
          </div>
          <p className="text-base font-bold text-[var(--ink-primary)]">No route stops added yet</p>
          <p className="text-xs text-[var(--ink-secondary)] max-w-md mx-auto">
            Add your starting departure city and final destination to build the connected timeline.
          </p>
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => openInsertAt(0)}
              className="btn-glow-accent inline-flex items-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-2.5 min-h-[42px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
            >
              <PlusIcon className="w-4 h-4" />
              Add Starting Stop
            </button>
          )}
        </div>
      ) : (
        <div className="relative pl-6 sm:pl-10 space-y-0">
          {/* Continuous Vertical Route Track */}
          <div
            aria-hidden="true"
            className="absolute left-[11px] sm:left-[19px] top-6 bottom-6 w-[2px] rounded-full"
            style={{
              background:
                'linear-gradient(180deg, var(--accent-ink) 0%, var(--warning-ink) 50%, var(--sage-ink) 100%)',
              opacity: 0.45,
            }}
          />

          {stops.map((stop, idx) => {
            const isLast = idx === stops.length - 1;
            const isEditing = editingStopId === stop.id;
            const guide = guidesByStop[stop.id];
            const guideError = guideErrorsByStop[stop.id];
            const isLoadingGuide = loadingGuideId === stop.id;
            const isRefreshingGuide = refreshingGuideId === stop.id;

            const isOrigin = stop.stopType === 'origin';
            const isDestination = stop.stopType === 'destination';
            const roleAccent = isOrigin
              ? {
                  ink: 'var(--accent-ink)',
                  tint: 'var(--accent-tint)',
                  label: 'DEPARTURE HUB',
                  cardCls: 'surface-glass-card border-[var(--accent-ink)]/45',
                }
              : isDestination
                ? {
                    ink: 'var(--sage-ink)',
                    tint: 'var(--sage-tint)',
                    label: 'FINAL DESTINATION',
                    cardCls: 'surface-glass-card border-[var(--sage-ink)]/45',
                  }
                : {
                    ink: 'var(--warning-ink)',
                    tint: 'var(--warning-tint)',
                    label: 'STOPOVER',
                    cardCls: 'surface-glass-subtle border-[var(--warning-ink)]/35',
                  };

            return (
              <div key={stop.id} id={`stop-card-${stop.id}`} className="relative pb-2">
                {/* Timeline Marker Node */}
                <div
                  aria-hidden="true"
                  className="absolute -left-6 sm:-left-10 top-6 w-6 h-6 sm:w-9 sm:h-9 rounded-full flex items-center justify-center border-2 shadow-md z-10"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: roleAccent.ink,
                    color: roleAccent.ink,
                  }}
                >
                  {isOrigin ? (
                    <NavigationIcon className="w-3 h-3 sm:w-4 sm:h-4" />
                  ) : isDestination ? (
                    <FlagIcon className="w-3 h-3 sm:w-4 sm:h-4" />
                  ) : (
                    <PinMarkerIcon className="w-3 h-3 sm:w-4 sm:h-4" />
                  )}
                </div>

                {/* Stop Glass Card */}
                <div className={`${roleAccent.cardCls} p-4 sm:p-5 transition-all`}>
                  {isEditing ? (
                    <form onSubmit={(e) => handleSaveEdit(e, stop.id)} className="space-y-4">
                      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-2.5">
                        <span className="text-xs font-bold text-[var(--accent-ink)]">
                          Editing Stop {String(idx + 1).padStart(2, '0')} · {stop.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditingStopId(null)}
                          className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          aria-label="Cancel stop edit"
                        >
                          <CloseIcon className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                        <div>
                          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                            Stop Name
                          </label>
                          <input
                            type="text"
                            required
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className={inputClass}
                          />
                        </div>
                        <div className="min-w-0">
                          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                            Arrival
                          </label>
                          <input
                            type="datetime-local"
                            value={editArrival}
                            onChange={(e) => setEditArrival(e.target.value)}
                            className={`${inputClass} font-mono-tabular`}
                          />
                        </div>
                        <div className="min-w-0">
                          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                            Departure
                          </label>
                          <input
                            type="datetime-local"
                            value={editDeparture}
                            onChange={(e) => setEditDeparture(e.target.value)}
                            className={`${inputClass} font-mono-tabular`}
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                            Duration of Stay
                          </label>
                          <input
                            type="text"
                            value={editDuration}
                            onChange={(e) => setEditDuration(e.target.value)}
                            className={inputClass}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1">
                            Notes
                          </label>
                          <input
                            type="text"
                            value={editNotes}
                            onChange={(e) => setEditNotes(e.target.value)}
                            className={inputClass}
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
                        <button
                          type="button"
                          onClick={() => setEditingStopId(null)}
                          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={submitting}
                          className="btn-glow-accent rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-2 min-h-[40px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
                        >
                          Save Changes
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-2 min-w-0">
                        {/* Unboxed Metadata Line (no static pill capsules) */}
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                          <span
                            className="inline-flex items-center gap-1.5 font-mono-tabular font-bold text-[11px] tracking-wider"
                            style={{ color: roleAccent.ink }}
                          >
                            {String(idx + 1).padStart(2, '0')} · {roleAccent.label}
                          </span>
                          {stop.durationLabel && (
                            <>
                              <span className="text-[var(--border-strong)]" aria-hidden="true">
                                &middot;
                              </span>
                              <span className="inline-flex items-center gap-1 font-mono-tabular text-xs font-semibold text-[var(--cobalt-ink)]">
                                <ClockIcon className="w-3.5 h-3.5" />
                                {stop.durationLabel}
                              </span>
                            </>
                          )}
                        </div>

                        <h3 className="font-display text-xl sm:text-2xl font-extrabold text-[var(--ink-primary)] tracking-tight">
                          {stop.name}
                        </h3>

                        {(stop.arrivalAt || stop.departureAt) && (
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs font-mono-tabular text-[var(--ink-secondary)]">
                            {stop.arrivalAt && (
                              <span className="inline-flex items-center gap-1.5">
                                <CalendarIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                                <span>Arrive: {stop.arrivalAt.replace('T', ' ')}</span>
                              </span>
                            )}
                            {stop.departureAt && (
                              <span className="inline-flex items-center gap-1.5">
                                <NavigationIcon className="w-3.5 h-3.5 text-[var(--coral-ink)]" />
                                <span>Depart: {stop.departureAt.replace('T', ' ')}</span>
                              </span>
                            )}
                          </div>
                        )}

                        {stop.notes && (
                          <p className="text-xs sm:text-sm text-[var(--ink-secondary)] pt-0.5 max-w-2xl leading-relaxed">
                            {stop.notes}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full lg:w-auto shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleLoadGuide(stop.id)}
                          disabled={isLoadingGuide}
                          className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 px-3.5 py-2 min-h-[44px] sm:min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--accent-ink)]/50 hover:bg-[var(--bg-hover)] transition-all cursor-pointer whitespace-nowrap"
                        >
                          <RouteCompassIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                          {isLoadingGuide
                            ? 'Loading Tips...'
                            : guide || guideError
                              ? 'Hide Tips'
                              : 'Places & Food Tips'}
                        </button>

                        {!isReadOnly && (
                          <div
                            className={`grid ${
                              stops.length > 2 ? 'grid-cols-4' : 'grid-cols-3'
                            } sm:flex sm:flex-wrap items-center gap-1.5 w-full sm:w-auto`}
                          >
                            <button
                              type="button"
                              onClick={() => moveStop(idx, -1)}
                              disabled={reordering || idx === 0}
                              className="inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2 sm:px-2.5 py-1.5 min-h-[44px] sm:min-h-[40px] text-[10px] sm:text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-35 cursor-pointer"
                              aria-label={`Move ${stop.name} earlier`}
                            >
                              <ArrowUpIcon className="w-3.5 h-3.5" />
                              <span>Up</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => moveStop(idx, 1)}
                              disabled={reordering || isLast}
                              className="inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2 sm:px-2.5 py-1.5 min-h-[44px] sm:min-h-[40px] text-[10px] sm:text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-35 cursor-pointer"
                              aria-label={`Move ${stop.name} later`}
                            >
                              <ArrowDownIcon className="w-3.5 h-3.5" />
                              <span>Down</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => startEditStop(stop)}
                              className="inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2 sm:px-3 py-1.5 min-h-[44px] sm:min-h-[40px] text-[10px] sm:text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                              aria-label={`Edit ${stop.name}`}
                            >
                              <EditIcon className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>
                            {stops.length > 2 && (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteStop(stop)}
                                className="inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-2 sm:px-3 py-1.5 min-h-[44px] sm:min-h-[40px] text-[10px] sm:text-xs font-semibold text-[var(--danger-ink)] hover:bg-[var(--danger-tint)] transition-colors cursor-pointer"
                                aria-label={`Remove ${stop.name}`}
                              >
                                <TrashIcon className="w-3.5 h-3.5" />
                                <span>Remove</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Expandable Categorized Places & Local Food Tips */}
                  {(guide || isLoadingGuide || guideError) && (
                    <StopPlacesGuidePanel
                      guide={guide}
                      loading={isLoadingGuide}
                      refreshing={isRefreshingGuide}
                      error={guideError}
                      stopName={stop.name}
                      onRefresh={() => void handleLoadGuide(stop.id, { forceRefresh: true, keepOpen: true })}
                      onClose={() => closeStopGuide(stop.id)}
                    />
                  )}
                </div>

                {/* Inter-Stop Travel Leg Strip */}
                {!isLast && (
                  <div className="mt-2.5 mb-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/65 backdrop-blur-sm px-3.5 py-2.5 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                        <strong className="text-[var(--ink-primary)]">{stop.name}</strong>
                        <ArrowRightIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                        <strong className="text-[var(--ink-primary)]">{stops[idx + 1].name}</strong>
                      </span>

                      {/* Tactile Quick Transport Mode Buttons (Desktop/Tablet) + Accessible Select */}
                      <div className="hidden sm:inline-flex flex-wrap items-center gap-1">
                        {TRAVEL_MODES.map((m) => {
                          const active = (stop.travelModeToNext || 'car_cab') === m;
                          const accent = TRAVEL_MODE_ACCENTS[m];
                          return (
                            <button
                              key={m}
                              type="button"
                              disabled={isReadOnly || updatingModeStopId === stop.id}
                              onClick={() => void handleTravelModeChange(stop.id, m)}
                              title={TRAVEL_MODE_LABELS[m]}
                              aria-label={`Set ${stop.name} to ${stops[idx + 1].name} via ${TRAVEL_MODE_LABELS[m]}`}
                              aria-pressed={active}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold transition-all cursor-pointer disabled:opacity-50 ${
                                active
                                  ? 'shadow-xs'
                                  : 'border-transparent bg-transparent text-[var(--ink-muted)] hover:bg-[var(--bg-surface)]/70 hover:text-[var(--ink-primary)]'
                              }`}
                              style={
                                active
                                  ? {
                                      borderColor: accent.ink,
                                      backgroundColor: accent.tint,
                                      color: accent.ink,
                                    }
                                  : undefined
                              }
                            >
                              <TravelModeIcon mode={m} className="w-3.5 h-3.5" />
                              {active && <span>{TRAVEL_MODE_LABELS[m]}</span>}
                            </button>
                          );
                        })}
                      </div>

                      {/* Mobile Compact Transport Mode Dropdown */}
                      <div className="sm:hidden w-full inline-flex items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 min-h-[44px]">
                        {stop.travelModeToNext && (
                          <span
                            className="inline-flex items-center gap-1.5 text-xs font-medium"
                            style={{
                              color:
                                TRAVEL_MODE_ACCENTS[stop.travelModeToNext]?.ink ||
                                'var(--accent-ink)',
                            }}
                          >
                            <TravelModeIcon mode={stop.travelModeToNext} className="w-4 h-4 shrink-0" />
                            <span className="text-[var(--ink-secondary)]">Travel via</span>
                          </span>
                        )}
                        <select
                          aria-label={`Travel mode from ${stop.name} to ${stops[idx + 1].name}`}
                          disabled={isReadOnly || updatingModeStopId === stop.id}
                          value={stop.travelModeToNext || 'car_cab'}
                          onChange={(e) =>
                            void handleTravelModeChange(stop.id, e.target.value as TravelMode)
                          }
                          className="bg-transparent text-sm font-semibold text-[var(--ink-primary)] focus:outline-none cursor-pointer disabled:opacity-50 text-right flex-1"
                        >
                          {TRAVEL_MODES.map((m) => (
                            <option
                              key={m}
                              value={m}
                              className="bg-[var(--bg-surface)] text-[var(--ink-primary)]"
                            >
                              {TRAVEL_MODE_LABELS[m]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={() => openInsertAt(idx + 1)}
                        className="w-full xl:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-3 py-2 min-h-[44px] sm:min-h-[36px] text-xs font-semibold text-[var(--ink-primary)] hover:border-[var(--accent-ink)]/50 hover:bg-[var(--bg-hover)] transition-all cursor-pointer whitespace-nowrap"
                      >
                        <PlusIcon className="w-3.5 h-3.5 text-[var(--accent-ink)]" />
                        <span>Add Stop Between</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDeleteStop)}
        title="Remove Stop from Route?"
        description={
          confirmDeleteStop
            ? `Remove "${confirmDeleteStop.name}" from the itinerary? Neighboring stops will stay connected and travel legs will update for everyone.`
            : ''
        }
        confirmLabel="Remove Stop"
        tone="danger"
        busy={deletingStop}
        onCancel={() => setConfirmDeleteStop(null)}
        onConfirm={async () => {
          if (!confirmDeleteStop) return;
          setDeletingStop(true);
          await onDeleteStop(confirmDeleteStop.id);
          setDeletingStop(false);
          setConfirmDeleteStop(null);
        }}
      />
    </div>
  );
}

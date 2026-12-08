import React, { useState } from 'react';
import {
  formatMoney,
  getMemberAccent,
  TRAVEL_MODE_ACCENTS,
  TRAVEL_MODE_LABELS,
  type CategoryBreakdownItem,
  type DayTrendItem,
  type MemberFinancialSummary,
} from '../shared/finance.ts';
import type { ExpenseCategory, TripStop } from '../shared/types.ts';
import { TravelModeIcon } from './Icons.tsx';

const CATEGORY_TONE_VARS: Record<ExpenseCategory, string> = {
  stay: 'var(--chart-stay)',
  food: 'var(--chart-food)',
  transport: 'var(--chart-transport)',
  activities: 'var(--chart-activities)',
  shopping: 'var(--chart-shopping)',
  other: 'var(--chart-other)',
};

function RouteLegSymbol({
  mode,
  x,
  y,
  color,
}: {
  mode: NonNullable<TripStop['travelModeToNext']>;
  x: number;
  y: number;
  color: string;
}) {
  return (
    <svg
      x={x}
      y={y}
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="1.8"
      strokeLinecap="square"
      aria-hidden="true"
    >
      {mode === 'train' && (
        <>
          <rect x="5" y="3" width="14" height="14" />
          <path d="M5 11h14M9 17l-2 4M15 17l2 4M8.5 14h.5M15 14h.5" />
        </>
      )}
      {mode === 'car_cab' && (
        <>
          <path d="M5 11l2-5h10l2 5v6H5v-6z" />
          <path d="M3 17h18M7 14h1M16 14h1" />
        </>
      )}
      {mode === 'bus' && (
        <>
          <rect x="4" y="4" width="16" height="14" />
          <path d="M4 12h16M7 18v2M17 18v2M7 15h1M16 15h1" />
        </>
      )}
      {mode === 'flight' && <path d="M2 16l20-8-8 10-4-2-4 3v-4l-4 1z" />}
      {mode === 'bike' && (
        <>
          <circle cx="6.5" cy="16.5" r="3.5" />
          <circle cx="17.5" cy="16.5" r="3.5" />
          <path d="M6.5 16.5L11 9h4l2.5 7.5M11 9l-2-3h3" />
        </>
      )}
      {mode === 'walking' && (
        <>
          <circle cx="12" cy="5" r="2" />
          <path d="M12 7v6l-3 7M12 13l3 7M9 10l3-1 3 2" />
        </>
      )}
    </svg>
  );
}

export function RouteSchematicDiagram({ stops }: { stops: TripStop[] }) {
  if (stops.length === 0) return null;

  const width = Math.max(720, stops.length * 184);
  const height = 148;
  const paddingX = 76;
  const usableW = width - paddingX * 2;
  const stepX = stops.length > 1 ? usableW / (stops.length - 1) : 0;

  return (
    <div className="surface-glass-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <span className="text-xs font-semibold tracking-wide text-[var(--ink-primary)]">
          Cartographic Route Strip
        </span>
        <span className="text-xs font-mono-tabular text-[var(--ink-secondary)] font-medium">
          {stops.length} stops · {Math.max(0, stops.length - 1)} legs
        </span>
      </div>

      {/* Mobile Vertical Route Strip */}
      <div className="sm:hidden surface-glass-subtle p-3.5 space-y-0">
        {stops.map((stop, idx) => {
          const isFirst = idx === 0;
          const isLast = idx === stops.length - 1;
          const modeStyle = stop.travelModeToNext
            ? TRAVEL_MODE_ACCENTS[stop.travelModeToNext] || { ink: 'var(--accent-ink)', tint: 'var(--accent-tint)' }
            : { ink: 'var(--ink-secondary)', tint: 'var(--bg-subtle)' };

          return (
            <div key={stop.id}>
              <div className="flex items-center justify-between gap-2 py-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-3 h-3 rounded-sm shrink-0 inline-block border-2 border-[var(--accent-ink)] ${
                      isFirst || isLast ? 'bg-[var(--accent-bg)]' : 'bg-[var(--bg-surface)]'
                    }`}
                  />
                  <span className="font-mono-tabular text-[11px] font-semibold text-[var(--accent-ink)] shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="font-display text-sm font-semibold text-[var(--ink-primary)] truncate">
                    {stop.name}
                  </span>
                </div>
                {stop.durationLabel && (
                  <span className="text-[11px] font-mono-tabular text-[var(--ink-secondary)] shrink-0">
                    {stop.durationLabel}
                  </span>
                )}
              </div>

              {!isLast && (
                <div className="flex items-center gap-3 pl-[5px] py-1">
                  <span
                    className="w-[2px] h-6 shrink-0"
                    style={{ backgroundColor: modeStyle.ink }}
                  />
                  {stop.travelModeToNext && (
                    <span
                      className="rounded inline-flex items-center gap-1.5 border px-2 py-1 text-[11px] font-mono-tabular font-semibold"
                      style={{
                        backgroundColor: modeStyle.tint,
                        borderColor: modeStyle.ink,
                        color: modeStyle.ink,
                      }}
                    >
                      <TravelModeIcon mode={stop.travelModeToNext} className="w-3.5 h-3.5 shrink-0" />
                      {(TRAVEL_MODE_LABELS[stop.travelModeToNext] || stop.travelModeToNext).split(' / ')[0]}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Desktop & Tablet Horizontal Cartographic SVG */}
      <div className="hidden sm:block overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-36 min-w-[640px]"
          role="img"
          aria-label="Multi-stop route schematic with travel mode icons"
        >
        {/* Subtle cartographic elevation lines */}
        <line x1="16" y1="34" x2={width - 16} y2="34" stroke="var(--border-hairline)" strokeWidth="0.75" strokeDasharray="4 4" />
        <line x1="16" y1="70" x2={width - 16} y2="70" stroke="var(--border-hairline)" strokeWidth="0.75" />
        <line x1="16" y1="102" x2={width - 16} y2="102" stroke="var(--border-hairline)" strokeWidth="0.75" strokeDasharray="2 4" />

        {stops.map((stop, idx) => {
          const cx = paddingX + idx * stepX;
          const nextCx = paddingX + (idx + 1) * stepX;
          const midX = (cx + nextCx) / 2;
          const isFirst = idx === 0;
          const isLast = idx === stops.length - 1;
          const modeStyle = stop.travelModeToNext
            ? TRAVEL_MODE_ACCENTS[stop.travelModeToNext] || { ink: 'var(--accent-ink)', tint: 'var(--accent-tint)' }
            : { ink: 'var(--ink-secondary)', tint: 'var(--bg-subtle)' };

          return (
            <g key={stop.id}>
              {!isLast && (
                <line
                  x1={cx}
                  y1={70}
                  x2={nextCx}
                  y2={70}
                  stroke={modeStyle.ink}
                  strokeWidth="2.6"
                />
              )}

              {!isLast && stop.travelModeToNext && (
                <g>
                  <line
                    x1={midX}
                    y1={56}
                    x2={midX}
                    y2={70}
                    stroke={modeStyle.ink}
                    strokeWidth="1.5"
                  />
                  <rect
                    x={midX - 42}
                    y={10}
                    width={84}
                    height={46}
                    rx={4}
                    fill={modeStyle.tint}
                    stroke={modeStyle.ink}
                    strokeWidth="1.2"
                  />
                  <RouteLegSymbol
                    mode={stop.travelModeToNext}
                    x={midX - 10}
                    y={14}
                    color={modeStyle.ink}
                  />
                  <text
                    x={midX}
                    y={48}
                    textAnchor="middle"
                    fill={modeStyle.ink}
                    fontSize="9.5"
                    fontWeight="600"
                    fontFamily="IBM Plex Mono, monospace"
                  >
                    {(TRAVEL_MODE_LABELS[stop.travelModeToNext] || stop.travelModeToNext).split(' / ')[0]}
                  </text>
                </g>
              )}

              <circle
                cx={cx}
                cy={70}
                r={isFirst || isLast ? 8 : 6}
                fill={isFirst || isLast ? 'var(--accent-bg)' : 'var(--bg-surface)'}
                stroke="var(--accent-ink)"
                strokeWidth="2.2"
              />

              <text
                x={cx}
                y={96}
                textAnchor="middle"
                fill="var(--accent-ink)"
                fontSize="10"
                fontWeight="600"
                fontFamily="IBM Plex Mono, monospace"
              >
                {String(idx + 1).padStart(2, '0')}
              </text>

              <text
                x={cx}
                y={115}
                textAnchor="middle"
                fill="var(--ink-primary)"
                fontSize="12.5"
                fontWeight="600"
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                {stop.name.length > 16 ? `${stop.name.slice(0, 15)}..` : stop.name}
              </text>

              {stop.durationLabel && (
                <text
                  x={cx}
                  y={132}
                  textAnchor="middle"
                  fill="var(--ink-muted)"
                  fontSize="9.5"
                  fontFamily="Plus Jakarta Sans, sans-serif"
                >
                  {stop.durationLabel.length > 18 ? `${stop.durationLabel.slice(0, 17)}..` : stop.durationLabel}
                </text>
              )}
            </g>
          );
        })}
        </svg>
      </div>
    </div>
  );
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function buildPieSlicePath(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
): string {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${cx} ${cy} L ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} 0 ${end.x} ${end.y} Z`;
}

export function CategoryBreakdownChart({
  items,
  currency,
}: {
  items: CategoryBreakdownItem[];
  currency: string;
}) {
  const nonZero = items
    .filter((i) => i.amountMinor > 0)
    .sort((a, b) => b.amountMinor - a.amountMinor);
  const totalMinor = nonZero.reduce((sum, item) => sum + item.amountMinor, 0);
  const maxMinor = nonZero.length > 0 ? Math.max(...nonZero.map((i) => i.amountMinor)) : 1;
  const [selectedCategory, setSelectedCategory] = useState<ExpenseCategory | null>(null);

  if (nonZero.length === 0) {
    return (
      <div className="surface-glass-card p-4 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] pb-3 mb-3">
          <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]">
            Spending by Category (Pie &amp; Bar Breakdown)
          </h3>
          <span className="text-xs font-mono-tabular text-[var(--ink-secondary)]">
            No spend yet
          </span>
        </div>
        <p className="text-sm text-[var(--ink-secondary)]">
          No expenses recorded yet. The category pie chart and bar breakdown will populate
          automatically as soon as an expense is logged.
        </p>
      </div>
    );
  }

  const activeItem =
    nonZero.find((item) => item.category === selectedCategory) || nonZero[0];

  const cx = 110;
  const cy = 110;
  const radius = 92;
  let runningAngle = 0;

  const slices = nonZero.map((item) => {
    const fraction = totalMinor > 0 ? item.amountMinor / totalMinor : 0;
    const sweep = fraction * 360;
    const startAngle = runningAngle;
    const endAngle = runningAngle + sweep;
    runningAngle = endAngle;
    return {
      item,
      fraction,
      startAngle,
      endAngle,
    };
  });

  return (
    <div className="surface-glass-card p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hairline)] pb-3 mb-5">
        <div>
          <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]">
            Spending by Category
          </h3>
          <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
            Category pie chart alongside item totals and share bars
          </p>
        </div>
        <span className="text-xs font-mono-tabular font-semibold text-[var(--ink-secondary)]">
          Total: {formatMoney(totalMinor, currency)}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
        {/* Left: Category Pie Chart */}
        <div className="md:col-span-5 rounded-lg flex flex-col items-center gap-3 border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
          <svg
            viewBox="0 0 220 220"
            className="w-40 h-40 sm:w-52 sm:h-52 shrink-0"
            role="img"
            aria-label="Category-wise spending pie chart"
          >
            {slices.length === 1 ? (
              <circle
                cx={cx}
                cy={cy}
                r={radius}
                fill={CATEGORY_TONE_VARS[slices[0].item.category]}
                stroke="var(--bg-canvas)"
                strokeWidth="2"
                onClick={() => setSelectedCategory(slices[0].item.category)}
                className="cursor-pointer"
              />
            ) : (
              slices.map(({ item, startAngle, endAngle }) => {
                const isActive = activeItem?.category === item.category;
                const d = buildPieSlicePath(cx, cy, radius, startAngle, endAngle);
                return (
                  <path
                    key={item.category}
                    d={d}
                    fill={CATEGORY_TONE_VARS[item.category]}
                    fillOpacity={selectedCategory && !isActive ? 0.42 : 1}
                    stroke="var(--bg-canvas)"
                    strokeWidth={isActive ? '2.5' : '1.5'}
                    onMouseEnter={() => setSelectedCategory(item.category)}
                    onClick={() =>
                      setSelectedCategory((prev) =>
                        prev === item.category ? null : item.category
                      )
                    }
                    className="cursor-pointer transition-opacity duration-150"
                  />
                );
              })
            )}
          </svg>

          {/* Active / Top Slice Readout */}
          <div className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-2 font-semibold text-[var(--ink-primary)] min-w-0">
              <span
                className="w-2.5 h-2.5 rounded-sm shrink-0 inline-block"
                style={{ backgroundColor: CATEGORY_TONE_VARS[activeItem.category] }}
              />
              <span className="truncate">{activeItem.label}</span>
            </span>
            <span className="font-mono-tabular font-semibold text-[var(--ink-primary)] shrink-0">
              {formatMoney(activeItem.amountMinor, currency)} ({activeItem.percentage}%)
            </span>
          </div>

          {/* Compact Color Legend */}
          <div className="w-full flex flex-wrap justify-center gap-1.5 text-[11px]">
            {nonZero.map((item) => {
              const isSelected = selectedCategory === item.category;
              return (
                <button
                  key={item.category}
                  type="button"
                  onClick={() =>
                    setSelectedCategory((prev) =>
                      prev === item.category ? null : item.category
                    )
                  }
                  className={`rounded-md inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[32px] transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--bg-subtle)] font-semibold text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)]'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0 inline-block"
                    style={{ backgroundColor: CATEGORY_TONE_VARS[item.category] }}
                  />
                  <span>{item.label.split(' & ')[0]}</span>
                  <span className="font-mono-tabular">{item.percentage}%</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Horizontal Bar Breakdown */}
        <div className="md:col-span-7 space-y-3">
          {nonZero.map((item) => {
            const widthPct = Math.max(4, Math.round((item.amountMinor / maxMinor) * 100));
            const isHighlighted = selectedCategory === item.category;
            return (
              <div
                key={item.category}
                onMouseEnter={() => setSelectedCategory(item.category)}
                onMouseLeave={() => setSelectedCategory(null)}
                onClick={() =>
                  setSelectedCategory((prev) =>
                    prev === item.category ? null : item.category
                  )
                }
                className={`rounded-md space-y-1.5 p-2 transition-colors duration-150 cursor-pointer ${
                  isHighlighted ? 'bg-[var(--bg-canvas)]' : 'hover:bg-[var(--bg-canvas)]/60'
                }`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-sm">
                  <span className="inline-flex items-center gap-2 font-medium text-[var(--ink-primary)]">
                    <span
                      className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: CATEGORY_TONE_VARS[item.category] }}
                    />
                    <span>{item.label}</span>
                    <span className="text-xs text-[var(--ink-secondary)] font-normal">
                      ({item.count} {item.count === 1 ? 'item' : 'items'})
                    </span>
                  </span>
                  <span className="font-mono-tabular text-[var(--ink-primary)] font-semibold">
                    {formatMoney(item.amountMinor, currency)}{' '}
                    <span className="text-xs font-normal text-[var(--ink-secondary)]">({item.percentage}%)</span>
                  </span>
                </div>
                <div className="w-full h-3 rounded-sm overflow-hidden bg-[var(--bg-subtle)] border border-[var(--border-hairline)]">
                  <div
                    className="h-full rounded-sm transition-all duration-200"
                    style={{
                      width: `${widthPct}%`,
                      backgroundColor: CATEGORY_TONE_VARS[item.category],
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function DaySpendingTrendChart({
  days,
  currency,
}: {
  days: DayTrendItem[];
  currency: string;
}) {
  if (days.length === 0) {
    return (
      <div className="surface-glass-card p-4 sm:p-6">
        <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]">
          Daily Spending Trend
        </h3>
        <p className="mt-2 text-sm text-[var(--ink-secondary)]">
          No daily spend recorded yet.
        </p>
      </div>
    );
  }

  const maxAmount = Math.max(1, ...days.map((d) => d.amountMinor));
  const chartW = Math.max(330, days.length * 54);
  const chartH = 190;
  const padLeft = 14;
  const padRight = 14;
  const padTop = 26;
  const padBottom = 42;
  const plotW = chartW - padLeft - padRight;
  const plotH = chartH - padTop - padBottom;
  const colW = Math.min(34, Math.max(14, Math.floor(plotW / days.length) - 12));
  const slotW = plotW / days.length;

  return (
    <div className="surface-glass-card p-4 sm:p-6">
      <div className="flex items-baseline justify-between border-b border-[var(--border-hairline)] pb-3 mb-4">
        <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]">
          Daily Spending Trend
        </h3>
        <span className="text-xs font-mono-tabular text-[var(--ink-secondary)]">
          {days.length} trip days
        </span>
      </div>
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${chartW} ${chartH}`}
          className="w-full h-44 sm:h-48 min-w-[300px]"
          role="img"
          aria-label="Day-wise spending bar chart"
        >
          <line
            x1={padLeft}
            y1={padTop + plotH}
            x2={chartW - padRight}
            y2={padTop + plotH}
            stroke="var(--border-strong)"
            strokeWidth="1"
          />
          <line
            x1={padLeft}
            y1={padTop + plotH / 2}
            x2={chartW - padRight}
            y2={padTop + plotH / 2}
            stroke="var(--border-hairline)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {days.map((d, idx) => {
            const barH =
              d.amountMinor > 0 ? Math.max(4, Math.round((d.amountMinor / maxAmount) * plotH)) : 0;
            const x = padLeft + idx * slotW + (slotW - colW) / 2;
            const y = padTop + plotH - barH;
            const isPeak = d.amountMinor > 0 && d.amountMinor === maxAmount;
            const barFill = isPeak
              ? 'var(--warning-ink)'
              : idx % 2 === 0
                ? 'var(--accent-bg)'
                : 'var(--cobalt-ink)';

            return (
              <g key={d.date}>
                {d.amountMinor > 0 && (
                  <>
                    <rect
                      x={x}
                      y={y}
                      width={colW}
                      height={barH}
                      rx={2}
                      fill={barFill}
                    />
                    <text
                      x={x + colW / 2}
                      y={y - 6}
                      textAnchor="middle"
                      fill="var(--ink-primary)"
                      fontSize="9.5"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {formatMoney(d.amountMinor, currency)}
                    </text>
                  </>
                )}
                <text
                  x={x + colW / 2}
                  y={padTop + plotH + 15}
                  textAnchor="middle"
                  fill="var(--ink-primary)"
                  fontSize="10"
                  fontWeight="600"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  Day {d.dayNumber}
                </text>
                <text
                  x={x + colW / 2}
                  y={padTop + plotH + 28}
                  textAnchor="middle"
                  fill="var(--ink-secondary)"
                  fontSize="9"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {d.date.slice(5)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function PaidVsConsumedChart({
  summaries,
  currency,
}: {
  summaries: MemberFinancialSummary[];
  currency: string;
}) {
  const maxVal = Math.max(
    1,
    ...summaries.flatMap((s) => [s.totalPaidMinor, s.totalConsumedMinor])
  );

  return (
    <div className="surface-glass-card p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[var(--border-hairline)] pb-3 mb-4">
        <h3 className="font-display text-lg font-bold tracking-tight text-[var(--ink-primary)]">
          Who Paid vs. Actual Share Consumed
        </h3>
        <div className="flex items-center gap-4 text-xs text-[var(--ink-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-sm bg-[var(--accent-bg)]" />
            Paid Upfront
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-sm bg-[var(--chart-bar-secondary)]" />
            Actual Share
          </span>
        </div>
      </div>

      <div className="space-y-4">
        {summaries.map((m, idx) => {
          const paidPct = Math.round((m.totalPaidMinor / maxVal) * 100);
          const consumedPct = Math.round((m.totalConsumedMinor / maxVal) * 100);
          const netPositive = m.netBalanceMinor > 0;
          const netZero = m.netBalanceMinor === 0;
          const accent = getMemberAccent(idx);

          return (
            <div key={m.memberId} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="inline-flex items-center gap-2 font-semibold text-[var(--ink-primary)]">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: accent.solidBg }}
                  />
                  {m.name}
                  <span className="text-xs font-normal text-[var(--ink-secondary)]">
                    {m.status === 'left' ? '(Left early)' : ''}
                  </span>
                </span>
                <span
                  className={`font-mono-tabular text-xs font-semibold ${
                    netZero
                      ? 'text-[var(--ink-secondary)]'
                      : netPositive
                        ? 'text-[var(--accent-ink)]'
                        : 'text-[var(--danger-ink)]'
                  }`}
                >
                  {netZero
                    ? 'All settled (0)'
                    : netPositive
                      ? `Gets back ${formatMoney(m.netBalanceMinor, currency)}`
                      : `Owes ${formatMoney(Math.abs(m.netBalanceMinor), currency)}`}
                </span>
              </div>

              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="w-11 sm:w-16 text-[11px] font-mono-tabular text-[var(--ink-secondary)] shrink-0">Paid</span>
                  <div className="flex-1 h-2.5 rounded-sm overflow-hidden bg-[var(--bg-subtle)]">
                    <div
                      className="h-full rounded-sm bg-[var(--accent-bg)] transition-all duration-200"
                      style={{ width: `${Math.max(paidPct, m.totalPaidMinor > 0 ? 2 : 0)}%` }}
                    />
                  </div>
                  <span className="w-16 sm:w-24 text-right text-[11px] sm:text-xs font-mono-tabular text-[var(--ink-primary)] shrink-0">
                    {formatMoney(m.totalPaidMinor, currency)}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="w-11 sm:w-16 text-[11px] font-mono-tabular text-[var(--ink-secondary)] shrink-0">Share</span>
                  <div className="flex-1 h-2.5 rounded-sm overflow-hidden bg-[var(--bg-subtle)]">
                    <div
                      className="h-full rounded-sm bg-[var(--chart-bar-secondary)] transition-all duration-200"
                      style={{ width: `${Math.max(consumedPct, m.totalConsumedMinor > 0 ? 2 : 0)}%` }}
                    />
                  </div>
                  <span className="w-16 sm:w-24 text-right text-[11px] sm:text-xs font-mono-tabular text-[var(--ink-primary)] shrink-0">
                    {formatMoney(m.totalConsumedMinor, currency)}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

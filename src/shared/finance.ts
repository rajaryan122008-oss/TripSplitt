import type {
  ExpenseCategory,
  ExpenseSplit,
  TripExpense,
  TripMember,
} from './types.ts';

export const MAX_AMOUNT_MAJOR = 1_000_000_000; // 1 billion major units
export const MAX_AMOUNT_MINOR = 100_000_000_000; // 1 billion 2-decimal major units safely inside Number.MAX_SAFE_INTEGER

/**
 * Exact minimum-transfer settlement uses bitmask dynamic programming up to this
 * many non-zero participants (after removing exact opposite-balance pairs).
 * Groups larger than this bound deterministically fall back to largest-to-largest greedy.
 */
export const EXACT_SETTLEMENT_MAX_PARTICIPANTS = 14;

export interface CurrencyMeta {
  symbol: string;
  label: string;
  decimals: number;
}

export const CURRENCY_META: Record<string, CurrencyMeta> = {
  INR: { symbol: '₹', label: 'INR (₹)', decimals: 2 },
  USD: { symbol: '$', label: 'USD ($)', decimals: 2 },
  EUR: { symbol: '€', label: 'EUR (€)', decimals: 2 },
  GBP: { symbol: '£', label: 'GBP (£)', decimals: 2 },
  JPY: { symbol: '¥', label: 'JPY (¥)', decimals: 0 },
  AUD: { symbol: 'A$', label: 'AUD (A$)', decimals: 2 },
  SGD: { symbol: 'S$', label: 'SGD (S$)', decimals: 2 },
};

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

const THREE_DECIMAL_CURRENCIES = new Set([
  'BHD',
  'IQD',
  'JOD',
  'KWD',
  'LYD',
  'OMR',
  'TND',
]);

export function getCurrencyDecimals(currency = 'INR'): number {
  const code = String(currency || 'INR').trim().toUpperCase();
  if (code in CURRENCY_META) {
    return CURRENCY_META[code].decimals;
  }
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

export function getCurrencyScale(currency = 'INR'): number {
  return 10 ** getCurrencyDecimals(currency);
}

export function getMaxAmountMinor(currency = 'INR'): number {
  return MAX_AMOUNT_MAJOR * getCurrencyScale(currency);
}

export function formatMinorAsDecimalString(amountMinor: number, currency = 'INR'): string {
  const decimals = getCurrencyDecimals(currency);
  const scale = 10 ** decimals;
  if (decimals === 0) {
    return String(Math.round(amountMinor));
  }
  return (amountMinor / scale).toFixed(decimals);
}

export function isValidCurrencyCode(code: string): boolean {
  const clean = code.trim().toUpperCase();
  return clean in CURRENCY_META || /^[A-Z]{3}$/.test(clean);
}

export const CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  stay: 'Stay & Lodging',
  food: 'Food & Dining',
  transport: 'Transport & Fuel',
  activities: 'Activities & Entry',
  shopping: 'Shopping & Supplies',
  other: 'Other',
};

export const TRAVEL_MODE_LABELS: Record<string, string> = {
  car_cab: 'Car / Cab',
  bus: 'Bus',
  train: 'Train',
  flight: 'Flight',
  bike: 'Bike / Two-Wheeler',
  walking: 'Walking',
};

export interface AccentToken {
  ink: string;
  tint: string;
  solidBg: string;
}

export const HERITAGE_ACCENTS: AccentToken[] = [
  { ink: 'var(--accent-ink)', tint: 'var(--accent-tint)', solidBg: 'var(--accent-bg)' },
  { ink: 'var(--warning-ink)', tint: 'var(--warning-tint)', solidBg: 'var(--warning-ink)' },
  { ink: 'var(--cobalt-ink)', tint: 'var(--cobalt-tint)', solidBg: 'var(--cobalt-ink)' },
  { ink: 'var(--sage-ink)', tint: 'var(--sage-tint)', solidBg: 'var(--sage-ink)' },
  { ink: 'var(--danger-ink)', tint: 'var(--danger-tint)', solidBg: 'var(--danger-ink)' },
];

export function getMemberAccent(index: number): AccentToken {
  const safeIndex = Math.abs(index) % HERITAGE_ACCENTS.length;
  return HERITAGE_ACCENTS[safeIndex];
}

export function getMemberInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export const CATEGORY_ACCENTS: Record<ExpenseCategory, { ink: string; tint: string }> = {
  stay: { ink: 'var(--accent-ink)', tint: 'var(--accent-tint)' },
  food: { ink: 'var(--warning-ink)', tint: 'var(--warning-tint)' },
  transport: { ink: 'var(--cobalt-ink)', tint: 'var(--cobalt-tint)' },
  activities: { ink: 'var(--sage-ink)', tint: 'var(--sage-tint)' },
  shopping: { ink: 'var(--danger-ink)', tint: 'var(--danger-tint)' },
  other: { ink: 'var(--ink-secondary)', tint: 'var(--bg-subtle)' },
};

export const TRAVEL_MODE_ACCENTS: Record<string, { ink: string; tint: string }> = {
  train: { ink: 'var(--accent-ink)', tint: 'var(--accent-tint)' },
  car_cab: { ink: 'var(--warning-ink)', tint: 'var(--warning-tint)' },
  bus: { ink: 'var(--cobalt-ink)', tint: 'var(--cobalt-tint)' },
  flight: { ink: 'var(--danger-ink)', tint: 'var(--danger-tint)' },
  bike: { ink: 'var(--sage-ink)', tint: 'var(--sage-tint)' },
  walking: { ink: 'var(--ink-secondary)', tint: 'var(--bg-subtle)' },
};

export function toSafeMailtoHref(email: string, subject?: string, body?: string): string | null {
  const clean = email.trim();
  if (
    !clean ||
    /[?#&/\\\s]/.test(clean) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)
  ) {
    return null;
  }
  const parts: string[] = [];
  if (subject && subject.trim()) {
    parts.push(`subject=${encodeURIComponent(subject.trim())}`);
  }
  if (body && body.trim()) {
    const normalizedBody = body.replace(/\r?\n/g, '\r\n');
    parts.push(`body=${encodeURIComponent(normalizedBody)}`);
  }
  return `mailto:${clean}${parts.length > 0 ? `?${parts.join('&')}` : ''}`;
}

export function toSafeTelHref(phone: string): string | null {
  const clean = phone.trim();
  if (!clean || !/^[0-9+\-().\s]{6,30}$/.test(clean)) return null;
  const stripped = clean.replace(/[^0-9+]/g, '');
  if (stripped.length < 6) return null;
  return `tel:${stripped}`;
}

export function formatMoney(amountMinor: number, currency: string): string {
  const code = String(currency || 'INR').trim().toUpperCase();
  const decimals = getCurrencyDecimals(code);
  const scale = 10 ** decimals;
  const meta = CURRENCY_META[code] || { symbol: `${code} `, label: code, decimals };
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  const abs = Math.abs(amountMinor);
  const major = abs / scale;
  const isWhole = decimals === 0 || abs % scale === 0;
  const formatted = major.toLocaleString(locale, {
    minimumFractionDigits: isWhole ? 0 : decimals,
    maximumFractionDigits: decimals,
  });
  return `${amountMinor < 0 ? '-' : ''}${meta.symbol}${formatted}`;
}

export function formatMoneyExact(amountMinor: number, currency: string): string {
  const code = String(currency || 'INR').trim().toUpperCase();
  const decimals = getCurrencyDecimals(code);
  const scale = 10 ** decimals;
  const meta = CURRENCY_META[code] || { symbol: `${code} `, label: code, decimals };
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  const abs = Math.abs(amountMinor);
  const major = abs / scale;
  const formatted = major.toLocaleString(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${amountMinor < 0 ? '-' : ''}${meta.symbol}${formatted}`;
}

export interface ParsedDateTime {
  year: number;
  month: number;
  day: number;
  dateOnly: string;
  hasTime: boolean;
  hour: number;
  minute: number;
  second: number;
  offsetMinutes: number | null;
  utcMs: number;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;

export function isValidCalendarDate(dateStr: string): boolean {
  const match = String(dateStr || '').trim().match(DATE_ONLY_RE);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Strictly validates real calendar dates (rejecting rollover dates such as 2026-02-30
 * or 2025-02-29), valid 24-hour times (00:00..23:59:59), and optional ISO timezone
 * offsets (Z or +/-HH:mm). Naive date/time inputs are evaluated in UTC wall-clock
 * so comparisons never depend on the host machine's local timezone.
 */
export function parseDateTimeInput(value: string): ParsedDateTime | null {
  const clean = String(value || '').trim();
  if (!clean) return null;
  const match = clean.match(DATE_TIME_RE);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dateOnly = `${match[1]}-${match[2]}-${match[3]}`;
  if (!isValidCalendarDate(dateOnly)) return null;

  const hasTime = match[4] !== undefined;
  const hour = hasTime ? Number(match[4]) : 12;
  const minute = hasTime ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }

  let offsetMinutes: number | null = null;
  if (match[8]) {
    if (match[8] === 'Z') {
      offsetMinutes = 0;
    } else {
      const sign = match[9] === '-' ? -1 : 1;
      const offH = Number(match[10]);
      const offM = Number(match[11]);
      if (offH > 14 || offM > 59 || (offH === 14 && offM > 0)) {
        return null;
      }
      offsetMinutes = sign * (offH * 60 + offM);
    }
  }

  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const utcMs = offsetMinutes !== null ? wallMs - offsetMinutes * 60_000 : wallMs;

  return {
    year,
    month,
    day,
    dateOnly,
    hasTime,
    hour,
    minute,
    second,
    offsetMinutes,
    utcMs,
  };
}

export function isValidDateTimeInput(value: string): boolean {
  return parseDateTimeInput(value) !== null;
}

export function normalizeDateTimeInput(value: string, defaultTime = '12:00'): string | null {
  const clean = String(value || '').trim();
  const parsed = parseDateTimeInput(clean);
  if (!parsed) return null;
  if (!parsed.hasTime) {
    return `${parsed.dateOnly}T${defaultTime}`;
  }
  return clean;
}

export function parseDateToMs(value: string): number {
  const parsed = parseDateTimeInput(value);
  return parsed ? parsed.utcMs : 0;
}

function compareDatePoints(
  a: ParsedDateTime,
  b: ParsedDateTime
): number {
  // When both points specify an explicit timezone offset (e.g. Z or +05:30),
  // compare true UTC instants directly regardless of wall-clock calendar date.
  if (a.offsetMinutes !== null && b.offsetMinutes !== null) {
    return Math.sign(a.utcMs - b.utcMs);
  }

  // If either side is date-only (no time of day), compare by calendar day so
  // same-day date-only entries remain eligible without arbitrary midday cutoffs.
  if (!a.hasTime || !b.hasTime) {
    if (a.dateOnly < b.dateOnly) return -1;
    if (a.dateOnly > b.dateOnly) return 1;
    return 0;
  }

  // Both have times (naive wall-clock, or mixed): compare normalized ms deterministically.
  return Math.sign(a.utcMs - b.utcMs);
}

/**
 * Determines whether a member was active in the trip at the given expense timestamp.
 * Late joiners are excluded from earlier expenses; early leavers are excluded from later expenses.
 * Exact boundary timestamps (expense === joinedAt or expense === leftAt) are treated as eligible.
 */
export function getMemberWindowStatus(
  member: TripMember,
  expenseDate: string
): { eligible: boolean; reason: string | null } {
  const expParsed = parseDateTimeInput(expenseDate);
  const joinParsed = parseDateTimeInput(member.joinedAt);

  if (!expParsed) {
    return { eligible: false, reason: 'Invalid expense date' };
  }

  if (joinParsed) {
    const cmpJoin = compareDatePoints(expParsed, joinParsed);
    if (cmpJoin < 0) {
      const label =
        expParsed.dateOnly === joinParsed.dateOnly && joinParsed.hasTime
          ? member.joinedAt.replace('T', ' ')
          : joinParsed.dateOnly;
      return { eligible: false, reason: `Joined ${label}` };
    }
  }

  if (member.leftAt) {
    const leftParsed = parseDateTimeInput(member.leftAt);
    if (leftParsed) {
      const cmpLeft = compareDatePoints(expParsed, leftParsed);
      if (cmpLeft > 0) {
        const label =
          expParsed.dateOnly === leftParsed.dateOnly && leftParsed.hasTime
            ? member.leftAt.replace('T', ' ')
            : leftParsed.dateOnly;
        return { eligible: false, reason: `Left ${label}` };
      }
    }
  } else if (member.status === 'left') {
    return { eligible: false, reason: 'Marked left / inactive' };
  }

  return { eligible: true, reason: null };
}

/**
 * Parses a decimal currency string (e.g. "100.00", "1.005", or "1250" for JPY)
 * into integer minor units using currency-specific decimal precision and exact
 * decimal digit shifting (half-up on the next fractional digit) so IEEE-754
 * floating-point multiplication errors never drop or add a minor unit.
 */
export function parseMajorToMinor(value: string | number, currency = 'INR'): number {
  const decimals = getCurrencyDecimals(currency);
  const scale = 10 ** decimals;
  const maxMinor = getMaxAmountMinor(currency);

  const raw = String(value ?? '').trim().replace(/,/g, '');
  if (!raw || raw.startsWith('-')) return 0;

  const match = raw.match(/^(\d+)(?:\.(\d*))?$/);
  if (!match) {
    const fallback = Number(raw);
    if (!Number.isFinite(fallback) || fallback <= 0 || fallback > MAX_AMOUNT_MAJOR) return 0;
    const rounded = Math.round(fallback * scale);
    return Number.isSafeInteger(rounded) && rounded > 0 && rounded <= maxMinor ? rounded : 0;
  }

  const whole = Number(match[1]);
  if (!Number.isSafeInteger(whole) || whole > MAX_AMOUNT_MAJOR) return 0;

  const frac = match[2] || '';
  let fracMinor = 0;
  for (let i = 0; i < decimals; i += 1) {
    fracMinor = fracMinor * 10 + Number(frac[i] || '0');
  }
  const roundDigit = Number(frac[decimals] || '0');
  let minor = whole * scale + fracMinor;
  if (roundDigit >= 5) minor += 1;
  return Number.isSafeInteger(minor) && minor > 0 && minor <= maxMinor ? minor : 0;
}

/**
 * Splits an integer amount in minor units across memberIds so that:
 * sum(splits) === amountMinor ALWAYS holds with zero rounding loss.
 */
export function computeEqualSplits(
  amountMinor: number,
  memberIds: string[]
): ExpenseSplit[] {
  if (memberIds.length === 0) return [];
  const uniqueIds = Array.from(new Set(memberIds)).sort();
  const n = uniqueIds.length;
  const base = Math.floor(amountMinor / n);
  const remainder = amountMinor - base * n;

  return uniqueIds.map((memberId, index) => ({
    memberId,
    amountMinor: base + (index < remainder ? 1 : 0),
  }));
}

export interface MemberFinancialSummary {
  memberId: string;
  name: string;
  role: TripMember['role'];
  status: TripMember['status'];
  totalPaidMinor: number;
  totalConsumedMinor: number;
  netBalanceMinor: number; // positive => owed money; negative => owes money
  expenseCountPaid: number;
  expenseCountParticipated: number;
}

export interface SettlementTransfer {
  fromMemberId: string;
  fromName: string;
  toMemberId: string;
  toName: string;
  amountMinor: number;
}

export interface CategoryBreakdownItem {
  category: ExpenseCategory;
  label: string;
  amountMinor: number;
  percentage: number;
  count: number;
}

export interface DayTrendItem {
  date: string;
  dayNumber: number;
  amountMinor: number;
  count: number;
}

export interface TripAnalytics {
  totalTripMinor: number;
  /**
   * Average spend per currently active member (members with status === 'active').
   * Returns 0 when activeMemberCount === 0 (e.g. if all members have left).
   */
  averagePerActiveMemberMinor: number;
  /**
   * Average spend across all trip members (including members who left early).
   * Returns 0 when there are no members.
   */
  averagePerMemberMinor: number;
  activeMemberCount: number;
  memberSummaries: MemberFinancialSummary[];
  simplifiedSettlements: SettlementTransfer[];
  rawPairwiseTransferCount: number;
  categoryBreakdown: CategoryBreakdownItem[];
  dayTrend: DayTrendItem[];
}

export function computeTripAnalytics(
  members: TripMember[],
  expenses: TripExpense[],
  tripStartDate: string,
  tripEndDate: string
): TripAnalytics {
  const paidMap = new Map<string, number>();
  const consumedMap = new Map<string, number>();
  const paidCountMap = new Map<string, number>();
  const partCountMap = new Map<string, number>();

  for (const m of members) {
    paidMap.set(m.id, 0);
    consumedMap.set(m.id, 0);
    paidCountMap.set(m.id, 0);
    partCountMap.set(m.id, 0);
  }

  let totalTripMinor = 0;

  // Track raw pairwise directional IOUs (debtor -> creditor) before simplification
  const rawPairMap = new Map<string, number>();

  const categoryTotals = new Map<ExpenseCategory, { amount: number; count: number }>([
    ['stay', { amount: 0, count: 0 }],
    ['food', { amount: 0, count: 0 }],
    ['transport', { amount: 0, count: 0 }],
    ['activities', { amount: 0, count: 0 }],
    ['shopping', { amount: 0, count: 0 }],
    ['other', { amount: 0, count: 0 }],
  ]);

  const dayTotals = new Map<string, { amount: number; count: number }>();

  for (const exp of expenses) {
    totalTripMinor += exp.amountMinor;

    paidMap.set(exp.paidByMemberId, (paidMap.get(exp.paidByMemberId) || 0) + exp.amountMinor);
    paidCountMap.set(exp.paidByMemberId, (paidCountMap.get(exp.paidByMemberId) || 0) + 1);

    for (const sp of exp.splits) {
      consumedMap.set(sp.memberId, (consumedMap.get(sp.memberId) || 0) + sp.amountMinor);
      partCountMap.set(sp.memberId, (partCountMap.get(sp.memberId) || 0) + 1);

      // Same person pays & is in split -> their own share is NOT counted as owed to themselves
      if (sp.memberId !== exp.paidByMemberId && sp.amountMinor > 0) {
        const key = `${sp.memberId}->${exp.paidByMemberId}`;
        rawPairMap.set(key, (rawPairMap.get(key) || 0) + sp.amountMinor);
      }
    }

    const catEntry = categoryTotals.get(exp.category) || { amount: 0, count: 0 };
    catEntry.amount += exp.amountMinor;
    catEntry.count += 1;
    categoryTotals.set(exp.category, catEntry);

    const parsedExp = parseDateTimeInput(exp.expenseDate);
    const dayKey = parsedExp ? parsedExp.dateOnly : exp.expenseDate.slice(0, 10);
    const dayEntry = dayTotals.get(dayKey) || { amount: 0, count: 0 };
    dayEntry.amount += exp.amountMinor;
    dayEntry.count += 1;
    dayTotals.set(dayKey, dayEntry);
  }

  const memberSummaries: MemberFinancialSummary[] = members.map((m) => {
    const totalPaidMinor = paidMap.get(m.id) || 0;
    const totalConsumedMinor = consumedMap.get(m.id) || 0;
    return {
      memberId: m.id,
      name: m.name,
      role: m.role,
      status: m.status,
      totalPaidMinor,
      totalConsumedMinor,
      netBalanceMinor: totalPaidMinor - totalConsumedMinor,
      expenseCountPaid: paidCountMap.get(m.id) || 0,
      expenseCountParticipated: partCountMap.get(m.id) || 0,
    };
  });

  // Compute minimized settlement transactions from net balances
  const simplifiedSettlements = simplifyDebts(memberSummaries);

  // Count non-zero raw directional edges (after cancelling mutual A<->B pairs, before 3+ cycle simplification)
  let rawPairwiseTransferCount = 0;
  const seenPairs = new Set<string>();
  for (const [key, amt] of rawPairMap.entries()) {
    if (amt <= 0) continue;
    const [a, b] = key.split('->');
    const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const reverseAmt = rawPairMap.get(`${b}->${a}`) || 0;
    if (amt !== reverseAmt) {
      rawPairwiseTransferCount += 1;
    }
  }

  const categoryBreakdown: CategoryBreakdownItem[] = (
    Object.keys(CATEGORY_LABELS) as ExpenseCategory[]
  ).map((cat) => {
    const item = categoryTotals.get(cat) || { amount: 0, count: 0 };
    return {
      category: cat,
      label: CATEGORY_LABELS[cat],
      amountMinor: item.amount,
      percentage: totalTripMinor > 0 ? Math.round((item.amount / totalTripMinor) * 1000) / 10 : 0,
      count: item.count,
    };
  });

  // Build continuous day-wise trend from tripStartDate to tripEndDate (plus any out-of-range expense days)
  const allDates = new Set<string>(dayTotals.keys());
  if (
    isValidCalendarDate(tripStartDate) &&
    isValidCalendarDate(tripEndDate) &&
    tripStartDate <= tripEndDate
  ) {
    const cur = new Date(`${tripStartDate}T12:00:00Z`);
    const end = new Date(`${tripEndDate}T12:00:00Z`);
    let guard = 0;
    while (cur <= end && guard < 90) {
      allDates.add(cur.toISOString().slice(0, 10));
      cur.setUTCDate(cur.getUTCDate() + 1);
      guard += 1;
    }
  }

  const sortedDates = Array.from(allDates).sort();
  const baseStartDate = isValidCalendarDate(tripStartDate)
    ? tripStartDate
    : sortedDates[0] || '2026-01-01';
  const startMs = Date.parse(`${baseStartDate}T12:00:00Z`);
  const dayTrend: DayTrendItem[] = sortedDates.map((date) => {
    const dMs = Date.parse(`${date}T12:00:00Z`);
    const diffDays = Number.isFinite(dMs) && Number.isFinite(startMs)
      ? Math.round((dMs - startMs) / (1000 * 60 * 60 * 24)) + 1
      : 1;
    const entry = dayTotals.get(date) || { amount: 0, count: 0 };
    return {
      date,
      dayNumber: diffDays,
      amountMinor: entry.amount,
      count: entry.count,
    };
  });

  const activeMemberCount = members.filter((m) => m.status === 'active').length;
  const averagePerActiveMemberMinor =
    activeMemberCount > 0 ? Math.round(totalTripMinor / activeMemberCount) : 0;
  const averagePerMemberMinor =
    members.length > 0 ? Math.round(totalTripMinor / members.length) : 0;

  return {
    totalTripMinor,
    averagePerActiveMemberMinor,
    averagePerMemberMinor,
    activeMemberCount,
    memberSummaries,
    simplifiedSettlements,
    rawPairwiseTransferCount,
    categoryBreakdown,
    dayTrend,
  };
}

interface BalanceNode {
  id: string;
  name: string;
  net: number; // positive => creditor, negative => debtor
}

function settleGroupGreedy(nodes: BalanceNode[]): SettlementTransfer[] {
  const creditors = nodes
    .filter((n) => n.net > 0)
    .map((n) => ({ id: n.id, name: n.name, amount: n.net }))
    .sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));

  const debtors = nodes
    .filter((n) => n.net < 0)
    .map((n) => ({ id: n.id, name: n.name, amount: -n.net }))
    .sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));

  const transfers: SettlementTransfer[] = [];
  let cIdx = 0;
  let dIdx = 0;
  while (cIdx < creditors.length && dIdx < debtors.length) {
    const c = creditors[cIdx];
    const d = debtors[dIdx];
    const amt = Math.min(c.amount, d.amount);
    if (amt > 0) {
      transfers.push({
        fromMemberId: d.id,
        fromName: d.name,
        toMemberId: c.id,
        toName: c.name,
        amountMinor: amt,
      });
      c.amount -= amt;
      d.amount -= amt;
    }
    if (c.amount === 0) cIdx += 1;
    if (d.amount === 0) dIdx += 1;
  }
  return transfers;
}

/**
 * Deterministic minimum-transfer debt simplification:
 * 1. Exact opposite-balance pair matching (always optimal: every (+x, -x) pair forms
 *    a minimal zero-sum subset of size 2 that settles in 1 transfer).
 * 2. For up to EXACT_SETTLEMENT_MAX_PARTICIPANTS (14) remaining non-zero balances,
 *    exact bitmask DP finds the maximum partition into disjoint non-empty zero-sum
 *    subsets, yielding the provably minimum transfer count (k - maxSubsets).
 *    For example, debtors [6, 4] and creditors [3, 3, 2, 2] partition into
 *    {6 -> 3, 3} and {4 -> 2, 2} (4 transfers instead of greedy's 5).
 * 3. For groups exceeding EXACT_SETTLEMENT_MAX_PARTICIPANTS after pair reduction,
 *    falls back deterministically to largest-debtor to largest-creditor matching.
 *
 * Guarantees conservation of money, cancels circular debts, and produces stable output.
 */
export function simplifyDebts(
  summaries: MemberFinancialSummary[]
): SettlementTransfer[] {
  const creditors = summaries
    .filter((s) => s.netBalanceMinor > 0)
    .map((s) => ({ id: s.memberId, name: s.name, amount: s.netBalanceMinor }))
    .sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));

  const debtors = summaries
    .filter((s) => s.netBalanceMinor < 0)
    .map((s) => ({ id: s.memberId, name: s.name, amount: -s.netBalanceMinor }))
    .sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));

  const transfers: SettlementTransfer[] = [];

  // Pass 1: Exact equal opposite-balance pairs (optimal reduction)
  for (const d of debtors) {
    if (d.amount === 0) continue;
    const exactCreditor = creditors.find((c) => c.amount === d.amount && c.amount > 0);
    if (exactCreditor) {
      transfers.push({
        fromMemberId: d.id,
        fromName: d.name,
        toMemberId: exactCreditor.id,
        toName: exactCreditor.name,
        amountMinor: d.amount,
      });
      d.amount = 0;
      exactCreditor.amount = 0;
    }
  }

  const remaining: BalanceNode[] = [
    ...debtors.filter((d) => d.amount > 0).map((d) => ({ id: d.id, name: d.name, net: -d.amount })),
    ...creditors.filter((c) => c.amount > 0).map((c) => ({ id: c.id, name: c.name, net: c.amount })),
  ].sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.id.localeCompare(b.id));

  const m = remaining.length;
  if (m === 0) {
    return transfers;
  }

  const totalNet = remaining.reduce((acc, node) => acc + node.net, 0);

  // Pass 2: Exact minimum-transfer bitmask DP for typical trip sizes (m <= 14)
  if (totalNet === 0 && m <= EXACT_SETTLEMENT_MAX_PARTICIPANTS) {
    const totalMasks = 1 << m;
    const subsetSum = new Float64Array(totalMasks);
    for (let mask = 1; mask < totalMasks; mask += 1) {
      const lsb = mask & -mask;
      const bitIndex = Math.clz32(lsb) ^ 31;
      subsetSum[mask] = subsetSum[mask ^ lsb] + remaining[bitIndex].net;
    }

    const dp = new Int32Array(totalMasks);
    const choice = new Int32Array(totalMasks);

    for (let mask = 1; mask < totalMasks; mask += 1) {
      if (subsetSum[mask] !== 0) continue;
      dp[mask] = 1;
      choice[mask] = mask;

      const lsb = mask & -mask;
      for (let sub = (mask - 1) & mask; sub > 0; sub = (sub - 1) & mask) {
        if ((sub & lsb) === 0) continue;
        if (subsetSum[sub] !== 0) continue;
        const candidate = dp[sub] + dp[mask ^ sub];
        if (candidate > dp[mask]) {
          dp[mask] = candidate;
          choice[mask] = sub;
        }
      }
    }

    const groupMasks: number[] = [];
    const decompose = (mask: number) => {
      if (mask === 0) return;
      const split = choice[mask];
      if (split === 0 || split === mask) {
        groupMasks.push(mask);
        return;
      }
      decompose(split);
      decompose(mask ^ split);
    };
    decompose(totalMasks - 1);

    for (const gMask of groupMasks) {
      const groupNodes: BalanceNode[] = [];
      for (let i = 0; i < m; i += 1) {
        if ((gMask & (1 << i)) !== 0) {
          groupNodes.push(remaining[i]);
        }
      }
      transfers.push(...settleGroupGreedy(groupNodes));
    }

    return transfers.sort(
      (a, b) =>
        b.amountMinor - a.amountMinor ||
        a.fromMemberId.localeCompare(b.fromMemberId) ||
        a.toMemberId.localeCompare(b.toMemberId)
    );
  }

  // Pass 3: Deterministic greedy fallback when remaining participants > 14 (or unbalanced input)
  transfers.push(...settleGroupGreedy(remaining));
  return transfers.sort(
    (a, b) =>
      b.amountMinor - a.amountMinor ||
      a.fromMemberId.localeCompare(b.fromMemberId) ||
      a.toMemberId.localeCompare(b.toMemberId)
  );
}

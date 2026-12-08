import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CATEGORY_ACCENTS,
  CATEGORY_LABELS,
  CURRENCY_META,
  computeEqualSplits,
  formatMinorAsDecimalString,
  formatMoney,
  formatMoneyExact,
  getCurrencyDecimals,
  getMemberAccent,
  getMemberInitials,
  getMemberWindowStatus,
  parseMajorToMinor,
  type MemberFinancialSummary,
  type TripAnalytics,
} from '../shared/finance.ts';
import type {
  ExpenseCategory,
  SettlementPaymentRecord,
  SplitType,
  Trip,
  TripExpense,
  TripMember,
  TripStop,
} from '../shared/types.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import {
  ArrowUpDownIcon,
  CalendarIcon,
  CategoryIcon,
  CheckIcon,
  CloseIcon,
  EditIcon,
  PlusIcon,
  ReceiptIcon,
  ScaleIcon,
  SearchIcon,
  TrashIcon,
  UsersIcon,
  WalletIcon,
} from './Icons.tsx';
import { MemberLeaveModal } from './MemberLeaveModal.tsx';

const CATEGORIES: ExpenseCategory[] = [
  'food',
  'transport',
  'stay',
  'activities',
  'shopping',
  'other',
];

type ExpenseSortKey = 'newest' | 'oldest' | 'highest' | 'lowest' | 'category';

export interface ExpenseSubmitPayload {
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

interface ExpensesTabProps {
  trip: Trip;
  stops?: TripStop[];
  members: TripMember[];
  expenses: TripExpense[];
  memberSummaries: MemberFinancialSummary[];
  analytics?: TripAnalytics;
  settlementRecords?: SettlementPaymentRecord[];
  actingMember: TripMember | null;
  showForm: boolean;
  setShowForm: (open: boolean) => void;
  formFocusTick?: number;
  pendingExpenseIds?: string[];
  onUpdateMember?: (
    memberId: string,
    payload: {
      status?: 'active' | 'left';
      leftAt?: string;
      recalculateLaterExpenses?: boolean;
    }
  ) => Promise<boolean>;
  onCreateExpense: (payload: ExpenseSubmitPayload) => Promise<boolean>;
  onUpdateExpense: (
    expenseId: string,
    expectedUpdatedAt: string,
    payload: ExpenseSubmitPayload
  ) => Promise<boolean>;
  onDeleteExpense: (expenseId: string, expectedUpdatedAt?: string) => Promise<boolean>;
}

function ExpenseEditorForm({
  mode,
  trip,
  members,
  actingMember,
  initialExpense,
  focusTick = 0,
  scrollIntoViewOnMount = false,
  onSave,
  onCancel,
  onDelete,
}: {
  mode: 'create' | 'edit';
  trip: Trip;
  members: TripMember[];
  actingMember: TripMember | null;
  initialExpense?: TripExpense | null;
  focusTick?: number;
  scrollIntoViewOnMount?: boolean;
  onSave: (payload: ExpenseSubmitPayload) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const isAdmin = actingMember?.role === 'admin';
  const defaultDate = initialExpense ? initialExpense.expenseDate : `${trip.endDate}T12:00`;
  const currencySymbol = CURRENCY_META[trip.currency]?.symbol || trip.currency;
  const currencyDecimals = getCurrencyDecimals(trip.currency);
  const amountInputStep =
    currencyDecimals === 0 ? '1' : (1 / 10 ** currencyDecimals).toFixed(currencyDecimals);
  const amountInputMin = amountInputStep;
  const amountInputPlaceholder =
    currencyDecimals === 0 ? '0' : (0).toFixed(currencyDecimals);

  const [title, setTitle] = useState(initialExpense?.title || '');
  const [description, setDescription] = useState(initialExpense?.description || '');
  const [amountInput, setAmountInput] = useState(
    initialExpense ? formatMinorAsDecimalString(initialExpense.amountMinor, trip.currency) : ''
  );
  const [category, setCategory] = useState<ExpenseCategory>(initialExpense?.category || 'food');
  const [expenseDate, setExpenseDate] = useState(defaultDate);
  const [isFixedAdvance, setIsFixedAdvance] = useState(initialExpense?.isFixedAdvance || false);
  const [paidByMemberId, setPaidByMemberId] = useState(
    initialExpense?.paidByMemberId || actingMember?.id || members[0]?.id || ''
  );
  const [splitType, setSplitType] = useState<SplitType>(initialExpense?.splitType || 'equal');

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (initialExpense) return initialExpense.splits.map((s) => s.memberId);
    return members
      .filter((m) => getMemberWindowStatus(m, defaultDate).eligible)
      .map((m) => m.id);
  });
  const [overrideIds, setOverrideIds] = useState<string[]>(
    () => initialExpense?.includedOverrideIds || []
  );
  const [exactInputs, setExactInputs] = useState<Record<string, string>>(() => {
    if (!initialExpense) return {};
    const map: Record<string, string> = {};
    for (const sp of initialExpense.splits) {
      map[sp.memberId] = formatMinorAsDecimalString(sp.amountMinor, trip.currency);
    }
    return map;
  });

  const [selectionPreset, setSelectionPreset] = useState<'active' | 'all' | 'clear' | 'custom'>(
    () => {
      const initialIds = initialExpense
        ? initialExpense.splits.map((s) => s.memberId)
        : members
            .filter((m) => getMemberWindowStatus(m, defaultDate).eligible)
            .map((m) => m.id);
      const eligible = members
        .filter((m) => getMemberWindowStatus(m, defaultDate).eligible)
        .map((m) => m.id);
      if (initialIds.length === 0) return 'clear';
      if (
        initialIds.length === eligible.length &&
        eligible.every((id) => initialIds.includes(id))
      ) {
        return 'active';
      }
      if (
        initialIds.length === members.length &&
        members.every((m) => initialIds.includes(m.id))
      ) {
        return 'all';
      }
      return 'custom';
    }
  );

  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const memberMap = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const formRef = useRef<HTMLFormElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const prevFocusTickRef = useRef(focusTick);

  useEffect(() => {
    window.requestAnimationFrame(() => {
      if (scrollIntoViewOnMount) {
        formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      window.setTimeout(() => {
        titleInputRef.current?.focus({ preventScroll: true });
      }, 30);
    });
  }, [scrollIntoViewOnMount]);

  useEffect(() => {
    if (mode === 'create' && focusTick > 0 && focusTick !== prevFocusTickRef.current) {
      prevFocusTickRef.current = focusTick;
      const freshDate = `${trip.endDate}T12:00`;
      const eligibleIds = members
        .filter((m) => getMemberWindowStatus(m, freshDate).eligible)
        .map((m) => m.id);
      setTitle('');
      setDescription('');
      setAmountInput('');
      setCategory('food');
      setExpenseDate(freshDate);
      setIsFixedAdvance(false);
      setPaidByMemberId(actingMember?.id || members[0]?.id || '');
      setSplitType('equal');
      setSelectedIds(eligibleIds);
      setOverrideIds([]);
      setExactInputs({});
      setSelectionPreset(eligibleIds.length > 0 ? 'active' : 'clear');
      setSelectionNotice(null);
      setFormError(null);
      window.requestAnimationFrame(() => {
        formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        window.setTimeout(() => {
          titleInputRef.current?.focus({ preventScroll: true });
        }, 30);
      });
    }
  }, [mode, focusTick, trip.endDate, members, actingMember?.id]);

  const eligibleMembersOnDate = useMemo(
    () => members.filter((m) => getMemberWindowStatus(m, expenseDate).eligible),
    [members, expenseDate]
  );

  const eligibleIdsOnDate = useMemo(
    () => eligibleMembersOnDate.map((m) => m.id),
    [eligibleMembersOnDate]
  );

  const outOfWindowMembersOnDate = useMemo(
    () => members.filter((m) => !getMemberWindowStatus(m, expenseDate).eligible),
    [members, expenseDate]
  );

  const isActiveOnlySelected =
    eligibleIdsOnDate.length > 0 &&
    selectedIds.length === eligibleIdsOnDate.length &&
    eligibleIdsOnDate.every((id) => selectedIds.includes(id));

  const selectableAllIds = useMemo(
    () => (isAdmin ? members.map((m) => m.id) : eligibleIdsOnDate),
    [isAdmin, members, eligibleIdsOnDate]
  );

  const isAllSelectableSelected =
    selectableAllIds.length > 0 &&
    selectedIds.length === selectableAllIds.length &&
    selectableAllIds.every((id) => selectedIds.includes(id));

  const handleDateChange = (nextDate: string) => {
    setExpenseDate(nextDate);
    setSelectionNotice(null);
    if (mode === 'create') {
      const eligibleIds = members
        .filter((m) => getMemberWindowStatus(m, nextDate).eligible)
        .map((m) => m.id);
      setSelectedIds(eligibleIds);
      setOverrideIds([]);
      setSelectionPreset(eligibleIds.length > 0 ? 'active' : 'clear');
      return;
    }

    if (!isAdmin) {
      const kept = selectedIds.filter((id) => {
        const m = memberMap.get(id);
        return m ? getMemberWindowStatus(m, nextDate).eligible : false;
      });
      setSelectedIds(kept);
      setOverrideIds([]);
      const nextEligible = members
        .filter((m) => getMemberWindowStatus(m, nextDate).eligible)
        .map((m) => m.id);
      if (kept.length === 0) {
        setSelectionPreset('clear');
      } else if (
        kept.length === nextEligible.length &&
        nextEligible.every((id) => kept.includes(id))
      ) {
        setSelectionPreset('active');
      } else {
        setSelectionPreset('custom');
      }
    } else {
      const nextOverrides = selectedIds.filter((id) => {
        const m = memberMap.get(id);
        return m ? !getMemberWindowStatus(m, nextDate).eligible : false;
      });
      setOverrideIds(nextOverrides);
    }
  };

  const selectAllEligible = () => {
    setSelectedIds(eligibleIdsOnDate);
    setOverrideIds([]);
    setSelectionPreset('active');
    if (outOfWindowMembersOnDate.length > 0) {
      const excludedNames = outOfWindowMembersOnDate.map((m) => m.name).join(', ');
      setSelectionNotice(
        `Selected ${eligibleIdsOnDate.length} active member(s) on this date (excluded: ${excludedNames}).`
      );
    } else {
      setSelectionNotice(
        `All ${eligibleIdsOnDate.length} members are active on this date and selected.`
      );
    }
  };

  const selectAllIncludingOverrides = () => {
    const outIds = isAdmin ? outOfWindowMembersOnDate.map((m) => m.id) : [];
    setSelectedIds(selectableAllIds);
    setOverrideIds(outIds);
    setSelectionPreset('all');
    if (isAdmin && outIds.length > 0) {
      const overrideNames = outOfWindowMembersOnDate.map((m) => m.name).join(', ');
      setSelectionNotice(
        `Selected all ${selectableAllIds.length} members (Admin override applied for ${overrideNames}).`
      );
    } else if (!isAdmin && outOfWindowMembersOnDate.length > 0) {
      setSelectionNotice(
        `Selected all ${selectableAllIds.length} eligible members (only a Trip Admin can override out-of-window members).`
      );
    } else {
      setSelectionNotice(`All ${selectableAllIds.length} members selected.`);
    }
  };

  const clearSelectedParticipants = () => {
    setSelectedIds([]);
    setOverrideIds([]);
    setSelectionPreset('clear');
    setSelectionNotice('Cleared selection. Choose who shares this expense below.');
  };

  const toggleParticipant = (memberId: string, isOutOfWindow: boolean) => {
    if (isOutOfWindow && !isAdmin) return;
    setSelectionNotice(null);
    const exists = selectedIds.includes(memberId);
    const nextIds = exists
      ? selectedIds.filter((id) => id !== memberId)
      : [...selectedIds, memberId];

    setSelectedIds(nextIds);
    if (exists) {
      setOverrideIds((ov) => ov.filter((id) => id !== memberId));
    } else if (isOutOfWindow) {
      setOverrideIds((ov) => (ov.includes(memberId) ? ov : [...ov, memberId]));
    }

    if (nextIds.length === 0) {
      setSelectionPreset('clear');
    } else if (
      nextIds.length === eligibleIdsOnDate.length &&
      eligibleIdsOnDate.every((id) => nextIds.includes(id))
    ) {
      setSelectionPreset('active');
    } else if (
      nextIds.length === selectableAllIds.length &&
      selectableAllIds.every((id) => nextIds.includes(id))
    ) {
      setSelectionPreset('all');
    } else {
      setSelectionPreset('custom');
    }
  };

  const isActivePresetHighlighted = selectionPreset === 'active' && isActiveOnlySelected;
  const isAllPresetHighlighted = selectionPreset === 'all' && isAllSelectableSelected;
  const isClearPresetHighlighted = selectionPreset === 'clear' || selectedIds.length === 0;

  const parsedAmountMinor = parseMajorToMinor(amountInput, trip.currency);

  const previewEqualSplits = useMemo(() => {
    if (splitType !== 'equal' || parsedAmountMinor <= 0 || selectedIds.length === 0) return [];
    return computeEqualSplits(parsedAmountMinor, selectedIds);
  }, [splitType, parsedAmountMinor, selectedIds]);

  const previewEqualSumMinor = useMemo(
    () => previewEqualSplits.reduce((acc, s) => acc + s.amountMinor, 0),
    [previewEqualSplits]
  );

  const exactSumMinor = useMemo(() => {
    return selectedIds.reduce((sum, id) => {
      const val = parseMajorToMinor(exactInputs[id] || '', trip.currency);
      return sum + Math.max(0, val);
    }, 0);
  }, [selectedIds, exactInputs, trip.currency]);

  const fillExactFromEqual = () => {
    if (parsedAmountMinor <= 0 || selectedIds.length === 0) return;
    const equal = computeEqualSplits(parsedAmountMinor, selectedIds);
    const nextMap: Record<string, string> = { ...exactInputs };
    for (const sp of equal) {
      nextMap[sp.memberId] = formatMinorAsDecimalString(sp.amountMinor, trip.currency);
    }
    setExactInputs(nextMap);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!title.trim()) {
      setFormError('Enter an expense title.');
      return;
    }
    if (parsedAmountMinor <= 0) {
      setFormError('Amount must be greater than zero.');
      return;
    }
    if (selectedIds.length === 0) {
      setFormError('Select at least one person for the split.');
      return;
    }

    const activeSelectedIds =
      splitType === 'exact'
        ? selectedIds.filter((id) => parseMajorToMinor(exactInputs[id] || '', trip.currency) > 0)
        : selectedIds;

    if (activeSelectedIds.length === 0) {
      setFormError('Enter positive exact amounts for at least one selected person.');
      return;
    }

    const exactSplits =
      splitType === 'exact'
        ? activeSelectedIds.map((id) => ({
            memberId: id,
            amountMinor: parseMajorToMinor(exactInputs[id] || '', trip.currency),
          }))
        : [];

    if (splitType === 'exact' && exactSumMinor !== parsedAmountMinor) {
      setFormError(
        `Exact split total (${formatMoneyExact(exactSumMinor, trip.currency)}) must match ${formatMoneyExact(parsedAmountMinor, trip.currency)}.`
      );
      return;
    }

    const effectiveOverrides = isAdmin
      ? activeSelectedIds.filter((id) => {
          const m = memberMap.get(id);
          return m ? !getMemberWindowStatus(m, expenseDate).eligible : false;
        })
      : overrideIds.filter((id) => activeSelectedIds.includes(id));

    onSave({
      title: title.trim(),
      description: description.trim(),
      amountMinor: parsedAmountMinor,
      category,
      expenseDate,
      isFixedAdvance,
      paidByMemberId,
      splitType,
      participantIds: activeSelectedIds,
      exactSplits,
      overrideMemberIds: effectiveOverrides,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };

  const activePayerName = memberMap.get(paidByMemberId)?.name || 'Selected payer';

  const inputClass =
    'w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/90 px-3.5 py-2.5 min-h-[42px] text-base sm:text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)] focus:ring-2 focus:ring-[var(--accent-tint)] transition-all';

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
      className={`scroll-mt-20 animate-panel-enter space-y-5 ${
        mode === 'edit'
          ? 'surface-glass-subtle border-[var(--select-blue-ink)]/70 p-4 sm:p-5'
          : 'surface-glass-card border-[var(--accent-ink)]/65 p-5 sm:p-6'
      }`}
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-[var(--accent-tint)] text-[var(--accent-ink)] inline-flex items-center justify-center shrink-0">
            <ReceiptIcon className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-base sm:text-lg font-bold text-[var(--ink-primary)] truncate">
              {mode === 'edit' && initialExpense
                ? `Edit Expense: ${initialExpense.title}`
                : 'Add a Shared Expense'}
            </h3>
            <p className="hidden sm:block text-[11px] font-mono-tabular text-[var(--ink-muted)]">
              Enter to save · Esc to cancel
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-xl p-2 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer shrink-0"
          aria-label={mode === 'edit' ? 'Cancel inline edit' : 'Close expense form'}
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      </div>

      {formError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger-ink)] bg-[var(--danger-tint)] px-3.5 py-2.5 text-xs font-semibold text-[var(--danger-ink)]"
        >
          {formError}
        </div>
      )}

      {/* Primary Inputs: Title + Amount in INR/Currency */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
        <div className="sm:col-span-7">
          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
            Expense Title *
          </label>
          <input
            ref={titleInputRef}
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Jaipur Heritage Hotel or Group Dinner"
            className={inputClass}
          />
        </div>

        <div className="sm:col-span-5">
          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
            Amount in {trip.currency} *
          </label>
          <div className="relative flex items-center">
            <span className="absolute left-3.5 font-mono-tabular text-sm font-bold text-[var(--accent-ink)] pointer-events-none">
              {currencySymbol}
            </span>
            <input
              type="number"
              step={amountInputStep}
              min={amountInputMin}
              required
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder={amountInputPlaceholder}
              className={`${inputClass} pl-10 font-mono-tabular text-base font-bold`}
            />
          </div>
        </div>
      </div>

      {/* Category Selector with Colored Icons */}
      <div>
        <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-2">
          Expense Category *
        </label>
        <div className="grid grid-cols-3 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {CATEGORIES.map((c) => {
            const active = category === c;
            const accent = CATEGORY_ACCENTS[c];
            return (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                aria-pressed={active}
                className={`flex flex-col sm:flex-row items-center justify-center sm:justify-start gap-1.5 sm:gap-2 rounded-xl border px-2 sm:px-3 py-2 min-h-[48px] sm:min-h-[42px] text-[11px] sm:text-xs font-bold transition-all cursor-pointer ${
                  active
                    ? 'shadow-sm'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]/70 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-elevated)]'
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
                <span style={{ color: accent.ink }}>
                  <CategoryIcon category={c} className="w-4 h-4" />
                </span>
                <span className="truncate max-w-full">{CATEGORY_LABELS[c]}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Paid By + Date + Split Type + Description + Fixed */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="min-w-0">
          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
            Paid By *
          </label>
          <select
            value={paidByMemberId}
            onChange={(e) => setPaidByMemberId(e.target.value)}
            className={inputClass}
          >
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} {m.status === 'left' ? '(Left)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-0">
          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
            Expense Date *
          </label>
          <input
            type="datetime-local"
            required
            value={expenseDate}
            onChange={(e) => handleDateChange(e.target.value)}
            className={`${inputClass} font-mono-tabular`}
          />
        </div>

        <div className="min-w-0">
          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
            Split Method
          </label>
          <div className="flex rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/85 p-1 min-h-[44px] sm:min-h-[42px]">
            <button
              type="button"
              onClick={() => setSplitType('equal')}
              aria-pressed={splitType === 'equal'}
              className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition-all cursor-pointer ${
                splitType === 'equal'
                  ? 'bg-[var(--select-blue-bg)] text-[var(--select-blue-on)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--select-blue-ink)]'
              }`}
            >
              Equally
            </button>
            <button
              type="button"
              onClick={() => setSplitType('exact')}
              aria-pressed={splitType === 'exact'}
              className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition-all cursor-pointer ${
                splitType === 'exact'
                  ? 'bg-[var(--select-blue-bg)] text-[var(--select-blue-on)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--select-blue-ink)]'
              }`}
            >
              Exact Amounts
            </button>
          </div>
        </div>

        <div className="flex items-end pb-1">
          <label className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/75 px-3 py-2.5 min-h-[42px] inline-flex items-center gap-2.5 text-xs font-semibold text-[var(--ink-primary)] cursor-pointer hover:border-[var(--accent-ink)]/50 transition-colors">
            <input
              type="checkbox"
              checked={isFixedAdvance}
              onChange={(e) => setIsFixedAdvance(e.target.checked)}
              className="w-4 h-4 accent-[var(--select-blue-bg)]"
            />
            <span>Pre-booked / Fixed</span>
          </label>
        </div>

        <div className="sm:col-span-2 lg:col-span-4">
          <label className="block text-xs font-semibold text-[var(--ink-secondary)] mb-1.5">
            Description / Receipt Note (Optional)
          </label>
          <input
            type="text"
            maxLength={280}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional note about bill split, invoice ref, or stop name"
            className={inputClass}
          />
        </div>
      </div>

      {/* Participant Split Matrix with Selectable Member Chips */}
      <div className="surface-glass-subtle p-4 space-y-3.5">
        {isFixedAdvance && (
          <div
            className="rounded-xl border border-[var(--warning-ink)]/60 px-3.5 py-2.5 text-xs font-medium"
            style={{ backgroundColor: 'var(--warning-tint)', color: 'var(--warning-ink)' }}
          >
            Fixed / advance booking: pick the exact people who must pay. Pre-booked costs stay
            assigned to selected payers even if a member leaves later.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-[var(--ink-primary)]">
              Participants Sharing Cost ({selectedIds.length}/{members.length})
            </span>
            <button
              type="button"
              onClick={selectAllEligible}
              aria-pressed={isActivePresetHighlighted}
              className={`rounded-lg border px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold transition-all cursor-pointer ${
                isActivePresetHighlighted
                  ? 'border-[var(--select-blue-bg)] bg-[var(--select-blue-bg)] text-[var(--select-blue-on)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:border-[var(--select-blue-ink)]'
              }`}
            >
              Active Members ({eligibleIdsOnDate.length})
            </button>
            <button
              type="button"
              onClick={selectAllIncludingOverrides}
              aria-pressed={isAllPresetHighlighted}
              className={`rounded-lg border px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold transition-all cursor-pointer ${
                isAllPresetHighlighted
                  ? 'border-[var(--select-blue-bg)] bg-[var(--select-blue-bg)] text-[var(--select-blue-on)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:border-[var(--select-blue-ink)]'
              }`}
            >
              {isAdmin && outOfWindowMembersOnDate.length > 0
                ? `Select All (${members.length}, Admin Override)`
                : `Select All (${selectableAllIds.length})`}
            </button>
            <button
              type="button"
              onClick={clearSelectedParticipants}
              aria-pressed={isClearPresetHighlighted}
              className={`rounded-lg border px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold transition-all cursor-pointer ${
                isClearPresetHighlighted
                  ? 'border-[var(--select-blue-bg)] bg-[var(--select-blue-bg)] text-[var(--select-blue-on)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:border-[var(--select-blue-ink)]'
              }`}
            >
              Clear
            </button>
            {splitType === 'exact' && parsedAmountMinor > 0 && selectedIds.length > 0 && (
              <button
                type="button"
                onClick={fillExactFromEqual}
                className="rounded-lg border border-[var(--select-blue-ink)] bg-[var(--select-blue-tint)] px-2.5 py-1.5 min-h-[34px] text-[11px] font-bold text-[var(--select-blue-ink)] hover:bg-[var(--select-blue-bg)] hover:text-[var(--select-blue-on)] transition-colors cursor-pointer"
              >
                Auto-fill Equal Shares
              </button>
            )}
          </div>

          {splitType === 'exact' && parsedAmountMinor > 0 && (
            <span
              className={`text-xs font-mono-tabular font-bold ${
                exactSumMinor === parsedAmountMinor
                  ? 'text-[var(--sage-ink)]'
                  : 'text-[var(--danger-ink)]'
              }`}
            >
              Allocated {formatMoneyExact(exactSumMinor, trip.currency)} /{' '}
              {formatMoneyExact(parsedAmountMinor, trip.currency)} (Remaining:{' '}
              {formatMoneyExact(parsedAmountMinor - exactSumMinor, trip.currency)})
            </span>
          )}
        </div>

        {selectionNotice && (
          <div className="text-[11px] font-semibold text-[var(--select-blue-ink)]">
            {selectionNotice}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {members.map((m, mIdx) => {
            const win = getMemberWindowStatus(m, expenseDate);
            const isSelected = selectedIds.includes(m.id);
            const isOutOfWindow = !win.eligible;
            const lockedOut = isOutOfWindow && !isAdmin;
            const equalShare = previewEqualSplits.find((s) => s.memberId === m.id);
            const mAccent = getMemberAccent(mIdx);

            return (
              <div
                key={m.id}
                className={`rounded-xl border p-3 flex items-center justify-between gap-2.5 transition-all ${
                  isSelected
                    ? 'border-[var(--select-blue-ink)] bg-[var(--select-blue-tint)]/80 shadow-xs'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]/85'
                }`}
              >
                <label
                  className={`flex items-center gap-2.5 flex-1 min-w-0 ${
                    lockedOut ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={lockedOut}
                    onChange={() => toggleParticipant(m.id, isOutOfWindow)}
                    className="sr-only"
                  />
                  <span
                    className="w-8 h-8 rounded-lg shrink-0 inline-flex items-center justify-center font-mono-tabular text-[11px] font-bold text-[var(--accent-on-bg)] relative"
                    style={{ backgroundColor: mAccent.solidBg }}
                  >
                    {getMemberInitials(m.name)}
                    {isSelected && (
                      <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-[var(--select-blue-bg)] text-white inline-flex items-center justify-center shadow-xs">
                        <CheckIcon className="w-2.5 h-2.5" />
                      </span>
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--ink-primary)] truncate">
                      {m.name}
                      {m.id === paidByMemberId ? ' · Payer' : ''}
                    </div>
                    <div className="text-[11px] text-[var(--ink-secondary)] truncate">
                      {isOutOfWindow
                        ? isAdmin
                          ? isSelected
                            ? `${win.reason} (Admin override)`
                            : `${win.reason} (Tap to override)`
                          : `${win.reason} (Excluded)`
                        : isSelected
                          ? 'Included in split'
                          : 'Tap to include'}
                    </div>
                  </div>
                </label>

                {isSelected && splitType === 'equal' && equalShare && (
                  <span className="text-xs font-mono-tabular font-bold text-[var(--select-blue-ink)] shrink-0">
                    {formatMoneyExact(equalShare.amountMinor, trip.currency)}
                  </span>
                )}

                {isSelected && splitType === 'exact' && (
                  <input
                    type="number"
                    step={amountInputStep}
                    min="0"
                    value={exactInputs[m.id] || ''}
                    onChange={(e) =>
                      setExactInputs((prev) => ({ ...prev, [m.id]: e.target.value }))
                    }
                    placeholder={amountInputPlaceholder}
                    className="w-24 rounded-lg border border-[var(--select-blue-ink)] bg-[var(--bg-canvas)] px-2.5 py-1.5 min-h-[36px] text-base sm:text-xs font-mono-tabular text-right text-[var(--ink-primary)] focus:outline-none focus:border-[var(--select-blue-bg)] shrink-0"
                  />
                )}
              </div>
            );
          })}
        </div>

        {parsedAmountMinor > 0 && selectedIds.length > 0 && (
          <div className="border-t border-[var(--border-hairline)] pt-2.5 text-xs text-[var(--ink-secondary)] flex flex-wrap items-center justify-between gap-2">
            <span>
              Summary: <strong className="text-[var(--ink-primary)]">{activePayerName}</strong> pays{' '}
              <strong className="font-mono-tabular text-[var(--ink-primary)]">
                {formatMoneyExact(parsedAmountMinor, trip.currency)}
              </strong>
              , split {splitType === 'equal' ? 'equally' : 'by exact amounts'} across{' '}
              <strong className="text-[var(--ink-primary)]">{selectedIds.length}</strong>{' '}
              {selectedIds.length === 1 ? 'person' : 'people'}.
            </span>
            {splitType === 'equal' && previewEqualSplits.length > 0 && (
              <span className="font-mono-tabular text-[11px] font-semibold text-[var(--sage-ink)]">
                Exact sum verified: {formatMoneyExact(previewEqualSumMinor, trip.currency)}
                {parsedAmountMinor % selectedIds.length !== 0
                  ? ' (remainder balanced to exact cent/paisa)'
                  : ''}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--border-hairline)]">
        <div>
          {mode === 'edit' && onDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--danger-ink)] bg-[var(--bg-surface)] px-3.5 py-2 min-h-[42px] text-xs font-semibold text-[var(--danger-ink)] hover:bg-[var(--danger-tint)] transition-colors cursor-pointer"
            >
              <TrashIcon className="w-3.5 h-3.5" />
              Delete Expense
            </button>
          )}
        </div>
        <div className="flex items-center gap-2.5 ml-auto">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-2 min-h-[42px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn-glow-accent rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-5 py-2 min-h-[42px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
          >
            {mode === 'edit' ? 'Save Changes' : 'Save Expense'}
          </button>
        </div>
      </div>
    </form>
  );
}

export function ExpensesTab({
  trip,
  stops = [],
  members,
  expenses,
  memberSummaries,
  analytics,
  settlementRecords = [],
  actingMember,
  showForm,
  setShowForm,
  formFocusTick = 0,
  pendingExpenseIds = [],
  onUpdateMember,
  onCreateExpense,
  onUpdateExpense,
  onDeleteExpense,
}: ExpensesTabProps) {
  const isReadOnly = trip.status === 'closed';
  const isAdmin = actingMember?.role === 'admin';

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ExpenseCategory>('all');
  const [payerFilter, setPayerFilter] = useState<'all' | string>('all');
  const [fixedOnly, setFixedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<ExpenseSortKey>('newest');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const activeFilterCount =
    (categoryFilter !== 'all' ? 1 : 0) +
    (payerFilter !== 'all' ? 1 : 0) +
    (fixedOnly ? 1 : 0) +
    (sortBy !== 'newest' ? 1 : 0);

  const [inlineEditId, setInlineEditId] = useState<string | null>(null);
  const [lastDeletedExpense, setLastDeletedExpense] = useState<TripExpense | null>(null);
  const [pendingDeleteExpense, setPendingDeleteExpense] = useState<TripExpense | null>(null);
  const [leaveModalState, setLeaveModalState] = useState<{
    open: boolean;
    memberId: string | null;
  }>({ open: false, memberId: null });

  const memberMap = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const prevFocusTickRef = useRef(0);
  const undoTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (formFocusTick > 0 && formFocusTick !== prevFocusTickRef.current) {
      prevFocusTickRef.current = formFocusTick;
      setInlineEditId(null);
    }
  }, [formFocusTick]);

  useEffect(() => {
    if (!lastDeletedExpense) return;
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => {
      setLastDeletedExpense(null);
    }, 12000);
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, [lastDeletedExpense]);

  const overviewStats = useMemo(() => {
    const totalTripMinor =
      analytics?.totalTripMinor ?? expenses.reduce((sum, e) => sum + e.amountMinor, 0);
    const actingSummary = actingMember
      ? memberSummaries.find((s) => s.memberId === actingMember.id) || null
      : null;

    const sharedExpensesList = expenses.filter((e) => e.splits.length > 1);
    const sharedTotalMinor = sharedExpensesList.reduce((sum, e) => sum + e.amountMinor, 0);

    const simplified = analytics?.simplifiedSettlements || [];
    let pendingBalanceMinor = 0;
    let pendingTransferCount = 0;
    for (const t of simplified) {
      const paid = settlementRecords.some(
        (sr) =>
          sr.fromMemberId === t.fromMemberId &&
          sr.toMemberId === t.toMemberId &&
          sr.amountMinor === t.amountMinor
      );
      if (!paid) {
        pendingTransferCount += 1;
        pendingBalanceMinor += t.amountMinor;
      }
    }

    const categoryMap = new Map<ExpenseCategory, number>();
    for (const e of expenses) {
      categoryMap.set(e.category, (categoryMap.get(e.category) || 0) + e.amountMinor);
    }
    const breakdown = (['stay', 'food', 'transport', 'activities', 'shopping', 'other'] as ExpenseCategory[])
      .map((cat) => {
        const amt = categoryMap.get(cat) || 0;
        const pct = totalTripMinor > 0 ? Math.round((amt / totalTripMinor) * 100) : 0;
        return { category: cat, amountMinor: amt, pct };
      })
      .filter((item) => item.amountMinor > 0)
      .sort((a, b) => b.amountMinor - a.amountMinor);

    return {
      totalTripMinor,
      actingSummary,
      sharedCount: sharedExpensesList.length,
      sharedTotalMinor,
      pendingBalanceMinor,
      pendingTransferCount,
      breakdown,
    };
  }, [analytics, expenses, memberSummaries, actingMember, settlementRecords]);

  const openNewForm = () => {
    setInlineEditId(null);
    setShowForm(true);
  };

  const openInlineEdit = (exp: TripExpense) => {
    if (pendingExpenseIds.includes(exp.id) || exp.id.startsWith('temp-')) return;
    setShowForm(false);
    setInlineEditId(exp.id);
  };

  const handleSaveNew = (payload: ExpenseSubmitPayload) => {
    setShowForm(false);
    void onCreateExpense(payload);
  };

  const handleSaveInlineEdit = (exp: TripExpense, payload: ExpenseSubmitPayload) => {
    setInlineEditId(null);
    void onUpdateExpense(exp.id, exp.updatedAt, payload);
  };

  const requestDeleteExpense = (exp: TripExpense) => {
    if (pendingExpenseIds.includes(exp.id) || exp.id.startsWith('temp-')) return;
    setPendingDeleteExpense(exp);
  };

  const confirmQuickDelete = () => {
    const exp = pendingDeleteExpense;
    if (!exp) return;
    setPendingDeleteExpense(null);
    if (inlineEditId === exp.id) {
      setInlineEditId(null);
    }
    setLastDeletedExpense(exp);
    void onDeleteExpense(exp.id, exp.updatedAt).then((ok) => {
      if (!ok) {
        setLastDeletedExpense((curr) => (curr?.id === exp.id ? null : curr));
      }
    });
  };

  const handleUndoDelete = () => {
    if (!lastDeletedExpense) return;
    const restored = lastDeletedExpense;
    setLastDeletedExpense(null);
    void onCreateExpense({
      title: restored.title,
      description: restored.description || '',
      amountMinor: restored.amountMinor,
      category: restored.category,
      expenseDate: restored.expenseDate,
      isFixedAdvance: restored.isFixedAdvance,
      paidByMemberId: restored.paidByMemberId,
      splitType: restored.splitType,
      participantIds: restored.splits.map((s) => s.memberId),
      exactSplits:
        restored.splitType === 'exact'
          ? restored.splits.map((s) => ({
              memberId: s.memberId,
              amountMinor: s.amountMinor,
            }))
          : [],
      overrideMemberIds: restored.includedOverrideIds,
    });
  };

  const resetFilters = () => {
    setSearchQuery('');
    setCategoryFilter('all');
    setPayerFilter('all');
    setFixedOnly(false);
    setSortBy('newest');
  };

  const filteredExpenses = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = expenses.filter((exp) => {
      if (categoryFilter !== 'all' && exp.category !== categoryFilter) return false;
      if (payerFilter !== 'all' && exp.paidByMemberId !== payerFilter) return false;
      if (fixedOnly && !exp.isFixedAdvance) return false;
      if (
        q &&
        !exp.title.toLowerCase().includes(q) &&
        !(exp.description || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    return list.slice().sort((a, b) => {
      switch (sortBy) {
        case 'oldest':
          return a.expenseDate.localeCompare(b.expenseDate) || a.createdAt.localeCompare(b.createdAt);
        case 'highest':
          return b.amountMinor - a.amountMinor;
        case 'lowest':
          return a.amountMinor - b.amountMinor;
        case 'category':
          return a.category.localeCompare(b.category) || b.expenseDate.localeCompare(a.expenseDate);
        case 'newest':
        default:
          return b.expenseDate.localeCompare(a.expenseDate) || b.createdAt.localeCompare(a.createdAt);
      }
    });
  }, [expenses, categoryFilter, payerFilter, fixedOnly, searchQuery, sortBy]);

  return (
    <div className="space-y-6">
      {/* 1. FINTECH EXPENSE OVERVIEW + DISTRIBUTION */}
      <section aria-label="Expense overview" className="surface-glass-card p-4 sm:p-6 space-y-4 sm:space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5 sm:gap-4 border-b border-[var(--border-hairline)] pb-3.5 sm:pb-4">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-mono-tabular font-bold uppercase tracking-wider text-[var(--accent-ink)]">
              <WalletIcon className="w-4 h-4" />
              <span>Expense Overview &amp; Live Split Ledger</span>
            </div>
            <h2 className="font-display text-lg sm:text-2xl font-extrabold text-[var(--ink-primary)] mt-1">
              {trip.name} Spending Summary
            </h2>
          </div>

          {!isReadOnly && (
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 sm:gap-2.5 shrink-0">
              {onUpdateMember && (
                <button
                  type="button"
                  onClick={() => setLeaveModalState({ open: true, memberId: null })}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/80 px-3 sm:px-3.5 py-2.5 min-h-[44px] text-xs font-semibold text-[var(--danger-ink)] hover:bg-[var(--danger-tint)] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <UsersIcon className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">Mark Left</span>
                  <span className="hidden sm:inline">Mark Left / Inactive</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => (showForm ? setShowForm(false) : openNewForm())}
                className="btn-glow-accent inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 sm:px-5 py-2.5 min-h-[44px] text-xs font-extrabold hover:bg-[var(--accent-bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
              >
                {showForm ? (
                  <CloseIcon className="w-4 h-4" />
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <WalletIcon className="w-4 h-4" />
                    <ReceiptIcon className="hidden sm:inline w-4 h-4 opacity-85" />
                  </span>
                )}
                <span>{showForm ? 'Close Form' : 'Add Expense'}</span>
              </button>
            </div>
          )}
        </div>

        {/* 4 Financial KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
          <div className="surface-glass-subtle p-3 sm:p-4 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)]">
              <WalletIcon className="w-3.5 h-3.5 text-[var(--accent-ink)] shrink-0" />
              <span className="truncate">Total Expenses</span>
            </div>
            <div className="font-mono-tabular text-base sm:text-2xl font-extrabold text-[var(--ink-primary)] mt-1">
              {formatMoneyExact(overviewStats.totalTripMinor, trip.currency)}
            </div>
            <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5 truncate">
              Across {expenses.length} {expenses.length === 1 ? 'bill' : 'bills'}
            </div>
          </div>

          <div className="surface-glass-subtle p-3 sm:p-4 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)] max-w-full">
              <ReceiptIcon className="w-3.5 h-3.5 text-[var(--cobalt-ink)] shrink-0" />
              <span className="truncate">
                {actingMember ? `${actingMember.name} Paid` : 'Avg / Active Member'}
              </span>
            </div>
            <div className="font-mono-tabular text-base sm:text-2xl font-extrabold text-[var(--cobalt-ink)] mt-1">
              {overviewStats.actingSummary
                ? formatMoneyExact(overviewStats.actingSummary.totalPaidMinor, trip.currency)
                : analytics && analytics.activeMemberCount > 0
                  ? formatMoneyExact(analytics.averagePerActiveMemberMinor, trip.currency)
                  : 'N/A'}
            </div>
            <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5 truncate">
              {overviewStats.actingSummary
                ? `Share: ${formatMoneyExact(overviewStats.actingSummary.totalConsumedMinor, trip.currency)}`
                : `${analytics?.activeMemberCount ?? 0} active of ${memberSummaries.length} members`}
            </div>
          </div>

          <div className="surface-glass-subtle p-3 sm:p-4 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)]">
              <UsersIcon className="w-3.5 h-3.5 text-[var(--sage-ink)] shrink-0" />
              <span className="truncate">Shared Splits</span>
            </div>
            <div className="font-mono-tabular text-base sm:text-2xl font-extrabold text-[var(--sage-ink)] mt-1">
              {formatMoneyExact(overviewStats.sharedTotalMinor, trip.currency)}
            </div>
            <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5 truncate">
              {overviewStats.sharedCount} multi-member
            </div>
          </div>

          <div className="surface-glass-subtle p-3 sm:p-4 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-[var(--ink-secondary)]">
              <ScaleIcon className="w-3.5 h-3.5 text-[var(--coral-ink)] shrink-0" />
              <span className="truncate">Pending Settle</span>
            </div>
            <div
              className="font-mono-tabular text-base sm:text-2xl font-extrabold mt-1 truncate"
              style={{
                color:
                  overviewStats.pendingBalanceMinor > 0
                    ? 'var(--coral-ink)'
                    : 'var(--sage-ink)',
              }}
            >
              {overviewStats.pendingBalanceMinor > 0
                ? formatMoneyExact(overviewStats.pendingBalanceMinor, trip.currency)
                : 'All settled'}
            </div>
            <div className="text-[11px] font-mono-tabular text-[var(--ink-muted)] mt-0.5 truncate">
              {overviewStats.pendingTransferCount}{' '}
              {overviewStats.pendingTransferCount === 1 ? 'payment' : 'payments'} left
            </div>
          </div>
        </div>

        {/* Live Expense Distribution Bar & Category Legend */}
        {overviewStats.breakdown.length > 0 && (
          <div className="pt-1 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[var(--ink-secondary)]">
                Expense Distribution by Category
              </span>
              {categoryFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  className="text-[11px] font-semibold text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  Clear category filter ({CATEGORY_LABELS[categoryFilter]})
                </button>
              )}
            </div>
            <div className="h-3 rounded-full bg-[var(--bg-subtle)] overflow-hidden flex gap-0.5">
              {overviewStats.breakdown.map((item) => (
                <div
                  key={item.category}
                  title={`${CATEGORY_LABELS[item.category]}: ${formatMoneyExact(item.amountMinor, trip.currency)} (${item.pct}%)`}
                  style={{
                    width: `${Math.max(item.pct, 3)}%`,
                    backgroundColor: CATEGORY_ACCENTS[item.category].ink,
                  }}
                  className="h-full transition-all duration-300"
                />
              ))}
            </div>
            <div className="flex overflow-x-auto no-scrollbar sm:flex-wrap items-center gap-2 pt-0.5 pb-1">
              {overviewStats.breakdown.map((item) => {
                const isSelected = categoryFilter === item.category;
                const accent = CATEGORY_ACCENTS[item.category];
                return (
                  <button
                    key={item.category}
                    type="button"
                    onClick={() =>
                      setCategoryFilter(isSelected ? 'all' : item.category)
                    }
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 min-h-[36px] text-[11px] font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'shadow-xs'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]/75 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                    style={
                      isSelected
                        ? {
                            borderColor: accent.ink,
                            backgroundColor: accent.tint,
                            color: accent.ink,
                          }
                        : undefined
                    }
                  >
                    <span style={{ color: accent.ink }}>
                      <CategoryIcon category={item.category} className="w-3 h-3" />
                    </span>
                    <span>{CATEGORY_LABELS[item.category]}</span>
                    <span className="font-mono-tabular text-[var(--ink-primary)]">
                      {item.pct}%
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Add New Expense Form */}
      {showForm && !isReadOnly && (
        <ExpenseEditorForm
          mode="create"
          trip={trip}
          members={members}
          actingMember={actingMember}
          focusTick={formFocusTick}
          scrollIntoViewOnMount={true}
          onSave={handleSaveNew}
          onCancel={() => setShowForm(false)}
        />
      )}

      {/* Quick Undo Bar after Instant Delete */}
      {lastDeletedExpense && !isReadOnly && (
        <div
          role="status"
          className="rounded-xl border border-[var(--select-blue-ink)] bg-[var(--select-blue-tint)] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs animate-panel-enter"
        >
          <span className="text-[var(--ink-primary)] font-medium">
            Removed <strong className="font-semibold">{lastDeletedExpense.title}</strong> (
            <span className="font-mono-tabular">
              {formatMoneyExact(lastDeletedExpense.amountMinor, trip.currency)}
            </span>
            ). Balances updated immediately.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleUndoDelete}
              className="rounded-lg bg-[var(--select-blue-bg)] text-[var(--select-blue-on)] px-3 py-1.5 text-xs font-bold cursor-pointer"
            >
              Undo Delete
            </button>
            <button
              type="button"
              onClick={() => setLastDeletedExpense(null)}
              className="px-2 py-1 text-xs text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* 2. LIVE MEMBER BALANCES STRIP */}
      <section aria-label="Live member balances" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-display text-lg font-bold text-[var(--ink-primary)]">
            Who Owes Whom Right Now
          </h3>
          <span className="hidden sm:inline text-xs text-[var(--ink-secondary)]">
            Updates immediately as expenses are added, edited, or deleted
          </span>
        </div>

        <div className="flex overflow-x-auto no-scrollbar snap-x snap-mandatory gap-3 pb-1 sm:pb-0 sm:grid sm:grid-cols-2 lg:grid-cols-4 sm:overflow-visible">
          {memberSummaries.map((m, idx) => {
            const isPositive = m.netBalanceMinor > 0;
            const isZero = m.netBalanceMinor === 0;
            const accent = getMemberAccent(idx);
            const fullMember = memberMap.get(m.memberId);
            const canToggleLeave =
              !isReadOnly &&
              Boolean(onUpdateMember) &&
              (isAdmin || actingMember?.id === m.memberId);
            return (
              <div
                key={m.memberId}
                className="surface-glass-card p-3.5 sm:p-4 min-w-[218px] sm:min-w-0 snap-start shrink-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-7 h-7 rounded-lg shrink-0 inline-flex items-center justify-center font-mono-tabular text-[10px] font-bold text-[var(--accent-on-bg)]"
                      style={{ backgroundColor: accent.solidBg }}
                    >
                      {getMemberInitials(m.name)}
                    </span>
                    <span className="font-bold text-sm text-[var(--ink-primary)] truncate">
                      {m.name}
                    </span>
                  </div>
                  <span
                    className="text-[11px] font-mono-tabular font-semibold shrink-0"
                    style={{
                      color: m.status === 'left' ? 'var(--danger-ink)' : accent.ink,
                    }}
                  >
                    {m.status === 'left'
                      ? 'Left'
                      : m.role === 'admin'
                        ? 'Admin'
                        : 'Member'}
                  </span>
                </div>
                <div className="mt-2.5 sm:mt-3">
                  <div className="text-[11px] text-[var(--ink-secondary)]">
                    {isZero
                      ? 'Net Balance'
                      : isPositive
                        ? 'Gets back'
                        : 'Owes'}
                  </div>
                  <p
                    className={`font-mono-tabular text-lg font-extrabold mt-0.5 ${
                      isZero
                        ? 'text-[var(--ink-secondary)]'
                        : isPositive
                          ? 'text-[var(--sage-ink)]'
                          : 'text-[var(--danger-ink)]'
                    }`}
                  >
                    {isZero
                      ? 'All settled'
                      : formatMoney(Math.abs(m.netBalanceMinor), trip.currency)}
                  </p>
                </div>
                <div className="mt-2.5 sm:mt-3 pt-2 border-t border-[var(--border-hairline)] flex items-center justify-between text-[11px] font-mono-tabular text-[var(--ink-secondary)]">
                  <span>Paid {formatMoney(m.totalPaidMinor, trip.currency)}</span>
                  <span>Share {formatMoney(m.totalConsumedMinor, trip.currency)}</span>
                </div>
                {(fullMember?.leftAt || canToggleLeave) && (
                  <div className="mt-2 pt-2 border-t border-[var(--border-hairline)] flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono-tabular text-[var(--ink-muted)] truncate">
                      {fullMember?.leftAt
                        ? `Left ${fullMember.leftAt.replace('T', ' ')}`
                        : 'Active on trip'}
                    </span>
                    {canToggleLeave && (
                      <button
                        type="button"
                        onClick={() =>
                          setLeaveModalState({ open: true, memberId: m.memberId })
                        }
                        className="text-[11px] font-semibold text-[var(--danger-ink)] hover:underline cursor-pointer shrink-0 py-0.5"
                      >
                        {m.status === 'left' ? 'Edit Leave' : 'Mark Left'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. FILTER & SORT BAR + CHRONOLOGICAL EXPENSE LEDGER */}
      <section className="space-y-3.5 sm:space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-display text-lg font-bold text-[var(--ink-primary)]">
            Expense History ({filteredExpenses.length}
            {filteredExpenses.length !== expenses.length ? ` of ${expenses.length}` : ''})
          </h3>
          <span className="hidden md:inline text-xs text-[var(--ink-secondary)]">
            Double-click any desktop row or tap Edit to adjust amounts and splits
          </span>
        </div>

        <div className="surface-glass-card p-3 sm:p-3.5 space-y-2.5 sm:space-y-0 sm:grid sm:grid-cols-2 lg:grid-cols-5 sm:gap-3">
          <div className="flex items-center gap-2 sm:contents">
            <div className="relative flex items-center flex-1 min-w-0">
              <SearchIcon className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-3 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title or note..."
                className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/90 pl-8 pr-3 py-2 min-h-[44px] sm:min-h-[40px] text-base sm:text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--accent-ink)] transition-colors"
              />
            </div>

            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-expanded={mobileFiltersOpen}
              className={`sm:hidden inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 min-h-[44px] text-xs font-semibold shrink-0 cursor-pointer transition-colors ${
                mobileFiltersOpen || activeFilterCount > 0
                  ? 'border-[var(--accent-ink)] bg-[var(--accent-tint)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/90 text-[var(--ink-primary)]'
              }`}
            >
              <ArrowUpDownIcon className="w-3.5 h-3.5" />
              <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
            </button>
          </div>

          <div className={`${mobileFiltersOpen ? 'grid grid-cols-1 gap-2.5' : 'hidden'} sm:contents`}>
            <select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'all' | ExpenseCategory)}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/90 px-3 py-2 min-h-[44px] sm:min-h-[40px] text-base sm:text-xs text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
            >
              <option value="all">All Categories</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by payer"
              value={payerFilter}
              onChange={(e) => setPayerFilter(e.target.value)}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/90 px-3 py-2 min-h-[44px] sm:min-h-[40px] text-base sm:text-xs text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
            >
              <option value="all">All Payers</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  Paid by {m.name}
                </option>
              ))}
            </select>

            <div className="relative flex items-center">
              <ArrowUpDownIcon className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-3 pointer-events-none" />
              <select
                aria-label="Sort expenses"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as ExpenseSortKey)}
                className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/90 pl-8 pr-3 py-2 min-h-[44px] sm:min-h-[40px] text-base sm:text-xs text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
              >
                <option value="newest">Sort: Newest First</option>
                <option value="oldest">Sort: Oldest First</option>
                <option value="highest">Sort: Highest Amount</option>
                <option value="lowest">Sort: Lowest Amount</option>
                <option value="category">Sort: Category</option>
              </select>
            </div>

            <label className="flex items-center gap-2.5 px-2.5 min-h-[44px] sm:min-h-[40px] text-xs font-medium text-[var(--ink-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={fixedOnly}
                onChange={(e) => setFixedOnly(e.target.checked)}
                className="w-4 h-4 accent-[var(--accent-bg)]"
              />
              <span>Pre-booked only</span>
            </label>
          </div>
        </div>

        {/* Expense Table / Cards */}
        {filteredExpenses.length === 0 ? (
          <div className="surface-glass-card p-8 text-center space-y-3">
            <p className="text-sm text-[var(--ink-secondary)]">
              {expenses.length === 0
                ? 'No expenses logged yet. Add a shared meal, hotel booking, or transport fare to begin tracking balances.'
                : 'No expenses match your current search or filter criteria.'}
            </p>
            {expenses.length === 0 && !isReadOnly ? (
              <button
                type="button"
                onClick={openNewForm}
                className="btn-glow-accent inline-flex items-center gap-2 rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2.5 min-h-[42px] text-xs font-bold hover:bg-[var(--accent-bg-hover)] cursor-pointer"
              >
                <WalletIcon className="w-3.5 h-3.5" />
                <span>Add First Expense</span>
              </button>
            ) : expenses.length > 0 ? (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                Reset All Filters
              </button>
            ) : null}
          </div>
        ) : (
          <>
            {/* Mobile Expense Cards */}
            <div className="md:hidden space-y-3">
              {filteredExpenses.map((exp) => {
                const isEditingThis = inlineEditId === exp.id && !isReadOnly;
                const isRowSyncing =
                  pendingExpenseIds.includes(exp.id) || exp.id.startsWith('temp-');
                if (isEditingThis) {
                  return (
                    <div key={exp.id}>
                      <ExpenseEditorForm
                        mode="edit"
                        trip={trip}
                        members={members}
                        actingMember={actingMember}
                        initialExpense={exp}
                        onSave={(payload) => handleSaveInlineEdit(exp, payload)}
                        onCancel={() => setInlineEditId(null)}
                        onDelete={() => requestDeleteExpense(exp)}
                      />
                    </div>
                  );
                }

                const payer = memberMap.get(exp.paidByMemberId);
                const payerIndex = payer
                  ? Math.max(
                      0,
                      members.findIndex((m) => m.id === payer.id)
                    )
                  : 0;
                const catAccent = CATEGORY_ACCENTS[exp.category];
                return (
                  <article key={exp.id} className="surface-glass-card p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span
                          className="w-9 h-9 rounded-xl shrink-0 inline-flex items-center justify-center mt-0.5"
                          style={{
                            backgroundColor: catAccent.tint,
                            color: catAccent.ink,
                          }}
                        >
                          <CategoryIcon category={exp.category} className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <h3 className="font-bold text-base text-[var(--ink-primary)] leading-snug">
                            {exp.title}
                          </h3>
                          {exp.description && (
                            <p className="text-xs text-[var(--ink-secondary)] mt-0.5 leading-snug">
                              {exp.description}
                            </p>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                            <span className="font-semibold" style={{ color: catAccent.ink }}>
                              {CATEGORY_LABELS[exp.category]}
                            </span>
                            <span className="text-[var(--border-strong)]" aria-hidden="true">
                              &middot;
                            </span>
                            <span className="inline-flex items-center gap-1 font-mono-tabular text-[var(--ink-secondary)]">
                              <CalendarIcon className="w-3 h-3" />
                              {exp.expenseDate.replace('T', ' ')}
                            </span>
                            {exp.isFixedAdvance && (
                              <span className="font-mono-tabular font-semibold text-[var(--warning-ink)]">
                                [Fixed]
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="font-mono-tabular text-base font-extrabold text-[var(--ink-primary)] shrink-0">
                        {formatMoneyExact(exp.amountMinor, trip.currency)}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-xs border-t border-[var(--border-hairline)] pt-2.5">
                      <span className="text-[var(--ink-secondary)]">Paid by</span>
                      {payer ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                          <span
                            className="w-5 h-5 rounded-md inline-flex items-center justify-center font-mono-tabular text-[9px] font-bold text-[var(--accent-on-bg)]"
                            style={{ backgroundColor: getMemberAccent(payerIndex).solidBg }}
                          >
                            {getMemberInitials(payer.name)}
                          </span>
                          <span>{payer.name}</span>
                        </span>
                      ) : (
                        <span>Unknown</span>
                      )}
                    </div>

                    <div className="surface-glass-subtle p-2.5 text-xs text-[var(--ink-secondary)]">
                      <div className="font-semibold text-[var(--ink-primary)] capitalize mb-1">
                        {exp.splitType} split ({exp.splits.length}{' '}
                        {exp.splits.length === 1 ? 'person' : 'people'}):
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono-tabular">
                        {exp.splits.map((sp) => {
                          const m = memberMap.get(sp.memberId);
                          const isOverridden = exp.includedOverrideIds.includes(sp.memberId);
                          return (
                            <span key={sp.memberId}>
                              {m?.name || 'Member'} ({formatMoneyExact(sp.amountMinor, trip.currency)})
                              {isOverridden ? ' [Admin override]' : ''}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    {!isReadOnly && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          disabled={isRowSyncing}
                          onClick={() => openInlineEdit(exp)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-55 cursor-pointer"
                          aria-label={`Edit ${exp.title}`}
                        >
                          <EditIcon className="w-3.5 h-3.5" />
                          {isRowSyncing ? 'Syncing...' : 'Edit'}
                        </button>
                        <button
                          type="button"
                          disabled={isRowSyncing}
                          onClick={() => requestDeleteExpense(exp)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 min-h-[40px] text-xs font-semibold text-[var(--danger-ink)] hover:bg-[var(--danger-tint)] transition-colors disabled:opacity-55 cursor-pointer"
                          aria-label={`Delete ${exp.title}`}
                        >
                          <TrashIcon className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>

            {/* Desktop & Tablet Expense Table */}
            <div className="hidden md:block surface-glass-card overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[760px]">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/70 text-[11px] font-bold uppercase tracking-wider text-[var(--ink-secondary)]">
                    <th className="py-3.5 px-4">Date</th>
                    <th className="py-3.5 px-4">Expense &amp; Participants</th>
                    <th className="py-3.5 px-4">Category</th>
                    <th className="py-3.5 px-4">Paid By</th>
                    <th className="py-3.5 px-4 text-right">Amount</th>
                    {!isReadOnly && <th className="py-3.5 px-4 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] text-sm">
                  {filteredExpenses.map((exp) => {
                    const isEditingThis = inlineEditId === exp.id && !isReadOnly;
                    const isRowSyncing =
                      pendingExpenseIds.includes(exp.id) || exp.id.startsWith('temp-');

                    if (isEditingThis) {
                      return (
                        <tr key={exp.id}>
                          <td colSpan={6} className="p-3.5 bg-[var(--bg-subtle)]/50">
                            <ExpenseEditorForm
                              mode="edit"
                              trip={trip}
                              members={members}
                              actingMember={actingMember}
                              initialExpense={exp}
                              onSave={(payload) => handleSaveInlineEdit(exp, payload)}
                              onCancel={() => setInlineEditId(null)}
                              onDelete={() => requestDeleteExpense(exp)}
                            />
                          </td>
                        </tr>
                      );
                    }

                    const payer = memberMap.get(exp.paidByMemberId);
                    const catAccent = CATEGORY_ACCENTS[exp.category];
                    return (
                      <tr
                        key={exp.id}
                        onDoubleClick={() => {
                          if (!isReadOnly) openInlineEdit(exp);
                        }}
                        title={isReadOnly ? undefined : 'Double-click row to quick edit'}
                        className="hover:bg-[var(--bg-elevated)]/55 transition-colors align-top"
                      >
                        <td className="py-4 px-4 font-mono-tabular text-xs text-[var(--ink-secondary)] whitespace-nowrap">
                          {exp.expenseDate.replace('T', ' ')}
                        </td>
                        <td className="py-4 px-4">
                          <div className="font-bold text-[var(--ink-primary)]">
                            {exp.title}
                            {exp.isFixedAdvance && (
                              <span className="ml-2 text-[11px] font-mono-tabular font-semibold text-[var(--warning-ink)]">
                                [Fixed / Advance]
                              </span>
                            )}
                          </div>
                          {exp.description && (
                            <div className="text-xs text-[var(--ink-secondary)] mt-0.5">
                              {exp.description}
                            </div>
                          )}
                          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-[var(--ink-secondary)]">
                            <span className="capitalize font-medium">{exp.splitType} split:</span>
                            {exp.splits.map((sp) => {
                              const m = memberMap.get(sp.memberId);
                              const isOverridden = exp.includedOverrideIds.includes(sp.memberId);
                              return (
                                <span key={sp.memberId} className="font-mono-tabular">
                                  {m?.name || 'Member'} (
                                  {formatMoneyExact(sp.amountMinor, trip.currency)})
                                  {isOverridden ? ' [Admin override]' : ''}
                                </span>
                              );
                            })}
                          </div>
                        </td>
                        <td className="py-4 px-4 text-xs whitespace-nowrap">
                          <span className="inline-flex items-center gap-2 font-semibold text-[var(--ink-primary)]">
                            <span
                              className="w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0"
                              style={{
                                backgroundColor: catAccent.tint,
                                color: catAccent.ink,
                              }}
                            >
                              <CategoryIcon category={exp.category} className="w-3.5 h-3.5" />
                            </span>
                            <span>{CATEGORY_LABELS[exp.category]}</span>
                          </span>
                        </td>
                        <td className="py-4 px-4 text-xs font-semibold text-[var(--ink-primary)] whitespace-nowrap">
                          {payer ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className="w-6 h-6 rounded-md inline-flex items-center justify-center font-mono-tabular text-[9px] font-bold text-[var(--accent-on-bg)]"
                                style={{
                                  backgroundColor: getMemberAccent(
                                    Math.max(
                                      0,
                                      members.findIndex((m) => m.id === payer.id)
                                    )
                                  ).solidBg,
                                }}
                              >
                                {getMemberInitials(payer.name)}
                              </span>
                              <span>{payer.name}</span>
                            </span>
                          ) : (
                            'Unknown'
                          )}
                        </td>
                        <td className="py-4 px-4 text-right font-mono-tabular font-extrabold text-[var(--ink-primary)] whitespace-nowrap">
                          {formatMoneyExact(exp.amountMinor, trip.currency)}
                        </td>
                        {!isReadOnly && (
                          <td className="py-4 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isRowSyncing}
                                onClick={() => openInlineEdit(exp)}
                                className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 min-h-[36px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-55 cursor-pointer"
                                aria-label={`Edit ${exp.title}`}
                              >
                                <EditIcon className="w-3.5 h-3.5" />
                                {isRowSyncing ? 'Syncing...' : 'Edit'}
                              </button>
                              <button
                                type="button"
                                disabled={isRowSyncing}
                                onClick={() => requestDeleteExpense(exp)}
                                className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 min-h-[36px] text-xs font-semibold text-[var(--danger-ink)] hover:bg-[var(--danger-tint)] transition-colors disabled:opacity-55 cursor-pointer"
                                aria-label={`Delete ${exp.title}`}
                              >
                                <TrashIcon className="w-3.5 h-3.5" />
                                Delete
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Mark Left / Inactive Modal */}
      {leaveModalState.open && onUpdateMember && (
        <MemberLeaveModal
          trip={trip}
          stops={stops}
          members={members}
          expenses={expenses}
          actingMember={actingMember}
          initialMemberId={leaveModalState.memberId}
          onUpdateMember={onUpdateMember}
          onClose={() => setLeaveModalState({ open: false, memberId: null })}
        />
      )}

      <ConfirmModal
        open={Boolean(pendingDeleteExpense)}
        title="Delete Expense?"
        description={
          pendingDeleteExpense
            ? `Delete "${pendingDeleteExpense.title}" (${formatMoneyExact(pendingDeleteExpense.amountMinor, trip.currency)}) from the ledger? Live member balances will update immediately, and you can still Undo right after.`
            : ''
        }
        confirmLabel="Delete Expense"
        tone="danger"
        onCancel={() => setPendingDeleteExpense(null)}
        onConfirm={confirmQuickDelete}
      />
    </div>
  );
}

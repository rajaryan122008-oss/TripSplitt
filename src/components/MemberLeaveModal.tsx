import React, { useEffect, useMemo, useState } from 'react';
import { parseDateToMs } from '../shared/finance.ts';
import type { Trip, TripExpense, TripMember, TripStop } from '../shared/types.ts';
import { CloseIcon, PinMarkerIcon, UsersIcon } from './Icons.tsx';

interface MemberLeaveModalProps {
  trip: Trip;
  stops: TripStop[];
  members: TripMember[];
  expenses: TripExpense[];
  actingMember: TripMember | null;
  initialMemberId?: string | null;
  onUpdateMember: (
    memberId: string,
    payload: {
      status?: 'active' | 'left';
      leftAt?: string;
      recalculateLaterExpenses?: boolean;
    }
  ) => Promise<boolean>;
  onClose: () => void;
}

export function MemberLeaveModal({
  trip,
  stops,
  members,
  expenses,
  actingMember,
  initialMemberId,
  onUpdateMember,
  onClose,
}: MemberLeaveModalProps) {
  const isAdmin = actingMember?.role === 'admin';
  const selectableMembers = useMemo(
    () => (isAdmin ? members : members.filter((m) => m.id === actingMember?.id)),
    [isAdmin, members, actingMember]
  );

  const defaultMember = useMemo(() => {
    if (initialMemberId) {
      const found = selectableMembers.find((m) => m.id === initialMemberId);
      if (found) return found;
    }
    return (
      selectableMembers.find((m) => m.status === 'active' && m.id !== actingMember?.id) ||
      selectableMembers[0] ||
      members[0]
    );
  }, [initialMemberId, selectableMembers, actingMember, members]);

  const [selectedMemberId, setSelectedMemberId] = useState(defaultMember?.id || '');
  const selectedMember = useMemo(
    () => members.find((m) => m.id === selectedMemberId) || defaultMember,
    [members, selectedMemberId, defaultMember]
  );

  const fallbackPoint = `${trip.endDate}T12:00`;
  const defaultLeaveTimestamp =
    (stops.find((s) => s.departureAt || s.arrivalAt)?.departureAt ||
      stops.find((s) => s.departureAt || s.arrivalAt)?.arrivalAt ||
      fallbackPoint).slice(0, 16);
  const [leftAt, setLeftAt] = useState<string>(
    selectedMember?.leftAt?.slice(0, 16) || defaultLeaveTimestamp
  );
  const [recalculateLater, setRecalculateLater] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const stopQuickPoints = useMemo(() => {
    return stops
      .map((s) => {
        const ts = s.departureAt || s.arrivalAt;
        if (!ts) return null;
        return {
          id: s.id,
          label:
            s.stopType === 'origin'
              ? `After ${s.name}`
              : s.stopType === 'destination'
                ? `At ${s.name}`
                : `After ${s.name}`,
          timestamp: ts.slice(0, 16),
        };
      })
      .filter((x): x is { id: string; label: string; timestamp: string } => x !== null);
  }, [stops]);

  const impact = useMemo(() => {
    if (!selectedMember || !leftAt) {
      return { beforeCount: 0, afterEqualCount: 0, afterCustomCount: 0 };
    }
    const leftDay = leftAt.slice(0, 10);
    let beforeCount = 0;
    let afterEqualCount = 0;
    let afterCustomCount = 0;

    for (const exp of expenses) {
      const inSplit = exp.splits.some((sp) => sp.memberId === selectedMember.id);
      if (!inSplit) continue;

      const expDay = exp.expenseDate.slice(0, 10);
      const isAfter =
        expDay > leftDay ||
        (expDay === leftDay &&
          exp.expenseDate.includes('T') &&
          leftAt.includes('T') &&
          parseDateToMs(exp.expenseDate) > parseDateToMs(leftAt));

      if (!isAfter) {
        beforeCount += 1;
        continue;
      }

      if (exp.includedOverrideIds.includes(selectedMember.id)) {
        continue;
      }

      const otherParticipants = exp.splits.filter((sp) => sp.memberId !== selectedMember.id);
      if (!exp.isFixedAdvance && exp.splitType === 'equal' && otherParticipants.length >= 1) {
        afterEqualCount += 1;
      } else if (!exp.isFixedAdvance) {
        afterCustomCount += 1;
      }
    }

    return { beforeCount, afterEqualCount, afterCustomCount };
  }, [selectedMember, leftAt, expenses]);

  const handleMemberChange = (nextId: string) => {
    setSelectedMemberId(nextId);
    const found = members.find((m) => m.id === nextId);
    setLeftAt(found?.leftAt ? found.leftAt.slice(0, 16) : defaultLeaveTimestamp);
  };

  const handleMarkLeft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember || !leftAt) return;
    setSaving(true);
    const ok = await onUpdateMember(selectedMember.id, {
      status: 'left',
      leftAt,
      recalculateLaterExpenses: recalculateLater,
    });
    setSaving(false);
    if (ok) {
      onClose();
    }
  };

  const handleMarkActive = async () => {
    if (!selectedMember) return;
    setSaving(true);
    const ok = await onUpdateMember(selectedMember.id, { status: 'active' });
    setSaving(false);
    if (ok) {
      onClose();
    }
  };

  if (!selectedMember) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Mark member left or inactive from a given point"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-sm overflow-y-auto p-3 sm:p-6 flex items-center justify-center no-print"
    >
      <form
        onSubmit={handleMarkLeft}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg surface-modal animate-modal-enter p-5 sm:p-6 space-y-5 my-auto"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-mono-tabular font-semibold text-[var(--danger-ink)]">
              <UsersIcon className="w-3.5 h-3.5" />
              Active Window &amp; Departure Cutoff
            </div>
            <h3 className="font-display text-xl font-bold tracking-tight text-[var(--ink-primary)] mt-1">
              Mark Member Left / Inactive From Point
            </h3>
            <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
              They stay included in expenses up to this point and are automatically excluded from
              later expenses.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors duration-150 cursor-pointer shrink-0"
          >
            <CloseIcon className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label
              htmlFor="leave-member-select"
              className="block text-xs font-medium text-[var(--ink-secondary)] mb-1"
            >
              Trip Member
            </label>
            <select
              id="leave-member-select"
              value={selectedMember.id}
              onChange={(e) => handleMemberChange(e.target.value)}
              disabled={selectableMembers.length <= 1}
              className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 min-h-[42px] text-base sm:text-sm font-medium text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)] disabled:opacity-75"
            >
              {selectableMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.status === 'left' ? `Left ${m.leftAt?.replace('T', ' ') || ''}` : 'Active'})
                </option>
              ))}
            </select>
          </div>

          {stopQuickPoints.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">
                Quick Select by Route Point
              </div>
              <div className="flex flex-wrap gap-1.5">
                {stopQuickPoints.map((pt) => {
                  const active = leftAt === pt.timestamp;
                  return (
                    <button
                      key={pt.id}
                      type="button"
                      onClick={() => setLeftAt(pt.timestamp)}
                      className={`rounded-md inline-flex items-center gap-1 border px-2.5 py-1.5 min-h-[34px] text-[11px] font-medium transition-colors duration-150 cursor-pointer ${
                        active
                          ? 'border-[var(--accent-ink)] bg-[var(--accent-tint)] text-[var(--accent-ink)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <PinMarkerIcon className="w-3 h-3 shrink-0" />
                      <span>{pt.label}</span>
                      <span className="font-mono-tabular text-[10px] opacity-80">
                        ({pt.timestamp.replace('T', ' ')})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="leave-datetime-input"
              className="block text-xs font-medium text-[var(--ink-secondary)] mb-1"
            >
              Left / Inactive From (Date &amp; Time)
            </label>
            <input
              id="leave-datetime-input"
              type="datetime-local"
              required
              value={leftAt}
              onChange={(e) => setLeftAt(e.target.value)}
              className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 min-h-[42px] text-base sm:text-sm font-mono-tabular text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
            />
          </div>

          {/* Live Impact Preview */}
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2 text-xs">
            <div className="font-semibold text-[var(--ink-primary)]">
              Impact for {selectedMember.name} after {leftAt ? leftAt.replace('T', ' ') : 'selected time'}:
            </div>
            <div className="text-[var(--ink-secondary)] space-y-1">
              <div>
                - Earlier expenses kept: <strong className="text-[var(--ink-primary)]">{impact.beforeCount}</strong> expense(s) up to this point remain split as recorded.
              </div>
              <div>
                - Future expenses: automatically excluded from all expenses dated after this point.
              </div>
              {impact.afterEqualCount > 0 && (
                <div className="text-[var(--accent-ink)]">
                  - Existing later equal expenses: <strong>{impact.afterEqualCount}</strong> non-fixed expense(s) after this point can be recalculated right now.
                </div>
              )}
              {impact.afterCustomCount > 0 && (
                <div className="text-[var(--warning-ink)]">
                  - Note: {impact.afterCustomCount} exact-split or single-payer later expense(s) will stay as entered.
                </div>
              )}
            </div>

            <label className="pt-2 border-t border-[var(--border-hairline)] flex items-start gap-2 cursor-pointer text-[var(--ink-primary)]">
              <input
                type="checkbox"
                checked={recalculateLater}
                onChange={(e) => setRecalculateLater(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[var(--accent-bg)]"
              />
              <span>
                Also exclude from {impact.afterEqualCount} existing non-fixed equal expense(s) after this point and rebalance shares
              </span>
            </label>
          </div>
        </div>

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline)]">
          <div>
            {selectedMember.status === 'left' && (
              <button
                type="button"
                disabled={saving}
                onClick={handleMarkActive}
                className="w-full sm:w-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2 min-h-[40px] text-xs font-medium text-[var(--sage-ink)] hover:bg-[var(--sage-tint)] transition-colors cursor-pointer disabled:opacity-50"
              >
                Mark Active Again
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3.5 py-2 min-h-[40px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors duration-150 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !leftAt}
              className="rounded-md bg-[var(--danger-ink)] text-[var(--accent-on-bg)] px-4 py-2 min-h-[40px] text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
            >
              {saving
                ? 'Updating...'
                : selectedMember.status === 'left'
                  ? 'Update Leave Point'
                  : 'Confirm Left / Inactive'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

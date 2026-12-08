import React, { useMemo, useState } from 'react';
import type { TripMember, TripPoll, TripStop } from '../shared/types.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import { CheckIcon, CloseIcon, PlusIcon, TrashIcon } from './Icons.tsx';

interface ActivityPollsSectionProps {
  polls: TripPoll[];
  members: TripMember[];
  stops: TripStop[];
  actingMember: TripMember | null;
  isTripClosed: boolean;
  onCreatePoll: (payload: {
    question: string;
    stopName: string;
    allowMultiple: boolean;
    options: string[];
  }) => Promise<boolean>;
  onVotePoll: (pollId: string, optionId: string) => Promise<boolean>;
  onTogglePollStatus: (pollId: string, status: 'open' | 'closed') => Promise<boolean>;
  onDeletePoll: (pollId: string) => Promise<boolean>;
}

export function ActivityPollsSection({
  polls,
  members,
  stops,
  actingMember,
  isTripClosed,
  onCreatePoll,
  onVotePoll,
  onTogglePollStatus,
  onDeletePoll,
}: ActivityPollsSectionProps) {
  const isAdmin = actingMember?.role === 'admin';

  const [showCreator, setShowCreator] = useState(false);
  const [question, setQuestion] = useState('');
  const [stopName, setStopName] = useState('');
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [optionInputs, setOptionInputs] = useState<string[]>(['', '', '']);
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [votingKey, setVotingKey] = useState<string | null>(null);
  const [statusBusyPollId, setStatusBusyPollId] = useState<string | null>(null);
  const [confirmDeletePoll, setConfirmDeletePoll] = useState<TripPoll | null>(null);
  const [deletingPoll, setDeletingPoll] = useState(false);

  const memberNameById = useMemo(
    () => new Map(members.map((m) => [m.id, m.name])),
    [members]
  );

  const uniqueStopNames = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const s of stops) {
      const clean = s.name.trim();
      if (!clean || seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      list.push(clean);
    }
    return list;
  }, [stops]);

  const resetCreator = () => {
    setQuestion('');
    setStopName('');
    setAllowMultiple(false);
    setOptionInputs(['', '', '']);
    setFormError(null);
    setShowCreator(false);
  };

  const handleOptionChange = (idx: number, val: string) => {
    setOptionInputs((prev) => prev.map((item, i) => (i === idx ? val : item)));
  };

  const handleAddOptionField = () => {
    if (optionInputs.length >= 8) return;
    setOptionInputs((prev) => [...prev, '']);
  };

  const handleRemoveOptionField = (idx: number) => {
    if (optionInputs.length <= 2) return;
    setOptionInputs((prev) => prev.filter((_, i) => i !== idx));
  };

  const handlePublishPoll = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedQuestion = question.trim();
    if (!trimmedQuestion) {
      setFormError('Enter an activity poll question.');
      return;
    }

    const seen = new Set<string>();
    const cleanOptions: string[] = [];
    for (const raw of optionInputs) {
      const clean = raw.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      cleanOptions.push(clean);
    }

    if (cleanOptions.length < 2) {
      setFormError('Enter at least 2 distinct activity options to publish a poll.');
      return;
    }

    setCreating(true);
    const ok = await onCreatePoll({
      question: trimmedQuestion,
      stopName: stopName.trim(),
      allowMultiple,
      options: cleanOptions,
    });
    setCreating(false);

    if (ok) {
      resetCreator();
    } else {
      setFormError('Could not publish poll. Verify inputs and try again.');
    }
  };

  const handleVote = async (pollId: string, optionId: string) => {
    if (isTripClosed || !actingMember) return;
    const key = `${pollId}:${optionId}`;
    setVotingKey(key);
    await onVotePoll(pollId, optionId);
    setVotingKey(null);
  };

  const handleToggleStatus = async (poll: TripPoll) => {
    if (isTripClosed) return;
    setStatusBusyPollId(poll.id);
    await onTogglePollStatus(poll.id, poll.status === 'open' ? 'closed' : 'open');
    setStatusBusyPollId(null);
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeletePoll) return;
    setDeletingPoll(true);
    const ok = await onDeletePoll(confirmDeletePoll.id);
    setDeletingPoll(false);
    if (ok) {
      setConfirmDeletePoll(null);
    }
  };

  return (
    <section className="surface-glass-card p-4 sm:p-5 space-y-5">
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5">
        <div>
          <h3 className="font-display text-xl font-bold tracking-tight text-[var(--ink-primary)]">
            Activity Polls ({polls.length})
          </h3>
          <p className="text-xs text-[var(--ink-secondary)] mt-0.5">
            Vote on excursions, sightseeing stops, and group activities before booking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {actingMember && (
            <span className="text-xs font-mono-tabular text-[var(--ink-secondary)]">
              Voting as <strong className="text-[var(--ink-primary)]">{actingMember.name}</strong>
            </span>
          )}
          {!isTripClosed && (
            <button
              type="button"
              onClick={() => setShowCreator((prev) => !prev)}
              className={`rounded-md inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                showCreator
                  ? 'border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                  : 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)] hover:bg-[var(--accent-bg-hover)]'
              }`}
            >
              {showCreator ? <CloseIcon className="w-3.5 h-3.5" /> : <PlusIcon className="w-3.5 h-3.5" />}
              {showCreator ? 'Cancel' : 'New Activity Poll'}
            </button>
          )}
        </div>
      </div>

      {/* Inline Create Activity Poll Form */}
      {showCreator && !isTripClosed && (
        <form
          onSubmit={handlePublishPoll}
          className="rounded-lg border border-[var(--accent-ink)] bg-[var(--bg-canvas)] p-4 sm:p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-display text-base font-bold text-[var(--ink-primary)]">
              Create an Activity Poll
            </h4>
            <span className="text-[11px] font-mono-tabular text-[var(--ink-secondary)]">
              Up to 8 options
            </span>
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-md border border-[var(--danger-ink)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--danger-ink)]"
            >
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6">
              <label
                htmlFor="poll-question"
                className="block text-xs font-medium text-[var(--ink-secondary)] mb-1"
              >
                Poll Question
              </label>
              <input
                id="poll-question"
                type="text"
                required
                maxLength={180}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="e.g. Which evening activity should we book in Jaipur?"
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[42px] text-base sm:text-sm text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
              />
            </div>

            <div className="md:col-span-3">
              <label
                htmlFor="poll-stop"
                className="block text-xs font-medium text-[var(--ink-secondary)] mb-1"
              >
                Stop / City (Optional)
              </label>
              <select
                id="poll-stop"
                value={stopName}
                onChange={(e) => setStopName(e.target.value)}
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[42px] text-base sm:text-sm text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
              >
                <option value="">General / Any Stop</option>
                {uniqueStopNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <span className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
                Selection Rule
              </span>
              <div className="grid grid-cols-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1 min-h-[42px]">
                <button
                  type="button"
                  onClick={() => setAllowMultiple(false)}
                  className={`rounded px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    !allowMultiple
                      ? 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  Single
                </button>
                <button
                  type="button"
                  onClick={() => setAllowMultiple(true)}
                  className={`rounded px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    allowMultiple
                      ? 'bg-[var(--accent-bg)] text-[var(--accent-on-bg)]'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  Multiple
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--ink-secondary)]">
                Activity Options
              </span>
              {optionInputs.length < 8 && (
                <button
                  type="button"
                  onClick={handleAddOptionField}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  Add Option
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {optionInputs.map((optVal, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    maxLength={100}
                    value={optVal}
                    onChange={(e) => handleOptionChange(idx, e.target.value)}
                    placeholder={
                      idx === 0
                        ? 'Option 1 (e.g. Sunset boat cruise)'
                        : idx === 1
                          ? 'Option 2 (e.g. Heritage fort tour)'
                          : `Option ${idx + 1} (optional)`
                    }
                    className="flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 min-h-[40px] text-base sm:text-sm text-[var(--ink-primary)] focus:outline-none focus:border-[var(--accent-ink)]"
                  />
                  {optionInputs.length > 2 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveOptionField(idx)}
                      aria-label={`Remove option ${idx + 1}`}
                      className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--danger-ink)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                    >
                      <CloseIcon className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={resetCreator}
              className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-4 py-2 min-h-[40px] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-md bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2 min-h-[40px] text-xs font-semibold hover:bg-[var(--accent-bg-hover)] transition-colors disabled:opacity-50 cursor-pointer"
            >
              {creating ? 'Publishing...' : 'Publish Poll'}
            </button>
          </div>
        </form>
      )}

      {/* Polls List / Empty State */}
      {polls.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-7 text-center space-y-3">
          <div className="space-y-1">
            <p className="text-sm font-medium text-[var(--ink-primary)]">No activity polls yet</p>
            <p className="text-xs text-[var(--ink-secondary)] max-w-md mx-auto">
              Create a quick poll to let everyone vote on excursions, dining spots, or departure
              timings.
            </p>
          </div>
          {!isTripClosed && !showCreator && (
            <button
              type="button"
              onClick={() => setShowCreator(true)}
              className="rounded-md inline-flex items-center gap-1.5 bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2 min-h-[40px] text-xs font-semibold hover:bg-[var(--accent-bg-hover)] transition-colors cursor-pointer"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Create First Activity Poll
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {polls.map((poll) => {
            const uniqueVoterIds = new Set<string>();
            let totalVotes = 0;
            let maxVotes = 0;
            for (const opt of poll.options) {
              totalVotes += opt.voterMemberIds.length;
              if (opt.voterMemberIds.length > maxVotes) {
                maxVotes = opt.voterMemberIds.length;
              }
              for (const mid of opt.voterMemberIds) {
                uniqueVoterIds.add(mid);
              }
            }

            const canManage =
              !isTripClosed &&
              Boolean(actingMember) &&
              (isAdmin || poll.createdByMemberId === actingMember?.id);
            const isLocked = isTripClosed || poll.status === 'closed';
            const pctDenominator = poll.allowMultiple
              ? Math.max(uniqueVoterIds.size, 1)
              : Math.max(totalVotes, 1);

            return (
              <article
                key={poll.id}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3.5">
                  {/* Poll Metadata + Owner/Admin Controls */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono-tabular text-[var(--ink-secondary)]">
                        {poll.stopName && (
                          <>
                            <span className="font-semibold text-[var(--accent-ink)]">
                              {poll.stopName}
                            </span>
                            <span className="text-[var(--border-strong)]" aria-hidden="true">
                              &middot;
                            </span>
                          </>
                        )}
                        <span>{poll.allowMultiple ? 'Multiple choice' : 'Single choice'}</span>
                        <span className="text-[var(--border-strong)]" aria-hidden="true">
                          &middot;
                        </span>
                        <span>
                          {uniqueVoterIds.size}/{members.length} voted
                        </span>
                        <span className="text-[var(--border-strong)]" aria-hidden="true">
                          &middot;
                        </span>
                        <span
                          className="font-semibold"
                          style={{
                            color:
                              poll.status === 'open' ? 'var(--sage-ink)' : 'var(--ink-muted)',
                          }}
                        >
                          {poll.status === 'open' ? 'Open' : 'Closed'}
                        </span>
                      </div>

                      <h4 className="font-display text-base sm:text-lg font-bold text-[var(--ink-primary)] [text-wrap:balance]">
                        {poll.question}
                      </h4>
                    </div>

                    {canManage && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={statusBusyPollId === poll.id}
                          onClick={() => handleToggleStatus(poll)}
                          className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 min-h-[34px] text-[11px] font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)] transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {statusBusyPollId === poll.id
                            ? 'Saving...'
                            : poll.status === 'open'
                              ? 'Close Poll'
                              : 'Reopen'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePoll(poll)}
                          aria-label={`Delete poll "${poll.question}"`}
                          className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1.5 min-h-[34px] min-w-[34px] inline-flex items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--danger-ink)] hover:bg-[var(--danger-tint)] transition-colors cursor-pointer"
                        >
                          <TrashIcon className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Vote Options */}
                  <div className="space-y-2">
                    {poll.options.map((opt) => {
                      const votes = opt.voterMemberIds.length;
                      const hasVotes = poll.allowMultiple ? uniqueVoterIds.size > 0 : totalVotes > 0;
                      const pct = hasVotes ? Math.round((votes / pctDenominator) * 100) : 0;
                      const isSelected = Boolean(
                        actingMember && opt.voterMemberIds.includes(actingMember.id)
                      );
                      const isLeading = votes > 0 && votes === maxVotes;
                      const isBusyThis = votingKey === `${poll.id}:${opt.id}`;

                      const voterNames = opt.voterMemberIds
                        .map((mid) => {
                          const name = memberNameById.get(mid) || 'Member';
                          return actingMember?.id === mid ? `${name} (You)` : name;
                        })
                        .join(', ');

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={isLocked || !actingMember || votingKey !== null}
                          onClick={() => handleVote(poll.id, opt.id)}
                          aria-pressed={isSelected}
                          className={`relative w-full text-left rounded-md border px-3.5 py-2.5 min-h-[46px] overflow-hidden transition-colors ${
                            isSelected
                              ? 'border-[var(--select-blue-bg)] bg-[var(--bg-surface)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                          } ${isLocked || !actingMember ? 'cursor-default opacity-85' : 'cursor-pointer'}`}
                        >
                          {/* Subtle proportional progress fill */}
                          <div
                            aria-hidden="true"
                            className="absolute inset-y-0 left-0 transition-opacity duration-150 pointer-events-none"
                            style={{
                              width: `${Math.min(100, pct)}%`,
                              backgroundColor: isSelected
                                ? 'var(--select-blue-tint)'
                                : 'var(--bg-subtle)',
                              opacity: isSelected ? 0.85 : 0.7,
                            }}
                          />

                          <div className="relative flex items-start justify-between gap-3">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <span
                                aria-hidden="true"
                                className={`mt-0.5 w-4 h-4 shrink-0 inline-flex items-center justify-center border transition-colors ${
                                  poll.allowMultiple ? 'rounded-[3px]' : 'rounded-full'
                                } ${
                                  isSelected
                                    ? 'border-[var(--select-blue-bg)] bg-[var(--select-blue-bg)] text-[var(--select-blue-on)]'
                                    : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]'
                                }`}
                              >
                                {isSelected && <CheckIcon className="w-2.5 h-2.5" />}
                              </span>

                              <div className="min-w-0">
                                <div className="flex flex-wrap items-baseline gap-2">
                                  <span
                                    className={`text-sm font-medium ${
                                      isSelected
                                        ? 'text-[var(--ink-primary)] font-semibold'
                                        : 'text-[var(--ink-primary)]'
                                    }`}
                                  >
                                    {opt.label}
                                  </span>
                                  {isLeading && (
                                    <span className="text-[11px] font-mono-tabular font-semibold text-[var(--sage-ink)]">
                                      Leading
                                    </span>
                                  )}
                                </div>
                                {voterNames && (
                                  <div className="text-[11px] text-[var(--ink-secondary)] mt-0.5">
                                    {voterNames}
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="text-right font-mono-tabular text-xs shrink-0 pt-0.5">
                              <span className="font-semibold text-[var(--ink-primary)]">
                                {isBusyThis ? '...' : votes}
                              </span>{' '}
                              <span className="text-[var(--ink-secondary)]">
                                ({pct}%)
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Card Footer Metadata */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--border-hairline)] text-[11px] text-[var(--ink-muted)] font-mono-tabular">
                  <span>Proposed by {poll.createdByName}</span>
                  <span>
                    {poll.status === 'closed'
                      ? 'Voting closed'
                      : isTripClosed
                        ? 'Trip closed'
                        : poll.allowMultiple
                          ? 'Click options to toggle votes'
                          : 'Click an option to vote or change'}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmDeletePoll)}
        title="Delete Activity Poll"
        description={
          confirmDeletePoll
            ? `Remove "${confirmDeletePoll.question}" and all recorded votes? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete Poll"
        tone="danger"
        busy={deletingPoll}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!deletingPoll) setConfirmDeletePoll(null);
        }}
      />
    </section>
  );
}

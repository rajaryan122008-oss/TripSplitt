import React from 'react';

export function TermsOfServiceView({ onBack }: { onBack: () => void }) {
  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-10 animate-panel-enter">
      <div className="surface-glass-card p-6 sm:p-10">
        <div className="flex flex-wrap items-center justify-between border-b border-[var(--border-hairline)] pb-5 mb-6 gap-4">
          <div>
            <p className="text-xs font-mono-tabular font-semibold text-[var(--accent-ink)]">
              Legal Document · Effective Dec 2026
            </p>
            <h1 className="font-display text-3xl font-bold text-[var(--ink-primary)] mt-1">
              Terms of Service
            </h1>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Back to Workspace
          </button>
        </div>

        <div className="space-y-6 text-sm leading-relaxed text-[var(--ink-primary)]">
          <section>
            <h2 className="font-display text-base font-bold mb-1.5">01. Purpose of Service</h2>
            <p className="text-[var(--ink-secondary)]">
              TripSplit provides a collaborative workspace for planning multi-stop travel itineraries,
              tracking group expenses with join and exit date rules, and computing simplified
              settlement recommendations. TripSplit records shared balances for informational
              coordination among trip participants and does not act as a bank, escrow agent, or
              payment processor.
            </p>
          </section>

          <section>
            <h2 className="font-display text-base font-bold mb-1.5">
              02. Collaborative Access and Roles
            </h2>
            <p className="text-[var(--ink-secondary)]">
              Trip Creators hold Trip Admin privileges, including adding or removing administrative
              roles, recording when members leave a trip early, overriding date-window expense
              inclusions, and closing or reopening trips. Anyone possessing a trip join code or
              shareable invite link may join an open trip and collaborate on stops and expenses. Keep
              join codes restricted to intended participants.
            </p>
          </section>

          <section>
            <h2 className="font-display text-base font-bold mb-1.5">
              03. Deterministic Ledger Math
            </h2>
            <p className="text-[var(--ink-secondary)]">
              All splits, minor-unit remainder allocations, net balances, and minimum-transfer
              settlement plans are calculated using deterministic integer arithmetic on your entered
              figures. Optional AI destination suggestions are advisory travel notes only and are
              never used to compute monetary splits or debts.
            </p>
          </section>

          <section>
            <h2 className="font-display text-base font-bold mb-1.5">
              04. Participant Responsibilities
            </h2>
            <p className="text-[var(--ink-secondary)]">
              Participants are responsible for verifying expense receipts, confirming exact or equal
              split selections, and executing actual peer-to-peer reimbursements outside the
              application. Marking a settlement transfer as paid inside TripSplit updates the shared
              checklist only.
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}

export function PrivacyPolicyView({ onBack }: { onBack: () => void }) {
  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 py-10 animate-panel-enter">
      <div className="surface-glass-card p-6 sm:p-10">
        <div className="flex flex-wrap items-center justify-between border-b border-[var(--border-hairline)] pb-5 mb-6 gap-4">
          <div>
            <p className="text-xs font-mono-tabular font-semibold text-[var(--accent-ink)]">
              Legal Document · Effective Dec 2026
            </p>
            <h1 className="font-display text-3xl font-bold text-[var(--ink-primary)] mt-1">
              Privacy Policy
            </h1>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 min-h-[40px] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Back to Workspace
          </button>
        </div>

        <div className="space-y-6 text-sm leading-relaxed text-[var(--ink-primary)]">
          <section>
            <h2 className="font-display text-base font-bold mb-1.5">01. Data We Store</h2>
            <p className="text-[var(--ink-secondary)]">
              TripSplit stores only the trip details you explicitly provide: trip titles, route stops,
              travel modes, member display names, join and exit timestamps, expense descriptions,
              amounts, and settlement completion records. We do not require personal phone numbers,
              bank credentials, or government identifiers.
            </p>
          </section>

          <section>
            <h2 className="font-display text-base font-bold mb-1.5">
              02. Real-Time Shared Visibility
            </h2>
            <p className="text-[var(--ink-secondary)]">
              Data saved inside a trip is visible to all participants who hold that trip join code or
              invite link, including live updates transmitted over server-sent event streams and
              entries recorded in the trip activity log.
            </p>
          </section>

          <section>
            <h2 className="font-display text-base font-bold mb-1.5">
              03. External AI Destination Requests
            </h2>
            <p className="text-[var(--ink-secondary)]">
              When you explicitly request local suggestions for a route stop, only the stop name,
              previous stop name, and leg travel mode are sent from our server to generate travel time,
              landmark, and food recommendations. Member names, expenses, and financial balances are
              never transmitted to external AI models.
            </p>
          </section>

          <section>
            <h2 className="font-display text-base font-bold mb-1.5">
              04. Session Tokens and Preferences
            </h2>
            <p className="text-[var(--ink-secondary)]">
              Active member session tokens are held strictly in browser memory for your current
              session rather than written to persistent browser storage. Your chosen color theme
              preference (light or dark mode) is saved locally in your browser.
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}

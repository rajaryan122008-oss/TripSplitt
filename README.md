# TripSplit

Collaborative multi-stop group trip planner, date-aware shared expense ledger, and deterministic debt-simplified settlement platform.

---

## 1. Project Overview

TripSplit coordinates group travel where members join mid-trip, leave early, share uneven bills, book hotels or transport in advance, and add or reorder intermediate stops along the way. Every financial calculation—split shares, member net balances, category and day analytics, and minimum-transfer debt simplification—runs deterministically in integer minor units (e.g., paise/cents, or whole yen for `JPY`) on shared TypeScript modules and persists in PostgreSQL (on Vercel / cloud Postgres) or built-in SQLite (locally / on persistent-disk hosts) with real-time Server-Sent Events (SSE) and polling synchronization.

---

## 2. Implemented Features

### A. Trip & Group Management
- **Trip Lifecycle & Metadata**: Create trips with name, origin, destination, start/end dates, and base currency (`INR`, `USD`, `EUR`, `GBP`, `JPY`, `AUD`, `SGD`) with currency-specific decimal precision (`0` decimals for `JPY`, `2` decimals for `INR`/`USD`/`EUR`/`GBP`/`AUD`/`SGD`, `3` decimals for 3-decimal ISO codes). Trip Admins can close or reopen trips in the Settlement tab (origin and destination also stay synced automatically when route stops change, and `PATCH /api/trips/:idOrCode` supports updating trip metadata via API).
- **Shareable Invite Links & Join Codes**: Unique trip codes (e.g. `RAJ-2026`), direct `/join/:code` links, one-click link copy, and downloadable invite QR codes that resolve cleanly on any mobile or desktop browser.
- **Timestamped Member Windows**: Joining records exact `joinedAt` timestamps; leaving or deactivation sets `leftAt` and `status = 'left'`. Real calendar dates (including leap years), valid 24-hour times, date-only inputs, and timezone offsets are strictly validated.
- **Duplicate Member Protection**: Rejects duplicate member names or emails on join (`409 Conflict`, case-insensitive).
- **Real-Time Persistence & Sync**: All members read and mutate the same shared database (PostgreSQL via `DATABASE_URL` or SQLite locally), receiving live updates via SSE (`/api/trips/:id/stream`) on Node servers and automatic version polling on serverless hosts like Vercel.

### B. Multi-Stop Route Planning
- **Origin, Destination & Unlimited Intermediate Stops**: Add, edit, insert between any two stops, delete (with confirmation dialog), and reorder stops with optimistic concurrency protection (`409 Conflict` on stale edits).
- **Per-Leg Travel Modes**: Separate travel mode stored for every consecutive stop pair (`Car / Cab`, `Bus`, `Train`, `Flight`, `Bike / Two-Wheeler`, `Walking`).
- **Stop Timing & Notes**: Planned arrival/departure timestamps (validated so departure is not earlier than arrival), duration labels, and stop notes, rendered in both an editable route timeline and an interactive SVG Route Schematic.

### C. Expense Tracking
- **Complete Entry Fields**: Title, optional description/notes, amount, category (`Stay`, `Food`, `Transport`, `Activities`, `Shopping`, `Other`), date/time, payer, pre-booked/fixed flag, and participant selection (with payer inclusion or exclusion).
- **Equal & Exact Splits**: Equal split with deterministic integer remainder distribution (zero rounding loss), or custom exact-amount split validated so participant shares sum strictly to the expense total.
- **Automatic Late-Joiner & Early-Exit Rules**: Members are excluded by default from expenses dated before their `joinedAt` or after their `leftAt`. Joining mid-trip never retroactively modifies previously logged expenses, while marking a member as left automatically recalculates later non-fixed equal splits (preserving exact splits and fixed advances).
- **Admin Explicit Inclusion**: Trip Admins can override date eligibility to explicitly include a late-joining or early-exiting member in a specific expense.
- **Validation & Idempotency**: Rejects zero, negative, non-numeric, non-integer minor units, out-of-bounds (`> 1e9` major units), and empty-participant entries; deduplicates double-submits via `clientRequestId` and guards against accidental identical re-submissions within 5 seconds.

### D. Live Balances
- **Paid vs. Consumed Breakdown**: Shows exact total paid, total consumed, and net balance (`paid - consumed`) per member.
- **Clear Directional Status**: Distinguishes members who **are owed money** (`+`) from those who **owe money** (`-`) or are **settled up** (`0`).
- **Self-Share Exclusion**: When the payer participates in an expense split, their own share cancels out in `paid - consumed` and never creates self-debt.

### E. Final Settlement & Analytics
- **Trip Closure & Analytics**: Admin closure (guarded by a confirmation dialog) and reopening generate total trip expenditure, average spend per active member (`averagePerActiveMemberMinor`, returning `0` / `N/A` when no members are active), paid vs. consumed comparison chart, category-wise breakdown chart, day-wise spending trend chart, and minimized settlement transfers.
- **Dedicated Payment Confirmation Screen**: Clicking **Mark as Paid** opens a dedicated confirmation view with transfer and balance breakdown and one-click return.
- **100% Deterministic Finance Engine**: All financial math executes in `src/shared/finance.ts` without any LLM involvement.

### F. Dashboard Overview & Safety UX
- **Trip Hub Portfolio Overview**: Groups, searches, and filters trips by lifecycle (`Active`, `Upcoming`, `Completed`), showing total tracked spending, settlement progress, and pending transfer counts across trips.
- **Confirmation Dialogs**: Explicit accessible confirmation modals before removing route stops, deleting expenses (with Undo option), or closing/finalizing a trip.

### G. Optional AI Place Research, Destination Thumbnails & Food Guides
- **Multi-Source Places & Food Discovery (Works With or Without an API Key)**: On-demand route stop guides (`/api/trips/:id/stops/:stopId/suggestions`) use database caching and a 3-tier pipeline:
  1. **Optional Gemini AI** (`@google/genai`, defaulting to `gemini-2.5-flash` via `GEMINI_MODEL`): When `GEMINI_API_KEY` is configured on the server, uses Google Search grounding with automatic fallback to structured JSON mode (15-second timeout per attempt).
  2. **Curated Guides & Live Wikivoyage Search**: When no API key is configured (or if Gemini is unavailable), resolves stops automatically via verified regional guides and live Wikivoyage listings using exact title matching, Wikivoyage Search, and Wikipedia canonical-title resolution.
  3. **Wikipedia GeoSearch Fallback**: For real towns, beaches, or valleys without dedicated Wikivoyage listings, locates verified nearby landmarks via Wikipedia GeoSearch and OpenStreetMap Nominatim. Unknown/unrecognized names return an explicit error rather than fabricated entries.
- **Destination Thumbnails**: Resolves destination-matched photography for trip cards with curated fallback imagery when offline.
- **Point-Wise Places & Food Guides**: Concise, point-wise recommendations covering **Attractions**, **Hidden Gems**, **Sightseeing**, **Food Spots**, and **Local Dishes**.

---

## 3. Extra Features

1. **In-App Payment Reminders & Notification Inbox**: Creditors can send one-click payment reminders from any pending settlement transfer, with deduplication while an unread reminder is pending and live updates to the cross-trip Notification Bell inbox.
2. **Day & Night Mode Switch**: Instant Light (Day) and Dark (Night) theme toggle in the header and footer, persisted in user preferences with print-friendly light styling.
3. **UPI Payment Method & Scannable QR Codes**: Members can store their UPI ID and/or upload a custom UPI QR image on their profile, copy UPI IDs with one click, open scannable `upi://pay` QR modals pre-filled with exact settlement amounts, and download payment QR PNGs.
4. **Dedicated Payment Confirmation Flow**: Marking a settlement transfer as paid or unpaid navigates into a dedicated confirmation view showing payer/payee details and net balance impact.
5. **Places & Food Guides (AI + Free Wikivoyage/Wikipedia Fallbacks)**: Server-side travel lookup (`/api/trips/:id/stops/:stopId/suggestions` and `/api/destination-image`) with database caching, timeout protection, and full support even without a Gemini API key.
6. **Interactive Activity Polls**: Single-choice and multi-choice polls in the Group tab with proportional progress bars, voter lists, and close/reopen/delete controls.
7. **Member Contact Details & Trip Invite QR**: Contact directory storing member email, phone, and notes, plus scannable Trip Invite QR modals.
8. **Group & Direct Messaging Board**: Group announcements and direct member-to-member messages.
9. **Cartographic SVG Route Schematic**: Interactive route strip displaying origin, intermediate stopovers, destination, and per-leg travel modes.
10. **CSV, PDF & Print Exports**: Download itemized CSV ledgers, formatted PDF trip reports (`jsPDF`, loaded on demand), copy plain-text settlement summaries, or print settlement sheets.
11. **Shared Audit Log**: Chronological activity feed recording route edits, member joins/exits, expense changes, and settlement confirmations.

---

## 4. Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4 (`@tailwindcss/vite`), `lucide-react` icons, `motion` transitions, custom SVG charts & Route Schematic, lazy-loaded route/workspace views, `qrcode`, and `jspdf`.
- **Backend**: Node.js `>=22.18.0`, Express 4, `tsx`, dual-mode persistence via PostgreSQL (`pg`, when `DATABASE_URL` is configured) or built-in `node:sqlite` (`DatabaseSync` in WAL mode with foreign keys), Vercel Serverless API (`api/index.js`, bundled from `server/vercel-entry.ts`), and SSE + version-polling synchronization.
- **Optional AI Research**: `@google/genai` server-side only (default model `gemini-2.5-flash`; never used for money calculations).
- **Testing**: Built-in `node:test` + `node:assert/strict` executed via `tsx --test` (25 automated unit & API integration tests).

---

## 5. Local Setup & Commands

**Prerequisites:** Node.js `>=22.18.0` (tested minimum supporting Vite 8, built-in `node:sqlite`, and unflagged `node server.ts`) and `npm` (authoritative lockfile: `package-lock.json`).

1. **Install dependencies**:
   ```bash
   npm ci
   ```
   *(Or `npm install` for local development.)*
2. **Configure environment** (optional for local SQLite):
   ```bash
   cp .env.example .env
   ```
3. **Start the development server** (runs Express + Vite middleware on port `3000`):
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`. The seeded multi-stop demo trip (`RAJ-2026`) is created automatically on first startup when the database is empty.
4. **Run automated edge-case & API tests**:
   ```bash
   npm test
   ```
5. **Type-check & production build**:
   ```bash
   npm run lint
   npm run build
   ```
6. **Run production server locally**:
   ```bash
   npm start
   ```

---

## 6. Environment Variables

Template provided in `.env.example` (placeholders only; `.env*` is gitignored and real keys must never be committed):

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Required on Vercel | `""` (uses SQLite) | PostgreSQL connection string (e.g. Neon, Supabase, or Vercel Postgres). Enables shared persistent storage across serverless invocations. |
| `SESSION_SECRET` | Required in prod | Ephemeral 32-byte hex key | HMAC-SHA256 secret signing member session tokens so active sessions work reliably across restarts and serverless invocations. |
| `GEMINI_API_KEY` | No | `""` | Optional server-side Gemini API key for stop place/food recommendations. Core app and financial math work fully without it. |
| `GEMINI_MODEL` | No | `gemini-2.5-flash` | Public Gemini model ID used for optional stop guides. |
| `APP_URL` | No | Auto-detected | Optional public HTTPS origin for invite QR links. Automatically detected from request headers and `VERCEL_PROJECT_PRODUCTION_URL` on Vercel. |
| `TRIPSPLIT_DB_PATH` | Optional (SQLite) | `./data/tripsplit.db` | SQLite database path when `DATABASE_URL` is not set. Point to a mounted persistent volume on Render/Railway. |
| `PORT` | No | `3000` | HTTP port bound by `server.ts` (`0.0.0.0`) on traditional Node hosts. |

---

## 7. Deployment & Database Persistence

### Option A: Deploy on Vercel (Recommended — Free Tier Ready)
TripSplit is configured out of the box for Vercel (`vercel.json` + `api/index.js`):
- **API & SPA / QR Invite Routing**: `vercel.json` builds the frontend into `dist/` and bundles `server/vercel-entry.ts` into `api/index.js` (`maxDuration: 30`), rewriting `/api/(.*)` to `/api/index` and all non-`/api/*` paths (including `/join/:code`, `/trip/:code`, `/terms`, `/privacy`) to `/index.html` so scanning any Trip Invite QR code on mobile or refreshing a deep link always returns `200`.
- **Database**: Attach a free PostgreSQL database (such as **Neon** from the Vercel Marketplace or **Supabase**) and set `DATABASE_URL` in Vercel Project Settings → Environment Variables. Tables and the seeded demo trip (`RAJ-2026`) initialize automatically on first request. Without `DATABASE_URL`/`POSTGRES_URL`, Vercel falls back to ephemeral `/tmp/tripsplit.db` SQLite storage, so newly created trips and shared invite links will not persist across serverless instances.
- **Required Vercel Environment Variables**:
  1. `DATABASE_URL` — PostgreSQL connection string (also auto-reads `POSTGRES_URL` if provisioned via Vercel Storage).
  2. `SESSION_SECRET` — Strong random 32+ char string (so signed member tokens remain valid across serverless cold starts).
  3. `GEMINI_API_KEY` *(optional)* — Server-side key for live Gemini AI stop guides (core app, financial math, and Wikivoyage/Wikipedia stop guides all work without it).
  4. `APP_URL` *(optional)* — Custom domain if desired (otherwise Vercel's live HTTPS domain is auto-detected for Invite QR links).
- **Sync Behavior on Vercel**: Serverless SSE endpoints return `204 No Content` cleanly without timing out, while automatic 4.5-second workspace version polling and focus/visibility sync keep all browsers updated.

### Option B: Deploy on Render, Railway, or Fly.io (Node + SQLite Persistent Disk)
When `DATABASE_URL` is omitted, TripSplit uses Node.js built-in **`node:sqlite` (`DatabaseSync`)** in WAL mode with foreign keys and `BEGIN IMMEDIATE` transactions:
- Attach a persistent disk/volume and set `TRIPSPLIT_DB_PATH` (e.g., `/var/data/tripsplit.db`) plus `SESSION_SECRET`.
- **Install**: `npm ci` · **Build**: `npm run build` · **Start**: `npm start` (`node server.ts` on `process.env.PORT || 3000`).

---

## 8. Financial & Date Algorithms (100% Deterministic)

### Currency Precision & Equal Splits (`src/shared/finance.ts`)
- Currency minor units scale dynamically by ISO currency precision (`JPY` = `0` decimals, `INR`/`USD`/`EUR`/`GBP`/`AUD`/`SGD` = `2` decimals, 3-decimal currencies like `KWD` = `3` decimals).
- `parseMajorToMinor(value, currency)` uses exact decimal string digit shifting (half-up) with no floating-point multiplication drift, bounded by `1,000,000,000` major units.
- `computeEqualSplits(amountMinor, memberIds)` sorts unique participant IDs and distributes `remainder = amountMinor - floor(amountMinor / n) * n` one minor unit at a time so `sum(splits) === amountMinor` always holds.

### Average Per Active Member
- `averagePerActiveMemberMinor` divides `totalTripMinor` strictly by `activeMemberCount` (members with `status === 'active'`), matching its label even when members leave early. When `activeMemberCount === 0`, it deterministically returns `0` (displayed as `N/A` in the UI and exports). `averagePerMemberMinor` is also computed across all members for reference.

### Date, Time & Timezone Validation
- Real calendar dates are verified against actual month lengths and leap-year rules (rejecting rollover dates like `2026-02-30`, `2025-02-29`, `2026-04-31`).
- Times enforce valid 24-hour ranges (`00:00`–`23:59:59`) and optional ISO offsets (`Z`, `±HH:mm`).
- Same-day join/leave boundaries include exact boundary timestamps (`expense === joinedAt` or `expense === leftAt`), treat date-only expenses on the join/leave calendar day as eligible, and compare explicit timezone offsets in true UTC milliseconds independent of server timezone.

### Minimum-Transfer Settlement Solver (`simplifyDebts`)
1. **Pass 1 (Exact Opposite Pair Reduction)**: Matches any debtor and creditor with identical magnitudes (`|debt| === credit`) in a single direct transfer.
2. **Pass 2 (Exact Minimum-Transfer Bitmask DP, `<= 14` remaining non-zero participants)**: Partitions the remaining non-zero participants into the maximum number `k` of disjoint zero-sum subsets, producing the mathematically minimal `m - k` transfers. For example, debtors `[-6, -4]` and creditors `[+3, +3, +2, +2]` deterministically partition into `(-6, +3, +3)` and `(-4, +2, +2)` for **4 transfers** instead of greedy's 5.
3. **Pass 3 (Bounded Greedy Fallback, `> 14` remaining non-zero participants)**: If more than 14 non-zero participants remain after Pass 1, falls back to deterministic largest-to-largest matching (at most `m - 1` transfers, strictly conserving all balances).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripsplit-test-'));
process.env.TRIPSPLIT_DB_PATH = path.join(tmpDir, 'test.db');
process.env.TRIPSPLIT_NO_LISTEN = '1';
process.env.SESSION_SECRET = 'tripsplit-test-secret-key';

const {
  EXACT_SETTLEMENT_MAX_PARTICIPANTS,
  computeEqualSplits,
  computeTripAnalytics,
  formatMinorAsDecimalString,
  formatMoney,
  formatMoneyExact,
  getCurrencyDecimals,
  getCurrencyScale,
  getMaxAmountMinor,
  getMemberWindowStatus,
  isValidCalendarDate,
  isValidDateTimeInput,
  parseMajorToMinor,
  simplifyDebts,
  toSafeMailtoHref,
} = await import('../src/shared/finance.ts');
const { buildUpiPayUri } = await import('../src/shared/upi.ts');
const {
  buildTripInviteUrl,
  normalizeBaseOrigin,
  resolveEffectiveShareOrigin,
} = await import('../src/shared/shareUrl.ts');
const {
  closeDb,
  convertSqlitePlaceholdersToPg,
  ensureDbReady,
  getFullTripData,
  listTripSummaries,
} = await import('../server/db.ts');
const { app } = await import('../server.ts');

let server: http.Server;
let baseUrl = '';

async function api(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; json: Record<string, any> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json()) as Record<string, any>;
  return { status: res.status, json };
}

async function createTripFixture(overrides: Record<string, unknown> = {}) {
  const res = await api('/api/trips', {
    method: 'POST',
    body: {
      name: 'Audit Test Expedition',
      origin: 'Delhi',
      destination: 'Udaipur',
      startDate: '2026-12-01',
      endDate: '2026-12-06',
      currency: 'INR',
      creatorName: 'Alice',
      initialTravelMode: 'train',
      ...overrides,
    },
  });
  assert.equal(res.status, 201);
  return {
    code: res.json.data.trip.joinCode as string,
    tripId: res.json.data.trip.id as string,
    adminId: res.json.memberId as string,
    adminToken: res.json.token as string,
    data: res.json.data,
  };
}

async function joinMemberFixture(
  code: string,
  name: string,
  joinedAt = '2026-12-01T09:00'
) {
  const res = await api(`/api/trips/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    body: { name, joinedAt },
  });
  assert.equal(res.status, 201);
  return {
    memberId: res.json.memberId as string,
    token: res.json.token as string,
    data: res.json.data,
  };
}

before(async () => {
  await ensureDbReady();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  await closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Mandatory Edge Case 1: Late joiner on Day 3 is excluded from Day 1-2 expenses unless Admin overrides', async () => {
  const fx = await createTripFixture({ name: 'Late Joiner Trip' });
  const bob = await joinMemberFixture(fx.code, 'Bob', '2026-12-01T09:00');
  const charlie = await joinMemberFixture(fx.code, 'Charlie', '2026-12-03T09:00');

  // Regular member tries to include Charlie in a Day 2 expense -> 403 Forbidden
  const memberOverrideAttempt = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: bob.token,
    body: {
      title: 'Day 2 Dinner',
      amountMinor: 300000,
      category: 'food',
      expenseDate: '2026-12-02T20:00',
      paidByMemberId: bob.memberId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId, charlie.memberId],
      overrideMemberIds: [charlie.memberId],
    },
  });
  assert.equal(memberOverrideAttempt.status, 403);

  // Admin logs Day 1 & Day 2 expenses without Charlie
  const day1 = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Day 1 Stay',
      amountMinor: 400000,
      category: 'stay',
      expenseDate: '2026-12-01T14:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(day1.status, 201);

  const day2 = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Day 2 Lunch',
      amountMinor: 200000,
      category: 'food',
      expenseDate: '2026-12-02T13:00',
      paidByMemberId: bob.memberId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(day2.status, 201);

  // Admin explicitly includes Charlie in a Day 2 pre-booked cab via override
  const day2Override = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Shared Day 2 Pre-booked Cab',
      amountMinor: 300000,
      category: 'transport',
      expenseDate: '2026-12-02T10:00',
      isFixedAdvance: true,
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId, charlie.memberId],
      overrideMemberIds: [charlie.memberId],
    },
  });
  assert.equal(day2Override.status, 201);

  const full = (await getFullTripData(fx.code))!;
  const analytics = computeTripAnalytics(
    full.members,
    full.expenses,
    full.trip.startDate,
    full.trip.endDate
  );
  const charlieSummary = analytics.memberSummaries.find((m) => m.memberId === charlie.memberId)!;
  // Charlie consumed ONLY 1/3 of 300000 = 100000 (not Day 1 Stay or Day 2 Lunch)
  assert.equal(charlieSummary.totalConsumedMinor, 100000);
});

test('Mandatory Edge Case 2: Early leaver on Day 4 is excluded from subsequent expenses & auto-adjusted', async () => {
  const fx = await createTripFixture({ name: 'Early Leave Trip' });
  const bob = await joinMemberFixture(fx.code, 'Bob', '2026-12-01T09:00');
  const dana = await joinMemberFixture(fx.code, 'Dana', '2026-12-01T09:30');

  // Fixed pre-booked ticket on Day 5 and regular Day 5 dinner logged before Dana marks left
  const fixedRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Pre-booked Resort Villa',
      amountMinor: 300000,
      category: 'stay',
      expenseDate: '2026-12-05T14:00',
      isFixedAdvance: true,
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId, dana.memberId],
    },
  });
  assert.equal(fixedRes.status, 201);

  const regularLaterRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Day 5 Group Dinner',
      amountMinor: 200000,
      category: 'food',
      expenseDate: '2026-12-05T20:00',
      isFixedAdvance: false,
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId, dana.memberId],
    },
  });
  assert.equal(regularLaterRes.status, 201);

  // Dana leaves on Day 4 at 12:00
  const leaveRes = await api(`/api/trips/${fx.code}/members/${dana.memberId}`, {
    method: 'PATCH',
    token: dana.token,
    body: { status: 'left', leftAt: '2026-12-04T12:00', recalculateLaterExpenses: true },
  });
  assert.equal(leaveRes.status, 200);

  // Subsequent expense trying to include Dana without Admin override must fail
  const blockedDay4Evening = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: bob.token,
    body: {
      title: 'Day 4 Evening Snacks',
      amountMinor: 150000,
      category: 'food',
      expenseDate: '2026-12-04T19:00',
      paidByMemberId: bob.memberId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId, dana.memberId],
    },
  });
  assert.equal(blockedDay4Evening.status, 400);

  // Check recalculated Day 5 dinner excludes Dana, while fixed advance keeps Dana
  const full = (await getFullTripData(fx.code))!;
  const dinner = full.expenses.find((e) => e.title === 'Day 5 Group Dinner')!;
  const villa = full.expenses.find((e) => e.title === 'Pre-booked Resort Villa')!;
  assert.equal(
    dinner.splits.some((s) => s.memberId === dana.memberId),
    false
  );
  assert.deepEqual(
    dinner.splits.map((s) => s.amountMinor),
    [100000, 100000]
  );
  assert.equal(
    villa.splits.some((s) => s.memberId === dana.memberId),
    true
  );
});

test('Mandatory Edge Case 3: Subset split among 2 out of 5 members only affects those 2', async () => {
  const fx = await createTripFixture({ name: 'Subset Split Trip' });
  const m2 = await joinMemberFixture(fx.code, 'M2');
  const m3 = await joinMemberFixture(fx.code, 'M3');
  const m4 = await joinMemberFixture(fx.code, 'M4');
  const m5 = await joinMemberFixture(fx.code, 'M5');

  const res = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Museum Tickets for 2',
      amountMinor: 100000, // ₹1,000
      category: 'activities',
      expenseDate: '2026-12-02T11:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [m2.memberId, m3.memberId],
    },
  });
  assert.equal(res.status, 201);

  const full = res.json.data;
  const analytics = computeTripAnalytics(
    full.members,
    full.expenses,
    full.trip.startDate,
    full.trip.endDate
  );
  const byId = new Map(analytics.memberSummaries.map((s) => [s.memberId, s]));
  assert.equal(byId.get(fx.adminId)!.totalPaidMinor, 100000);
  assert.equal(byId.get(fx.adminId)!.totalConsumedMinor, 0);
  assert.equal(byId.get(m2.memberId)!.totalConsumedMinor, 50000);
  assert.equal(byId.get(m3.memberId)!.totalConsumedMinor, 50000);
  assert.equal(byId.get(m4.memberId)!.totalConsumedMinor, 0);
  assert.equal(byId.get(m5.memberId)!.totalConsumedMinor, 0);
});

test('Mandatory Edge Case 4: Payer included in split does not owe self and gets accurate net', async () => {
  const fx = await createTripFixture({ name: 'Self Share Trip' });
  const bob = await joinMemberFixture(fx.code, 'Bob');
  const cara = await joinMemberFixture(fx.code, 'Cara');

  const res = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Shared Cab',
      amountMinor: 90000, // ₹900 among 3 including payer Alice
      category: 'transport',
      expenseDate: '2026-12-02T10:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId, cara.memberId],
    },
  });
  assert.equal(res.status, 201);

  const full = res.json.data;
  const analytics = computeTripAnalytics(
    full.members,
    full.expenses,
    full.trip.startDate,
    full.trip.endDate
  );
  const alice = analytics.memberSummaries.find((s) => s.memberId === fx.adminId)!;
  assert.equal(alice.totalPaidMinor, 90000);
  assert.equal(alice.totalConsumedMinor, 30000);
  assert.equal(alice.netBalanceMinor, 60000);
  // Only 2 transfers (Bob -> Alice 300, Cara -> Alice 300), never Alice -> Alice
  assert.equal(analytics.simplifiedSettlements.length, 2);
  assert.equal(
    analytics.simplifiedSettlements.some((t) => t.fromMemberId === t.toMemberId),
    false
  );
});

test('Mandatory Edge Case 5: ₹100 split equally among 3 adds up to exactly ₹100.00', async () => {
  const splits = computeEqualSplits(10000, ['m1', 'm2', 'm3']);
  assert.deepEqual(
    splits.map((s) => s.amountMinor),
    [3334, 3333, 3333]
  );
  const sum = splits.reduce((acc, s) => acc + s.amountMinor, 0);
  assert.equal(sum, 10000);

  // Also test via HTTP API persistence
  const fx = await createTripFixture({ name: 'Rounding Trip' });
  const b = await joinMemberFixture(fx.code, 'B');
  const c = await joinMemberFixture(fx.code, 'C');

  const res = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Chai & Samosas',
      amountMinor: 10000,
      category: 'food',
      expenseDate: '2026-12-02T17:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, b.memberId, c.memberId],
    },
  });
  assert.equal(res.status, 201);
  const exp = res.json.data.expenses[0];
  const persistedSum = exp.splits.reduce(
    (acc: number, s: { amountMinor: number }) => acc + s.amountMinor,
    0
  );
  assert.equal(persistedSum, 10000);
});

test('Mandatory Edge Case 6: Circular debts (A -> B -> C -> A) simplify cleanly', async () => {
  const fx = await createTripFixture({ name: 'Circular Debt Trip' });
  const b = await joinMemberFixture(fx.code, 'B');
  const c = await joinMemberFixture(fx.code, 'C');

  // A pays ₹500 for B alone (B owes A 500)
  await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'A for B',
      amountMinor: 50000,
      category: 'food',
      expenseDate: '2026-12-02T12:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [b.memberId],
    },
  });
  // B pays ₹500 for C alone (C owes B 500)
  await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: b.token,
    body: {
      title: 'B for C',
      amountMinor: 50000,
      category: 'food',
      expenseDate: '2026-12-02T14:00',
      paidByMemberId: b.memberId,
      splitType: 'equal',
      participantIds: [c.memberId],
    },
  });
  // C pays ₹500 for A alone (A owes C 500)
  await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: c.token,
    body: {
      title: 'C for A',
      amountMinor: 50000,
      category: 'food',
      expenseDate: '2026-12-02T16:00',
      paidByMemberId: c.memberId,
      splitType: 'equal',
      participantIds: [fx.adminId],
    },
  });

  const full = (await getFullTripData(fx.code))!;
  const analytics = computeTripAnalytics(
    full.members,
    full.expenses,
    full.trip.startDate,
    full.trip.endDate
  );
  assert.equal(analytics.rawPairwiseTransferCount, 3);
  assert.equal(analytics.simplifiedSettlements.length, 0);

  // Asymmetric cycle check via simplifyDebts: A net +500, B net -200, C net -300 -> only 2 transfers
  const asym = simplifyDebts([
    {
      memberId: 'a',
      name: 'A',
      role: 'admin',
      status: 'active',
      totalPaidMinor: 1000,
      totalConsumedMinor: 500,
      netBalanceMinor: 500,
      expenseCountPaid: 1,
      expenseCountParticipated: 1,
    },
    {
      memberId: 'b',
      name: 'B',
      role: 'member',
      status: 'active',
      totalPaidMinor: 300,
      totalConsumedMinor: 500,
      netBalanceMinor: -200,
      expenseCountPaid: 1,
      expenseCountParticipated: 1,
    },
    {
      memberId: 'c',
      name: 'C',
      role: 'member',
      status: 'active',
      totalPaidMinor: 200,
      totalConsumedMinor: 500,
      netBalanceMinor: -300,
      expenseCountPaid: 1,
      expenseCountParticipated: 1,
    },
  ]);
  assert.equal(asym.length, 2);
  assert.equal(
    asym.reduce((sum, t) => sum + t.amountMinor, 0),
    500
  );
});

test('Mandatory Edge Case 7: Concurrent editing prevents silent overwrites via optimistic concurrency', async () => {
  const fx = await createTripFixture({ name: 'Concurrency Trip' });
  const bob = await joinMemberFixture(fx.code, 'Bob');

  // Create an expense
  const created = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Hotel Deposit',
      amountMinor: 500000,
      category: 'stay',
      expenseDate: '2026-12-01T15:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  const expense = created.json.data.expenses[0];
  const initialUpdatedAt = expense.updatedAt;
  const initialVersion = created.json.data.trip.version;

  // User 1 updates expense successfully
  const user1Edit = await api(`/api/trips/${fx.code}/expenses/${expense.id}`, {
    method: 'PATCH',
    token: fx.adminToken,
    body: {
      expectedUpdatedAt: initialUpdatedAt,
      title: 'Hotel Deposit Revised',
      amountMinor: 550000,
      category: 'stay',
      expenseDate: '2026-12-01T15:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(user1Edit.status, 200);

  // User 2 submits concurrent edit with stale expectedUpdatedAt -> 409 Conflict
  const user2StaleEdit = await api(`/api/trips/${fx.code}/expenses/${expense.id}`, {
    method: 'PATCH',
    token: bob.token,
    body: {
      expectedUpdatedAt: initialUpdatedAt,
      title: 'Overwritten Title',
      amountMinor: 999900,
      category: 'stay',
      expenseDate: '2026-12-01T15:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(user2StaleEdit.status, 409);
  assert.equal(user2StaleEdit.json.data.expenses[0].title, 'Hotel Deposit Revised');

  // User 2 tries concurrent DELETE with stale expectedUpdatedAt -> 409 Conflict
  const user2StaleDelete = await api(`/api/trips/${fx.code}/expenses/${expense.id}`, {
    method: 'DELETE',
    token: bob.token,
    body: { expectedUpdatedAt: initialUpdatedAt },
  });
  assert.equal(user2StaleDelete.status, 409);

  // Route concurrent stop insertion with stale expectedVersion -> 409 Conflict
  const staleStopAdd = await api(`/api/trips/${fx.code}/stops`, {
    method: 'POST',
    token: bob.token,
    body: {
      name: 'Jaipur',
      insertAtPosition: 1,
      travelModeToNext: 'bus',
      expectedVersion: initialVersion,
    },
  });
  assert.equal(staleStopAdd.status, 409);
});

test('Mandatory Edge Case 8 & 9: Inserting stop between stops preserves segments & changing travel mode persists', async () => {
  const fx = await createTripFixture({
    name: 'Route Integrity Trip',
    origin: 'Delhi',
    destination: 'Udaipur',
    initialTravelMode: 'train',
  });

  // Insert Jaipur at position 1 (between Delhi and Udaipur) with bus mode to next
  const v1 = fx.data.trip.version;
  const insertJaipur = await api(`/api/trips/${fx.code}/stops`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      name: 'Jaipur',
      insertAtPosition: 1,
      travelModeToNext: 'bus',
      durationLabel: '2 nights',
      expectedVersion: v1,
    },
  });
  assert.equal(insertJaipur.status, 201);

  let stops = insertJaipur.json.data.stops;
  assert.deepEqual(
    stops.map((s: any) => [s.position, s.name, s.stopType, s.travelModeToNext]),
    [
      [0, 'Delhi', 'origin', 'train'],
      [1, 'Jaipur', 'intermediate', 'bus'],
      [2, 'Udaipur', 'destination', null],
    ]
  );

  // Change Delhi -> Jaipur mode from train to flight
  const delhiId = stops[0].id;
  const modeUpdate = await api(`/api/trips/${fx.code}/stops/${delhiId}`, {
    method: 'PATCH',
    token: fx.adminToken,
    body: {
      travelModeToNext: 'flight',
      expectedVersion: insertJaipur.json.data.trip.version,
    },
  });
  assert.equal(modeUpdate.status, 200);

  // Append a new final destination 'Mount Abu' via flight from Udaipur
  const appendDest = await api(`/api/trips/${fx.code}/stops`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      name: 'Mount Abu',
      insertAtPosition: 3,
      travelModeToNext: 'car_cab',
      expectedVersion: modeUpdate.json.data.trip.version,
    },
  });
  assert.equal(appendDest.status, 201);

  // Fresh GET (simulating page refresh) must reflect persisted travel modes and stop order
  const refreshed = await api(`/api/trips/${fx.code}`);
  assert.equal(refreshed.status, 200);
  stops = refreshed.json.data.stops;
  assert.deepEqual(
    stops.map((s: any) => [s.position, s.name, s.stopType, s.travelModeToNext]),
    [
      [0, 'Delhi', 'origin', 'flight'],
      [1, 'Jaipur', 'intermediate', 'bus'],
      [2, 'Udaipur', 'intermediate', 'car_cab'],
      [3, 'Mount Abu', 'destination', null],
    ]
  );
  assert.equal(refreshed.json.data.trip.origin, 'Delhi');
  assert.equal(refreshed.json.data.trip.destination, 'Mount Abu');
});

test('Additional Edge Cases 1-7: Amount bounds, empty splits, duplicates, date windows & exact mismatch', async () => {
  const fx = await createTripFixture({ name: 'Validation Matrix Trip' });
  const bob = await joinMemberFixture(fx.code, 'Bob', '2026-12-03T10:00');

  // 1. Zero, negative, invalid, and huge amounts
  for (const badAmount of [0, -500, 'abc', 1e20, 999_999_999_999]) {
    const res = await api(`/api/trips/${fx.code}/expenses`, {
      method: 'POST',
      token: fx.adminToken,
      body: {
        title: 'Bad Amount',
        amountMinor: badAmount,
        category: 'food',
        expenseDate: '2026-12-04T12:00',
        paidByMemberId: fx.adminId,
        splitType: 'equal',
        participantIds: [fx.adminId],
      },
    });
    assert.equal(res.status, 400);
  }
  assert.equal(parseMajorToMinor('999999999999999999'), 0);
  assert.equal(parseMajorToMinor('-100'), 0);
  assert.equal(parseMajorToMinor('0'), 0);

  // 2. Empty participant lists
  const emptyEqual = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'No Participants',
      amountMinor: 10000,
      category: 'food',
      expenseDate: '2026-12-04T12:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [],
    },
  });
  assert.equal(emptyEqual.status, 400);

  const emptyExact = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Zero Exact',
      amountMinor: 10000,
      category: 'food',
      expenseDate: '2026-12-04T12:00',
      paidByMemberId: fx.adminId,
      splitType: 'exact',
      exactSplits: [{ memberId: fx.adminId, amountMinor: 0 }],
    },
  });
  assert.equal(emptyExact.status, 400);

  // 3a. Duplicate member rejection
  const dupMember = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: 'bob', joinedAt: '2026-12-03T10:00' },
  });
  assert.equal(dupMember.status, 409);

  // 3b. Duplicate expense idempotency (clientRequestId) + rapid duplicate guard
  const reqId = 'req-unique-123';
  const firstPost = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Cafe Coffee',
      amountMinor: 25000,
      category: 'food',
      expenseDate: '2026-12-04T11:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
      clientRequestId: reqId,
    },
  });
  assert.equal(firstPost.status, 201);

  const retryPost = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Cafe Coffee',
      amountMinor: 25000,
      category: 'food',
      expenseDate: '2026-12-04T11:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
      clientRequestId: reqId,
    },
  });
  assert.equal(retryPost.status, 200);
  assert.equal(retryPost.json.data.expenses.length, 1);

  const rapidDuplicate = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Cafe Coffee',
      amountMinor: 25000,
      category: 'food',
      expenseDate: '2026-12-04T11:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(rapidDuplicate.status, 409);

  // 4 & 5. Intra-day before join (Bob joined 12-03T10:00, expense at 12-03T08:00) -> 400
  const beforeJoinSameDay = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Early Breakfast',
      amountMinor: 10000,
      category: 'food',
      expenseDate: '2026-12-03T08:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(beforeJoinSameDay.status, 400);

  // 6. Leave date earlier than join date -> 400; intra-day after leave -> 400
  const invalidLeave = await api(`/api/trips/${fx.code}/members/${bob.memberId}`, {
    method: 'PATCH',
    token: bob.token,
    body: { status: 'left', leftAt: '2026-12-02T10:00' },
  });
  assert.equal(invalidLeave.status, 400);

  const validLeave = await api(`/api/trips/${fx.code}/members/${bob.memberId}`, {
    method: 'PATCH',
    token: bob.token,
    body: { status: 'left', leftAt: '2026-12-05T14:00' },
  });
  assert.equal(validLeave.status, 200);

  const afterLeaveWin = getMemberWindowStatus(
    validLeave.json.data.members.find((m: any) => m.id === bob.memberId),
    '2026-12-05T16:00'
  );
  assert.equal(afterLeaveWin.eligible, false);

  // 7. Exact split sum mismatch -> 400
  const exactMismatch = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Mismatched Exact',
      amountMinor: 10000,
      category: 'food',
      expenseDate: '2026-12-04T15:00',
      paidByMemberId: fx.adminId,
      splitType: 'exact',
      exactSplits: [
        { memberId: fx.adminId, amountMinor: 6000 },
        { memberId: bob.memberId, amountMinor: 3000 },
      ],
    },
  });
  assert.equal(exactMismatch.status, 400);
});

test('Additional Edge Cases 8-13: Multi-currency, invalid links, RBAC, closing & reopening trips', async () => {
  // 8. Multi-currency formatting & validation
  assert.equal(formatMoney(10000000, 'USD'), '$100,000');
  assert.equal(formatMoneyExact(12345678, 'USD'), '$123,456.78');
  assert.equal(formatMoneyExact(12345678, 'INR'), '₹1,23,456.78');

  const badCurrency = await api('/api/trips', {
    method: 'POST',
    body: {
      name: 'Bad Currency',
      origin: 'NYC',
      destination: 'Boston',
      startDate: '2026-12-10',
      endDate: '2026-12-12',
      currency: 'INVALID',
      creatorName: 'Alex',
    },
  });
  assert.equal(badCurrency.status, 400);

  const usdFx = await createTripFixture({
    name: 'US Roadtrip',
    origin: 'San Francisco',
    destination: 'Los Angeles',
    currency: 'USD',
    creatorName: 'Alex',
  });
  const sam = await joinMemberFixture(usdFx.code, 'Sam');

  // 10. Invalid / expired join link
  const missingTrip = await api('/api/trips/NOPE-9999');
  assert.equal(missingTrip.status, 404);
  const joinMissing = await api('/api/trips/NOPE-9999/join', {
    method: 'POST',
    body: { name: 'Ghost' },
  });
  assert.equal(joinMissing.status, 404);

  // 11. Unauthorized Admin actions by regular member & unauthenticated calls
  const unauthExp = await api(`/api/trips/${usdFx.code}/expenses`, {
    method: 'POST',
    body: {
      title: 'Anon',
      amountMinor: 5000,
      category: 'food',
      expenseDate: '2026-12-02T12:00',
      paidByMemberId: usdFx.adminId,
      splitType: 'equal',
      participantIds: [usdFx.adminId],
    },
  });
  assert.equal(unauthExp.status, 401);

  const memberPromote = await api(`/api/trips/${usdFx.code}/members/${sam.memberId}`, {
    method: 'PATCH',
    token: sam.token,
    body: { role: 'admin' },
  });
  assert.equal(memberPromote.status, 403);

  const memberClose = await api(`/api/trips/${usdFx.code}`, {
    method: 'PATCH',
    token: sam.token,
    body: { status: 'closed' },
  });
  assert.equal(memberClose.status, 403);

  const memberEditAdminContact = await api(
    `/api/trips/${usdFx.code}/members/${usdFx.adminId}/contact`,
    {
      method: 'PATCH',
      token: sam.token,
      body: { email: 'hacked@example.com' },
    }
  );
  assert.equal(memberEditAdminContact.status, 403);

  // Sole Admin cannot demote self
  const demoteSoleAdmin = await api(`/api/trips/${usdFx.code}/members/${usdFx.adminId}`, {
    method: 'PATCH',
    token: usdFx.adminToken,
    body: { role: 'member' },
  });
  assert.equal(demoteSoleAdmin.status, 400);

  // 12. Log expense -> close trip with outstanding balance -> summary shows pending transfer
  await api(`/api/trips/${usdFx.code}/expenses`, {
    method: 'POST',
    token: usdFx.adminToken,
    body: {
      title: 'Roadtrip Gas',
      amountMinor: 10000, // $100
      category: 'transport',
      expenseDate: '2026-12-02T14:00',
      paidByMemberId: usdFx.adminId,
      splitType: 'equal',
      participantIds: [usdFx.adminId, sam.memberId],
    },
  });

  const closed = await api(`/api/trips/${usdFx.code}`, {
    method: 'PATCH',
    token: usdFx.adminToken,
    body: { status: 'closed' },
  });
  assert.equal(closed.status, 200);
  assert.equal(closed.json.data.trip.status, 'closed');
  assert.ok(closed.json.data.trip.closedAt);

  const summaries = await listTripSummaries();
  const usdSummary = summaries.find((t) => t.joinCode === usdFx.code)!;
  assert.equal(usdSummary.pendingTransferCount, 1);
  assert.equal(usdSummary.pendingTransferMinor, 5000);

  // 13. Closed trip blocks new expenses/stops/joins, allows marking settlement paid, and reopens cleanly
  const blockedClosedExpense = await api(`/api/trips/${usdFx.code}/expenses`, {
    method: 'POST',
    token: usdFx.adminToken,
    body: {
      title: 'Blocked Dinner',
      amountMinor: 4000,
      category: 'food',
      expenseDate: '2026-12-03T19:00',
      paidByMemberId: usdFx.adminId,
      splitType: 'equal',
      participantIds: [usdFx.adminId, sam.memberId],
    },
  });
  assert.equal(blockedClosedExpense.status, 400);

  const blockedClosedJoin = await api(`/api/trips/${usdFx.code}/join`, {
    method: 'POST',
    body: { name: 'Latecomer' },
  });
  assert.equal(blockedClosedJoin.status, 400);

  const settlePaid = await api(`/api/trips/${usdFx.code}/settlements/toggle`, {
    method: 'POST',
    token: sam.token,
    body: {
      fromMemberId: sam.memberId,
      toMemberId: usdFx.adminId,
      amountMinor: 5000,
      desiredPaid: true,
    },
  });
  assert.equal(settlePaid.status, 200);
  assert.equal(settlePaid.json.data.settlementRecords.length, 1);

  const reopened = await api(`/api/trips/${usdFx.code}`, {
    method: 'PATCH',
    token: usdFx.adminToken,
    body: { status: 'active' },
  });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.json.data.trip.status, 'active');
  assert.equal(reopened.json.data.trip.closedAt, null);

  const afterReopenExpense = await api(`/api/trips/${usdFx.code}/expenses`, {
    method: 'POST',
    token: usdFx.adminToken,
    body: {
      title: 'Reopened Coffee',
      amountMinor: 1200,
      category: 'food',
      expenseDate: '2026-12-03T10:00',
      paidByMemberId: usdFx.adminId,
      splitType: 'equal',
      participantIds: [usdFx.adminId, sam.memberId],
    },
  });
  assert.equal(afterReopenExpense.status, 201);
});

test('Real-time SSE stream broadcasts expense mutations to connected clients', async () => {
  const fx = await createTripFixture({ name: 'SSE Live Trip' });
  const received: string[] = [];

  await new Promise<void>((resolve, reject) => {
    const req = http.get(`${baseUrl}/api/trips/${fx.code}/stream`, (res) => {
      assert.equal(res.statusCode, 200);
      res.setEncoding('utf8');
      let buffer = '';

      res.on('data', async (chunk: string) => {
        buffer += chunk;
        if (buffer.includes('event: connected') && !received.includes('connected')) {
          received.push('connected');
          const postRes = await api(`/api/trips/${fx.code}/expenses`, {
            method: 'POST',
            token: fx.adminToken,
            body: {
              title: 'SSE Synced Train Ticket',
              amountMinor: 150000,
              category: 'transport',
              expenseDate: '2026-12-01T09:00',
              paidByMemberId: fx.adminId,
              splitType: 'equal',
              participantIds: [fx.adminId],
            },
          });
          assert.equal(postRes.status, 201);
        }
        if (buffer.includes('event: trip_update') && buffer.includes('SSE Synced Train Ticket')) {
          received.push('trip_update');
          req.destroy();
          resolve();
        }
      });
      res.on('error', reject);
    });
    req.on('error', (err) => {
      if (!received.includes('trip_update')) reject(err);
    });
  });

  assert.deepEqual(received, ['connected', 'trip_update']);
});

test('Activity Polls: Demo trip includes seeded polls & voting/permissions persist accurately', async () => {
  // 1. Verify RAJ-2026 demo trip includes seeded activity polls and votes
  const demoRes = await api('/api/trips/RAJ-2026');
  assert.equal(demoRes.status, 200);
  const demoPolls = demoRes.json.data.polls as Array<any>;
  assert.ok(demoPolls.length >= 2, 'Expected demo trip RAJ-2026 to have at least 2 seeded activity polls');
  const sunsetPoll = demoPolls.find((p) => p.id === 'poll_demo_sunset');
  assert.ok(sunsetPoll);
  assert.equal(sunsetPoll.allowMultiple, false);
  const nahargarhOpt = sunsetPoll.options.find((o: any) => o.id === 'popt_nahargarh');
  assert.ok(nahargarhOpt.voterMemberIds.includes('mem_aman'));
  assert.ok(nahargarhOpt.voterMemberIds.includes('mem_riya'));

  // 2. Create fresh trip and verify poll validation, voting, closing, and deletion
  const fx = await createTripFixture({ name: 'Activity Poll Trip' });
  const bob = await joinMemberFixture(fx.code, 'Bob', '2026-12-01T09:00');
  const carol = await joinMemberFixture(fx.code, 'Carol', '2026-12-01T09:30');

  // Validation: fewer than 2 distinct options rejected
  const invalidPoll = await api(`/api/trips/${fx.code}/polls`, {
    method: 'POST',
    token: bob.token,
    body: {
      question: 'Single option poll?',
      stopName: 'Jaipur',
      allowMultiple: false,
      options: ['Fort Walk', 'fort walk'],
    },
  });
  assert.equal(invalidPoll.status, 400);

  // Create single-choice poll as Bob
  const singleRes = await api(`/api/trips/${fx.code}/polls`, {
    method: 'POST',
    token: bob.token,
    body: {
      question: 'Which Jaipur morning activity?',
      stopName: 'Jaipur',
      allowMultiple: false,
      options: ['Amber Fort Jeep', 'Hawa Mahal Heritage Walk', 'Jal Mahal Sunrise'],
    },
  });
  assert.equal(singleRes.status, 201);
  const pollId = singleRes.json.pollId as string;
  const createdPoll = singleRes.json.data.polls.find((p: any) => p.id === pollId);
  assert.equal(createdPoll.options.length, 3);

  const opt0 = createdPoll.options[0].id as string;
  const opt1 = createdPoll.options[1].id as string;

  // Alice votes opt0, then switches to opt1 -> single-choice replaces prior vote
  const voteA0 = await api(`/api/trips/${fx.code}/polls/${pollId}/vote`, {
    method: 'POST',
    token: fx.adminToken,
    body: { optionId: opt0 },
  });
  assert.equal(voteA0.status, 200);
  const voteA1 = await api(`/api/trips/${fx.code}/polls/${pollId}/vote`, {
    method: 'POST',
    token: fx.adminToken,
    body: { optionId: opt1 },
  });
  assert.equal(voteA1.status, 200);
  const pollAfterSwitch = voteA1.json.data.polls.find((p: any) => p.id === pollId);
  assert.deepEqual(pollAfterSwitch.options[0].voterMemberIds, []);
  assert.deepEqual(pollAfterSwitch.options[1].voterMemberIds, [fx.adminId]);

  // Clicking opt1 again toggles Alice's vote off
  const unvoteA1 = await api(`/api/trips/${fx.code}/polls/${pollId}/vote`, {
    method: 'POST',
    token: fx.adminToken,
    body: { optionId: opt1 },
  });
  assert.equal(unvoteA1.status, 200);
  const pollAfterUnvote = unvoteA1.json.data.polls.find((p: any) => p.id === pollId);
  assert.deepEqual(pollAfterUnvote.options[1].voterMemberIds, []);

  // Carol (neither creator nor admin) cannot close Bob's poll -> 403
  const forbiddenClose = await api(`/api/trips/${fx.code}/polls/${pollId}`, {
    method: 'PATCH',
    token: carol.token,
    body: { status: 'closed' },
  });
  assert.equal(forbiddenClose.status, 403);

  // Bob (creator) closes poll -> subsequent votes blocked (400)
  const bobClose = await api(`/api/trips/${fx.code}/polls/${pollId}`, {
    method: 'PATCH',
    token: bob.token,
    body: { status: 'closed' },
  });
  assert.equal(bobClose.status, 200);
  const voteClosed = await api(`/api/trips/${fx.code}/polls/${pollId}/vote`, {
    method: 'POST',
    token: carol.token,
    body: { optionId: opt0 },
  });
  assert.equal(voteClosed.status, 400);

  // Create multi-choice poll as Alice -> Carol votes for 2 options simultaneously
  const multiRes = await api(`/api/trips/${fx.code}/polls`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      question: 'Pick all Udaipur activities you want to do',
      stopName: 'Udaipur',
      allowMultiple: true,
      options: ['Boat Ride', 'City Palace', 'Folk Show'],
    },
  });
  assert.equal(multiRes.status, 201);
  const multiId = multiRes.json.pollId as string;
  const multiPoll = multiRes.json.data.polls.find((p: any) => p.id === multiId);
  await api(`/api/trips/${fx.code}/polls/${multiId}/vote`, {
    method: 'POST',
    token: carol.token,
    body: { optionId: multiPoll.options[0].id },
  });
  const mVote2 = await api(`/api/trips/${fx.code}/polls/${multiId}/vote`, {
    method: 'POST',
    token: carol.token,
    body: { optionId: multiPoll.options[2].id },
  });
  const updatedMulti = mVote2.json.data.polls.find((p: any) => p.id === multiId);
  assert.deepEqual(updatedMulti.options[0].voterMemberIds, [carol.memberId]);
  assert.deepEqual(updatedMulti.options[2].voterMemberIds, [carol.memberId]);

  // Admin can delete Bob's closed poll cleanly
  const adminDel = await api(`/api/trips/${fx.code}/polls/${pollId}`, {
    method: 'DELETE',
    token: fx.adminToken,
  });
  assert.equal(adminDel.status, 200);
  assert.equal(
    adminDel.json.data.polls.some((p: any) => p.id === pollId),
    false
  );
});

test('Email & UPI encoding: toSafeMailtoHref and buildUpiPayUri emit %20 spaces with zero + signs', () => {
  const subject = 'TripSplit Reminder: Rajasthan Winter Heritage (RAJ-2026)';
  const body =
    'Hi Riya,\n\nOur Rajasthan Winter Heritage balance shows you owe ₹4,250.00 to Aman.\nUPI ID: aman.verma@okhdfcbank\nPayment info: GPay / PhonePe preferred\n\nThanks!';
  const href = toSafeMailtoHref('riya.sharma@example.com', subject, body);

  assert.ok(href, 'Expected valid mailto URI');
  assert.ok(href.startsWith('mailto:riya.sharma@example.com?subject='), 'Should start with mailto recipient and subject');
  assert.equal(href.includes('+'), false, 'mailto URL must never contain + between words');

  const query = href.split('?')[1];
  const params = new URLSearchParams(query);
  // Decode via decodeURIComponent manually on raw parts to confirm %20 and %0D%0A
  const rawSubject = query.split('&body=')[0].replace(/^subject=/, '');
  const rawBody = query.split('&body=')[1];
  assert.equal(rawSubject.includes('+'), false);
  assert.equal(rawBody.includes('+'), false);
  assert.ok(rawSubject.includes('%20'), 'Subject spaces must encode as %20');
  assert.ok(rawBody.includes('%20'), 'Body spaces must encode as %20');
  assert.ok(rawBody.includes('%0D%0A%0D%0A'), 'Paragraph line breaks must preserve CRLF');
  assert.equal(decodeURIComponent(rawSubject), subject);
  assert.equal(decodeURIComponent(rawBody), body.replace(/\n/g, '\r\n'));
  assert.equal(params.get('subject'), subject);
  assert.ok(decodeURIComponent(rawBody).includes('₹4,250.00'));
  assert.ok(decodeURIComponent(rawBody).includes('aman.verma@okhdfcbank'));

  // Regular member email without recipient preset
  const memberHref = toSafeMailtoHref(
    'kabir@example.com',
    'TripSplit: Goa Coastal Escape (GOA-2026)'
  );
  assert.ok(memberHref);
  assert.equal(memberHref.includes('+'), false);
  assert.equal(decodeURIComponent(memberHref.split('subject=')[1]), 'TripSplit: Goa Coastal Escape (GOA-2026)');

  // UPI payment link encoding must also avoid '+'
  const upiUri = buildUpiPayUri({
    upiId: 'aman.verma@okhdfcbank',
    payeeName: 'Aman Verma',
    amountMinor: 425000,
    currency: 'INR',
    note: 'Rajasthan Trip Settlement',
  });
  assert.ok(upiUri);
  assert.equal(upiUri.includes('+'), false, 'UPI URI must use %20 instead of +');
  assert.ok(upiUri.includes('Aman%20Verma'));
  assert.ok(upiUri.includes('Rajasthan%20Trip%20Settlement'));
});

test('Payment Reminder Notifications: strict creditor auth, privacy, dedup, cross-trip inbox & read state', async () => {
  const fx = await createTripFixture({
    name: 'Notification Security Trip',
    origin: 'Jaipur',
    destination: 'Jodhpur',
    currency: 'INR',
    creatorName: 'Aman',
  });
  const riya = await joinMemberFixture(fx.code, 'Riya', '2026-12-01T09:00');
  const kabir = await joinMemberFixture(fx.code, 'Kabir', '2026-12-01T09:15');

  // Aman pays ₹2,000 for Riya & Aman -> Riya owes Aman ₹1,000 (100000 minor)
  const expRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Fort Tickets',
      amountMinor: 200000,
      category: 'activities',
      expenseDate: '2026-12-02T11:00',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, riya.memberId],
    },
  });
  assert.equal(expRes.status, 201);

  // Unauthenticated request to private notifications must fail (401)
  const unauthFetch = await api(`/api/trips/${fx.code}/notifications`);
  assert.equal(unauthFetch.status, 401);

  // 3rd party member (Kabir) cannot send a reminder for Riya -> Aman transfer (403)
  const nonCreditorAttempt = await api(`/api/trips/${fx.code}/notifications`, {
    method: 'POST',
    token: kabir.token,
    body: {
      recipientMemberId: riya.memberId,
      amountMinor: 100000,
      message: 'Unauthorized reminder',
    },
  });
  assert.equal(nonCreditorAttempt.status, 403);

  // Creditor cannot remind Kabir when no transfer is owed -> rejected (403)
  const wrongTargetAttempt = await api(`/api/trips/${fx.code}/notifications`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      recipientMemberId: kabir.memberId,
      amountMinor: 100000,
    },
  });
  assert.equal(wrongTargetAttempt.status, 403);

  // Creditor (Aman) sends reminder with mismatched amount -> rejected (403)
  const wrongAmountAttempt = await api(`/api/trips/${fx.code}/notifications`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      recipientMemberId: riya.memberId,
      amountMinor: 50000,
    },
  });
  assert.equal(wrongAmountAttempt.status, 403);

  // Creditor (Aman) sends valid reminder for Riya -> 201 Created
  const created = await api(`/api/trips/${fx.code}/notifications`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      recipientMemberId: riya.memberId,
      amountMinor: 100000,
      message: 'Aman has reminded you about your ₹1,000.00 share.',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.notification.senderMemberId, fx.adminId);
  assert.equal(created.json.notification.recipientMemberId, riya.memberId);
  assert.equal(created.json.notification.isRead, false);
  const notifId = created.json.notification.id as string;

  // Duplicate unread reminder from same creditor for same transfer -> 409 Conflict
  const dupAttempt = await api(`/api/trips/${fx.code}/notifications`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      recipientMemberId: riya.memberId,
      amountMinor: 100000,
    },
  });
  assert.equal(dupAttempt.status, 409);
  assert.equal(dupAttempt.json.duplicate, true);

  // Public trip GET must NEVER leak private notifications
  const publicTrip = await api(`/api/trips/${fx.code}`);
  assert.equal(publicTrip.status, 200);
  assert.deepEqual(publicTrip.json.data.notifications, []);

  // Only Riya sees the notification in her trip-scoped and cross-trip inbox
  const amanInbox = await api(`/api/trips/${fx.code}/notifications`, { token: fx.adminToken });
  assert.equal(amanInbox.status, 200);
  assert.equal(amanInbox.json.notifications.length, 0);

  const kabirInbox = await api(`/api/trips/${fx.code}/notifications`, { token: kabir.token });
  assert.equal(kabirInbox.status, 200);
  assert.equal(kabirInbox.json.notifications.length, 0);

  const riyaTripInbox = await api(`/api/trips/${fx.code}/notifications`, { token: riya.token });
  assert.equal(riyaTripInbox.status, 200);
  assert.equal(riyaTripInbox.json.notifications.length, 1);
  assert.equal(riyaTripInbox.json.notifications[0].id, notifId);
  assert.equal(riyaTripInbox.json.notifications[0].tripJoinCode, fx.code);

  const riyaGlobalInbox = await api('/api/notifications/inbox', {
    method: 'POST',
    body: {
      sessions: [
        { tripCode: fx.code, token: riya.token },
        { tripCode: 'NOPE-0000', token: 'invalid' },
      ],
    },
  });
  assert.equal(riyaGlobalInbox.status, 200);
  assert.equal(riyaGlobalInbox.json.notifications.length, 1);
  assert.equal(riyaGlobalInbox.json.notifications[0].id, notifId);

  // Aman cannot mark Riya's notification as read -> 403 Forbidden
  const crossReadAttempt = await api(`/api/trips/${fx.code}/notifications/${notifId}/read`, {
    method: 'PATCH',
    token: fx.adminToken,
  });
  assert.equal(crossReadAttempt.status, 403);

  // Riya marks her notification read -> 200 & persisted
  const markRead = await api(`/api/trips/${fx.code}/notifications/${notifId}/read`, {
    method: 'PATCH',
    token: riya.token,
  });
  assert.equal(markRead.status, 200);
  assert.equal(markRead.json.notifications[0].isRead, true);

  // After marking read, confirm persistence across a fresh inbox fetch
  const postReadInbox = await api('/api/notifications/inbox', {
    method: 'POST',
    body: { sessions: [{ tripCode: fx.code, token: riya.token }] },
  });
  assert.equal(postReadInbox.status, 200);
  assert.equal(postReadInbox.json.notifications[0].isRead, true);

  // Once marked read, creditor can send a new reminder, and Riya can mark-all-read
  const secondReminder = await api(`/api/trips/${fx.code}/notifications`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      recipientMemberId: riya.memberId,
      amountMinor: 100000,
    },
  });
  assert.equal(secondReminder.status, 201);

  const markAll = await api(`/api/trips/${fx.code}/notifications/read-all`, {
    method: 'PATCH',
    token: riya.token,
  });
  assert.equal(markAll.status, 200);
  assert.equal(markAll.json.notifications.every((n: any) => n.isRead === true), true);

  // Once settlement is marked Paid, creditor cannot send a reminder (400)
  const paidRes = await api(`/api/trips/${fx.code}/settlements/toggle`, {
    method: 'POST',
    token: riya.token,
    body: {
      fromMemberId: riya.memberId,
      toMemberId: fx.adminId,
      amountMinor: 100000,
      desiredPaid: true,
    },
  });
  assert.equal(paidRes.status, 200);

  const afterPaidReminder = await api(`/api/trips/${fx.code}/notifications`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      recipientMemberId: riya.memberId,
      amountMinor: 100000,
    },
  });
  assert.equal(afterPaidReminder.status, 400);
});

test('Expense optional description persists on create and update and defaults cleanly', async () => {
  const fx = await createTripFixture({ name: 'Description Test Trip' });
  const bob = await joinMemberFixture(fx.code, 'Bob');

  const createWithDesc = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Amber Fort Jeep',
      description: 'Shared 4x4 shuttle up to the courtyard gate',
      amountMinor: 120000,
      category: 'transport',
      expenseDate: '2026-12-02T10:30',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(createWithDesc.status, 201);
  const exp = createWithDesc.json.data.expenses[0];
  assert.equal(exp.description, 'Shared 4x4 shuttle up to the courtyard gate');

  const updateDesc = await api(`/api/trips/${fx.code}/expenses/${exp.id}`, {
    method: 'PATCH',
    token: fx.adminToken,
    body: {
      expectedUpdatedAt: exp.updatedAt,
      title: 'Amber Fort Jeep',
      description: 'Includes round-trip parking receipt',
      amountMinor: 120000,
      category: 'transport',
      expenseDate: '2026-12-02T10:30',
      paidByMemberId: fx.adminId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(updateDesc.status, 200);
  assert.equal(updateDesc.json.data.expenses[0].description, 'Includes round-trip parking receipt');

  const createWithoutDesc = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: bob.token,
    body: {
      title: 'Chai Break',
      amountMinor: 10000,
      category: 'food',
      expenseDate: '2026-12-02T16:00',
      paidByMemberId: bob.memberId,
      splitType: 'equal',
      participantIds: [fx.adminId, bob.memberId],
    },
  });
  assert.equal(createWithoutDesc.status, 201);
  const secondExp = createWithoutDesc.json.data.expenses.find((e: any) => e.title === 'Chai Break');
  assert.equal(secondExp.description, '');
});

test('External invite URL resolution: rejects unsafe schemes, enforces honest deployment detection, and serves /api/invite-config', async () => {
  assert.equal(normalizeBaseOrigin('javascript:alert(1)'), null);
  assert.equal(normalizeBaseOrigin('data:text/html,hi'), null);
  assert.equal(normalizeBaseOrigin('blob:https://trip.example.com/123'), null);
  assert.equal(normalizeBaseOrigin('MY_APP_URL'), null);
  assert.equal(normalizeBaseOrigin('https://trip.example.com/some/path?x=1'), 'https://trip.example.com');
  assert.equal(normalizeBaseOrigin('192.168.1.42:3000'), 'http://192.168.1.42:3000');

  const unpublishedPreview = resolveEffectiveShareOrigin(
    {
      mode: 'preview-unpublished',
      isPubliclyAccessible: false,
      recommendedOrigin: '',
      sharedAppOrigin: 'https://ais-pre-abc123.run.app',
      lanOrigins: [],
      requestOrigin: 'https://ais-dev-abc123.run.app',
    },
    '',
    'https://ais-dev-abc123.run.app'
  );
  assert.equal(unpublishedPreview.mode, 'preview-unpublished');
  assert.equal(unpublishedPreview.isExternalReady, false);
  assert.equal(unpublishedPreview.requiresDeployment, true);

  const liveShared = resolveEffectiveShareOrigin(
    {
      mode: 'aistudio-shared',
      isPubliclyAccessible: true,
      recommendedOrigin: 'https://ais-pre-abc123.run.app',
      sharedAppOrigin: 'https://ais-pre-abc123.run.app',
      lanOrigins: [],
      requestOrigin: 'https://ais-dev-abc123.run.app',
    },
    '',
    'https://ais-dev-abc123.run.app'
  );
  assert.equal(liveShared.origin, 'https://ais-pre-abc123.run.app');
  assert.equal(liveShared.isExternalReady, true);
  assert.equal(liveShared.requiresDeployment, false);
  assert.equal(
    buildTripInviteUrl(liveShared.origin, ' raj-2026 '),
    'https://ais-pre-abc123.run.app/join/RAJ-2026'
  );

  const publicBrowser = resolveEffectiveShareOrigin(null, '', 'https://tripsplit.example.com');
  assert.equal(publicBrowser.origin, 'https://tripsplit.example.com');
  assert.equal(publicBrowser.mode, 'public');
  assert.equal(publicBrowser.isExternalReady, true);

  const lanResolved = resolveEffectiveShareOrigin(
    {
      mode: 'lan',
      isPubliclyAccessible: false,
      recommendedOrigin: 'http://192.168.1.25:3000',
      sharedAppOrigin: null,
      lanOrigins: ['http://192.168.1.25:3000'],
      requestOrigin: 'http://localhost:3000',
    },
    '',
    'http://localhost:3000'
  );
  assert.equal(lanResolved.origin, 'http://192.168.1.25:3000');
  assert.equal(lanResolved.isLocalOnly, false);
  assert.equal(lanResolved.requiresDeployment, true);

  const rejectedDevOverride = resolveEffectiveShareOrigin(
    null,
    'https://ais-dev-demo123.asia-northeast1.run.app/foo',
    'http://localhost:3000'
  );
  assert.equal(rejectedDevOverride.isExternalReady, false);
  assert.equal(rejectedDevOverride.requiresDeployment, true);

  const customOverride = resolveEffectiveShareOrigin(
    null,
    'https://custom.tripsplit.app/foo',
    'http://localhost:3000'
  );
  assert.equal(customOverride.origin, 'https://custom.tripsplit.app');
  assert.equal(customOverride.mode, 'custom');
  assert.equal(customOverride.isExternalReady, true);

  const devCfgRes = await fetch(`${baseUrl}/api/invite-config`, {
    headers: {
      'x-forwarded-host': 'ais-dev-demo123.asia-northeast1.run.app',
      'x-forwarded-proto': 'https',
    },
  });
  assert.equal(devCfgRes.status, 200);
  const devCfgJson = (await devCfgRes.json()) as Record<string, any>;
  assert.equal(devCfgJson.mode, 'preview-unpublished');
  assert.equal(devCfgJson.isPubliclyAccessible, false);
  assert.equal(devCfgJson.recommendedOrigin, '');
  assert.equal(devCfgJson.sharedAppOrigin, 'https://ais-pre-demo123.asia-northeast1.run.app');

  const preCfgRes = await fetch(`${baseUrl}/api/invite-config`, {
    headers: {
      'x-forwarded-host': 'ais-pre-demo123.asia-northeast1.run.app',
      'x-forwarded-proto': 'https',
    },
  });
  assert.equal(preCfgRes.status, 200);
  const preCfgJson = (await preCfgRes.json()) as Record<string, any>;
  assert.equal(preCfgJson.mode, 'aistudio-shared');
  assert.equal(preCfgJson.isPubliclyAccessible, true);
  assert.equal(preCfgJson.recommendedOrigin, 'https://ais-pre-demo123.asia-northeast1.run.app');

  const prodCfgRes = await fetch(`${baseUrl}/api/invite-config`, {
    headers: {
      'x-forwarded-host': 'tripsplit.example.com',
      'x-forwarded-proto': 'https',
    },
  });
  assert.equal(prodCfgRes.status, 200);
  const prodCfgJson = (await prodCfgRes.json()) as Record<string, any>;
  assert.equal(prodCfgJson.mode, 'public');
  assert.equal(prodCfgJson.isPubliclyAccessible, true);
  assert.equal(prodCfgJson.recommendedOrigin, 'https://tripsplit.example.com');

  const paddedLookup = await api('/api/trips/%20RAJ-2026%20');
  assert.equal(paddedLookup.status, 200);
  assert.equal(paddedLookup.json.data.trip.joinCode, 'RAJ-2026');
});

test('External joining flow: duplicate name/email blocking, closed/invalid checks, DB persistence, and creator SSE sync', async () => {
  const fx = await createTripFixture({ name: 'External Sync Trip', creatorName: 'Aarav' });

  // Invalid trip code lookup and join
  const invalidLookup = await api('/api/trips/NOPE-9999');
  assert.equal(invalidLookup.status, 404);
  const invalidJoin = await api('/api/trips/NOPE-9999/join', {
    method: 'POST',
    body: { name: 'Riya' },
  });
  assert.equal(invalidJoin.status, 404);

  // Subscribe creator SSE stream before remote phone joins
  const sseController = new AbortController();
  const sseRes = await fetch(`${baseUrl}/api/trips/${fx.code}/stream`, {
    signal: sseController.signal,
  });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body!.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';

  const readUntilMatch = async (needle: string): Promise<string> => {
    const deadline = Date.now() + 3000;
    while (!sseBuffer.includes(needle) && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
    }
    return sseBuffer;
  };

  await readUntilMatch('event: connected');

  // External phone joins with email & UPI details
  const firstJoin = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: {
      name: 'Riya Sharma',
      email: 'riya@example.com',
      joinedAt: '2026-12-01T09:00',
    },
  });
  assert.equal(firstJoin.status, 201);
  assert.ok(firstJoin.json.memberId);
  assert.ok(firstJoin.json.token);

  // Verify creator SSE receives member_joined event immediately
  const ssePayload = await readUntilMatch('member_joined');
  sseController.abort();
  await reader.cancel().catch(() => undefined);
  assert.ok(ssePayload.includes('event: trip_update'));
  assert.ok(ssePayload.includes('Riya Sharma'));

  // Duplicate name blocked (case-insensitive) with 409 and existingMember recovery object
  const dupName = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: '  riya sharma  ' },
  });
  assert.equal(dupName.status, 409);
  assert.equal(dupName.json.duplicate, true);
  assert.equal(dupName.json.existingMember.id, firstJoin.json.memberId);

  // Duplicate email with different name blocked with 409 and existingMember recovery object
  const dupEmail = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: 'Riya S', email: 'RIYA@EXAMPLE.COM' },
  });
  assert.equal(dupEmail.status, 409);
  assert.equal(dupEmail.json.duplicate, true);
  assert.equal(dupEmail.json.existingMember.id, firstJoin.json.memberId);

  // Fresh fetch reflects newly joined member persisted in SQLite
  const freshTrip = await api(`/api/trips/${fx.code}`);
  assert.equal(freshTrip.status, 200);
  assert.ok(freshTrip.json.data.members.some((m: any) => m.name === 'Riya Sharma'));

  // Closed trip rejects new joins
  const closeRes = await api(`/api/trips/${fx.code}`, {
    method: 'PATCH',
    token: fx.adminToken,
    body: { status: 'closed' },
  });
  assert.equal(closeRes.status, 200);

  const joinClosed = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: 'Late Outsider' },
  });
  assert.equal(joinClosed.status, 400);
});

test('Places & Food Tips: multi-destination isolation, all 5 recommendation categories, caching & forceRefresh, and strict unknown error', async () => {
  const prevOffline = process.env.TRIPSPLIT_OFFLINE_TESTS;
  process.env.TRIPSPLIT_OFFLINE_TESTS = '1';

  try {
    const rishikeshTrip = await createTripFixture({
      name: 'Ganga Retreat',
      origin: 'Delhi',
      destination: 'Rishikesh',
    });
    const rishikeshDestStop = rishikeshTrip.data.stops.find(
      (s: any) => s.stopType === 'destination'
    );
    assert.ok(rishikeshDestStop);

    const manaliTrip = await createTripFixture({
      name: 'Himachal Drive',
      origin: 'Chandigarh',
      destination: 'Manali',
    });
    const manaliDestStop = manaliTrip.data.stops.find(
      (s: any) => s.stopType === 'destination'
    );
    assert.ok(manaliDestStop);

    const goaTrip = await createTripFixture({
      name: 'Coastal Escape',
      origin: 'Pune',
      destination: 'Goa',
    });
    const goaDestStop = goaTrip.data.stops.find((s: any) => s.stopType === 'destination');
    assert.ok(goaDestStop);

    const rishiGuide = await api(
      `/api/trips/${rishikeshTrip.code}/stops/${rishikeshDestStop.id}/suggestions`,
      { method: 'POST', body: {} }
    );
    assert.equal(rishiGuide.status, 200);
    const rs = rishiGuide.json.suggestion;
    assert.equal(rs.stopName, 'Rishikesh');
    assert.ok(rs.categories.attractions.some((a: any) => a.name.includes('Triveni Ghat')));
    assert.ok(rs.categories.hiddenGems.length >= 2);
    assert.ok(rs.categories.sightseeing.length >= 2);
    assert.ok(rs.categories.restaurants.length >= 2);
    assert.ok(rs.categories.localDishes.length >= 2);
    assert.ok(rs.travelTips.length >= 2);
    assert.ok(rs.placesToVisit.length >= 2);
    assert.ok(rs.localFood.length >= 2);

    // Second fetch uses SQLite cache
    const rishiCached = await api(
      `/api/trips/${rishikeshTrip.code}/stops/${rishikeshDestStop.id}/suggestions`,
      { method: 'POST', body: {} }
    );
    assert.equal(rishiCached.status, 200);
    assert.equal(rishiCached.json.suggestion.cached, true);

    // forceRefresh regenerates without returning cached: true
    const rishiRefreshed = await api(
      `/api/trips/${rishikeshTrip.code}/stops/${rishikeshDestStop.id}/suggestions`,
      { method: 'POST', body: { forceRefresh: true } }
    );
    assert.equal(rishiRefreshed.status, 200);
    assert.equal(rishiRefreshed.json.suggestion.cached, false);

    // Different destinations return completely different destination-specific attractions
    const manaliGuide = await api(
      `/api/trips/${manaliTrip.code}/stops/${manaliDestStop.id}/suggestions`,
      { method: 'POST', body: {} }
    );
    assert.equal(manaliGuide.status, 200);
    assert.ok(
      manaliGuide.json.suggestion.categories.attractions.some((a: any) =>
        a.name.includes('Hadimba')
      )
    );

    const goaGuide = await api(
      `/api/trips/${goaTrip.code}/stops/${goaDestStop.id}/suggestions`,
      { method: 'POST', body: {} }
    );
    assert.equal(goaGuide.status, 200);
    assert.ok(
      goaGuide.json.suggestion.categories.attractions.some((a: any) =>
        a.name.includes('Fontainhas') || a.name.includes('Bom Jesus')
      )
    );

    // Unknown destination offline returns explicit 503 error rather than generic boilerplate
    const unknownTrip = await createTripFixture({
      name: 'Mystery Expedition',
      origin: 'Delhi',
      destination: 'ZzzUnknownPlace98765',
    });
    const unknownDest = unknownTrip.data.stops.find((s: any) => s.stopType === 'destination');
    const unknownRes = await api(
      `/api/trips/${unknownTrip.code}/stops/${unknownDest.id}/suggestions`,
      { method: 'POST', body: {} }
    );
    assert.equal(unknownRes.status, 503);
    assert.ok(unknownRes.json.error);
  } finally {
    if (prevOffline === undefined) delete process.env.TRIPSPLIT_OFFLINE_TESTS;
    else process.env.TRIPSPLIT_OFFLINE_TESTS = prevOffline;
  }
});

test('Destination image cache: validates query, attaches cached cover images to /api/trips, and updates on destination edit', async () => {
  const { setCachedDestinationImage } = await import('../server/db.ts');
  const prevOffline = process.env.TRIPSPLIT_OFFLINE_TESTS;
  process.env.TRIPSPLIT_OFFLINE_TESTS = '1';

  try {
    const missingRes = await api('/api/destination-image');
    assert.equal(missingRes.status, 400);

    await setCachedDestinationImage({
      destination: 'Jaipur',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/jaipur_hawa_mahal.jpg',
      altText: 'Hawa Mahal in Jaipur',
      source: 'wikivoyage',
      attribution: 'Wikivoyage / Wikimedia Commons',
    });
    await setCachedDestinationImage({
      destination: 'Manali',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/manali_peaks.jpg',
      altText: 'Manali Himalayan valley',
      source: 'wikivoyage',
      attribution: 'Wikivoyage / Wikimedia Commons',
    });

    const cachedQuery = await api('/api/destination-image?destination=Jaipur');
    assert.equal(cachedQuery.status, 200);
    assert.equal(cachedQuery.json.cached, true);
    assert.equal(
      cachedQuery.json.imageUrl,
      'https://upload.wikimedia.org/wikipedia/commons/jaipur_hawa_mahal.jpg'
    );

    const tripFx = await createTripFixture({
      name: 'Pink City Weekend',
      origin: 'Delhi',
      destination: 'Jaipur',
    });
    let summaries = await api('/api/trips');
    let match = summaries.json.trips.find((t: any) => t.joinCode === tripFx.code);
    assert.equal(
      match.coverImageUrl,
      'https://upload.wikimedia.org/wikipedia/commons/jaipur_hawa_mahal.jpg'
    );

    // Edit destination stop from Jaipur -> Manali and verify /api/trips updates coverImageUrl dynamically
    const destStop = tripFx.data.stops.find((s: any) => s.stopType === 'destination');
    const editStop = await api(`/api/trips/${tripFx.code}/stops/${destStop.id}`, {
      method: 'PATCH',
      token: tripFx.adminToken,
      body: { name: 'Manali', expectedVersion: tripFx.data.trip.version },
    });
    assert.equal(editStop.status, 200);

    summaries = await api('/api/trips');
    match = summaries.json.trips.find((t: any) => t.joinCode === tripFx.code);
    assert.equal(match.destination, 'Manali');
    assert.equal(
      match.coverImageUrl,
      'https://upload.wikimedia.org/wikipedia/commons/manali_peaks.jpg'
    );
  } finally {
    if (prevOffline === undefined) delete process.env.TRIPSPLIT_OFFLINE_TESTS;
    else process.env.TRIPSPLIT_OFFLINE_TESTS = prevOffline;
  }
});
test('Optimal settlement solver: debtors [6, 4] and creditors [3, 3, 2, 2] settle in 4 transfers, deterministic across permutations, and bounded fallback > 14', () => {
  const mkBalance = (memberId: string, netBalanceMinor: number) => ({
    memberId,
    name: memberId,
    role: 'member' as const,
    status: 'active' as const,
    totalPaidMinor: netBalanceMinor > 0 ? netBalanceMinor : 0,
    totalConsumedMinor: netBalanceMinor < 0 ? -netBalanceMinor : 0,
    netBalanceMinor,
    expenseCountPaid: 0,
    expenseCountParticipated: 0,
  });

  // Exact counterexample from requirements: greedy largest-to-largest can take 5 transfers,
  // whereas partitioning into (-6, +3, +3) and (-4, +2, +2) takes 4 transfers.
  const counterexample = [
    mkBalance('d1', -6),
    mkBalance('d2', -4),
    mkBalance('c1', 3),
    mkBalance('c2', 3),
    mkBalance('c3', 2),
    mkBalance('c4', 2),
  ];

  const transfers = simplifyDebts(counterexample);
  assert.equal(transfers.length, 4, `Expected 4 optimal transfers, got ${transfers.length}`);

  const verifyConservation = (
    balances: ReturnType<typeof mkBalance>[],
    result: ReturnType<typeof simplifyDebts>
  ) => {
    const netEffect = new Map<string, number>();
    for (const b of balances) netEffect.set(b.memberId, 0);
    for (const t of result) {
      assert.ok(t.amountMinor > 0);
      assert.notEqual(t.fromMemberId, t.toMemberId);
      netEffect.set(t.fromMemberId, (netEffect.get(t.fromMemberId) || 0) - t.amountMinor);
      netEffect.set(t.toMemberId, (netEffect.get(t.toMemberId) || 0) + t.amountMinor);
    }
    for (const b of balances) {
      assert.equal(
        netEffect.get(b.memberId),
        b.netBalanceMinor,
        `Conservation mismatch for ${b.memberId}`
      );
    }
  };

  verifyConservation(counterexample, transfers);

  // Shuffled input order produces deterministic optimal output (4 transfers, identical transfers)
  const shuffled = [
    counterexample[5],
    counterexample[1],
    counterexample[2],
    counterexample[0],
    counterexample[4],
    counterexample[3],
  ];
  const shuffledTransfers = simplifyDebts(shuffled);
  assert.equal(shuffledTransfers.length, 4);
  assert.deepEqual(shuffledTransfers, transfers);
  verifyConservation(shuffled, shuffledTransfers);

  // Exact opposite pair reduction combined with exact subset DP
  const withOppositePairs = [
    mkBalance('p1', -50),
    mkBalance('p2', 50),
    ...counterexample,
  ];
  const combinedTransfers = simplifyDebts(withOppositePairs);
  assert.equal(combinedTransfers.length, 5); // 1 for exact pair + 4 for counterexample
  verifyConservation(withOppositePairs, combinedTransfers);

  // Circular debt cancellation (all nets 0 -> 0 transfers)
  const circularZero = [mkBalance('a', 0), mkBalance('b', 0), mkBalance('c', 0)];
  assert.deepEqual(simplifyDebts(circularZero), []);

  // Bounded greedy fallback when non-zero participants exceed EXACT_SETTLEMENT_MAX_PARTICIPANTS
  assert.equal(EXACT_SETTLEMENT_MAX_PARTICIPANTS, 14);
  const largeGroup = [
    mkBalance('ld1', -101),
    mkBalance('ld2', -103),
    mkBalance('ld3', -107),
    mkBalance('ld4', -109),
    mkBalance('ld5', -113),
    mkBalance('ld6', -127),
    mkBalance('ld7', -131),
    mkBalance('ld8', -137), // sum = -928
    mkBalance('lc1', 53),
    mkBalance('lc2', 59),
    mkBalance('lc3', 61),
    mkBalance('lc4', 67),
    mkBalance('lc5', 71),
    mkBalance('lc6', 193),
    mkBalance('lc7', 211),
    mkBalance('lc8', 213), // sum = +928
  ];
  const largeTransfers = simplifyDebts(largeGroup);
  assert.ok(largeTransfers.length >= 8 && largeTransfers.length <= largeGroup.length - 1);
  verifyConservation(largeGroup, largeTransfers);
});

test('averagePerActiveMemberMinor divides strictly by active members and handles 0 active members and closed trips', () => {
  const expense = {
    id: 'exp-1',
    tripId: 'trip-avg',
    title: 'Shared Villa',
    amountMinor: 300000, // ₹3,000.00
    paidByMemberId: 'm1',
    category: 'stay' as const,
    splitType: 'equal' as const,
    expenseDate: '2026-12-02T12:00',
    isFixedAdvance: false,
    includedOverrideIds: [],
    createdByMemberId: 'm1',
    createdAt: '2026-12-02T12:00:00Z',
    updatedAt: '2026-12-02T12:00:00Z',
    splits: [
      { memberId: 'm1', amountMinor: 100000 },
      { memberId: 'm2', amountMinor: 100000 },
      { memberId: 'm3', amountMinor: 100000 },
    ],
  };

  // Case 1: 2 active members + 1 left member -> averagePerActiveMemberMinor = 300000 / 2 = 150000
  const mixedMembers = [
    { id: 'm1', tripId: 'trip-avg', name: 'A', email: '', phone: '', upiId: '', upiQr: '', contactNote: '', role: 'admin' as const, status: 'active' as const, joinedAt: '2026-12-01', leftAt: null },
    { id: 'm2', tripId: 'trip-avg', name: 'B', email: '', phone: '', upiId: '', upiQr: '', contactNote: '', role: 'member' as const, status: 'active' as const, joinedAt: '2026-12-01', leftAt: null },
    { id: 'm3', tripId: 'trip-avg', name: 'C', email: '', phone: '', upiId: '', upiQr: '', contactNote: '', role: 'member' as const, status: 'left' as const, joinedAt: '2026-12-01', leftAt: '2026-12-03' },
  ];

  const mixedAnalytics = computeTripAnalytics(mixedMembers, [expense], '2026-12-01', '2026-12-05');
  assert.equal(mixedAnalytics.activeMemberCount, 2);
  assert.equal(mixedAnalytics.averagePerActiveMemberMinor, 150000);
  assert.equal(mixedAnalytics.averagePerMemberMinor, 100000);

  // Case 2: Zero active members (all left) -> averagePerActiveMemberMinor is explicitly 0
  const allLeftMembers = mixedMembers.map((m) => ({
    ...m,
    status: 'left' as const,
    leftAt: '2026-12-04',
  }));
  const zeroActiveAnalytics = computeTripAnalytics(allLeftMembers, [expense], '2026-12-01', '2026-12-05');
  assert.equal(zeroActiveAnalytics.activeMemberCount, 0);
  assert.equal(zeroActiveAnalytics.averagePerActiveMemberMinor, 0);
  assert.equal(zeroActiveAnalytics.averagePerMemberMinor, 100000);
});

test('Currency decimal precision: JPY (0 decimals), INR/USD (2 decimals), KWD (3 decimals), and end-to-end JPY trip API', async () => {
  assert.equal(getCurrencyDecimals('JPY'), 0);
  assert.equal(getCurrencyScale('JPY'), 1);
  assert.equal(getCurrencyDecimals('INR'), 2);
  assert.equal(getCurrencyScale('INR'), 100);
  assert.equal(getCurrencyDecimals('USD'), 2);
  assert.equal(getCurrencyDecimals('KWD'), 3);
  assert.equal(getCurrencyScale('KWD'), 1000);

  assert.equal(parseMajorToMinor('1250', 'JPY'), 1250);
  assert.equal(parseMajorToMinor('1250.5', 'JPY'), 1251);
  assert.equal(parseMajorToMinor('1250.50', 'INR'), 125050);
  assert.equal(parseMajorToMinor('12.345', 'KWD'), 12345);

  assert.equal(formatMoney(1250, 'JPY'), '¥1,250');
  assert.equal(formatMoneyExact(1250, 'JPY'), '¥1,250');
  assert.equal(formatMoney(-1250, 'JPY'), '-¥1,250');
  assert.equal(formatMinorAsDecimalString(1250, 'JPY'), '1250');
  assert.equal(formatMinorAsDecimalString(125050, 'INR'), '1250.50');
  assert.equal(formatMinorAsDecimalString(12345, 'KWD'), '12.345');

  const jpyUri = buildUpiPayUri({
    upiId: 'taro@upi',
    payeeName: 'Taro',
    amountMinor: 1250,
    currency: 'JPY',
    note: 'Tokyo dinner',
  });
  assert.ok(jpyUri.includes('am=1250'));
  assert.ok(!jpyUri.includes('am=12.50'));

  // End-to-end API flow on a JPY trip
  const fx = await createTripFixture({
    name: 'Kyoto Autumn Rail',
    origin: 'Tokyo',
    destination: 'Kyoto',
    currency: 'JPY',
  });
  const m2 = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: 'Kenji', joinedAt: '2026-12-01' },
  });
  const m3 = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: 'Hana', joinedAt: '2026-12-01' },
  });
  assert.equal(m2.status, 201);
  assert.equal(m3.status, 201);

  const memberIds = [fx.adminId, m2.json.memberId, m3.json.memberId];

  // Equal split of ¥100 across 3 members -> [34, 33, 33] minor units (yen)
  const expRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Matcha Tea',
      amountMinor: 100,
      paidByMemberId: fx.adminId,
      category: 'food',
      splitType: 'equal',
      expenseDate: '2026-12-02T14:00',
      participantIds: memberIds,
    },
  });
  assert.equal(expRes.status, 201);
  const shares = expRes.json.data.expenses[0].splits
    .map((s: any) => s.amountMinor)
    .sort((a: number, b: number) => b - a);
  assert.deepEqual(shares, [34, 33, 33]);

  const jpyFull = (await getFullTripData(fx.code))!;
  const jpyAnalytics = computeTripAnalytics(
    jpyFull.members,
    jpyFull.expenses,
    jpyFull.trip.startDate,
    jpyFull.trip.endDate
  );
  assert.equal(jpyAnalytics.totalTripMinor, 100);

  // Non-integer minor units rejected
  const fracRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Bad Fraction',
      amountMinor: 10.5,
      paidByMemberId: fx.adminId,
      category: 'food',
      splitType: 'equal',
      expenseDate: '2026-12-02T14:30',
      participantIds: memberIds,
    },
  });
  assert.equal(fracRes.status, 400);

  // Exceeding JPY max amount rejected
  const maxJpy = getMaxAmountMinor('JPY');
  const overMaxRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Over Max',
      amountMinor: maxJpy + 1,
      paidByMemberId: fx.adminId,
      category: 'other',
      splitType: 'equal',
      expenseDate: '2026-12-02T15:00',
      participantIds: memberIds,
    },
  });
  assert.equal(overMaxRes.status, 400);
});

test('Real calendar date/time validation, leap days, same-day join/leave boundaries, and timezone offsets', async () => {
  // Unit validation of real calendar dates
  assert.equal(isValidCalendarDate('2026-02-30'), false);
  assert.equal(isValidCalendarDate('2025-02-29'), false); // non-leap year
  assert.equal(isValidCalendarDate('2028-02-29'), true); // leap year
  assert.equal(isValidCalendarDate('2026-04-31'), false);
  assert.equal(isValidCalendarDate('2026-13-01'), false);
  assert.equal(isValidCalendarDate('2026-00-10'), false);

  assert.equal(isValidDateTimeInput('2026-12-02T25:00'), false);
  assert.equal(isValidDateTimeInput('2026-12-02T12:60'), false);
  assert.equal(isValidDateTimeInput('2026-02-30T10:00'), false);
  assert.equal(isValidDateTimeInput('2026-12-02T10:00+05:30'), true);
  assert.equal(isValidDateTimeInput('2026-12-02T10:00:00Z'), true);
  assert.equal(isValidDateTimeInput('2026-12-02'), true);

  const mkMember = (joinedAt: string, leftAt: string | null) => ({
    id: 'm',
    tripId: 't',
    name: 'M',
    role: 'member' as const,
    status: leftAt ? ('left' as const) : ('active' as const),
    joinedAt,
    leftAt,
    email: '',
    phone: '',
    upiId: '',
    upiQr: '',
    contactNote: '',
  });

  // Same-day join & leave boundaries
  const memberWindow = mkMember('2026-12-03T10:00', '2026-12-03T18:00');
  assert.equal(getMemberWindowStatus(memberWindow, '2026-12-03T09:59').eligible, false);
  assert.equal(getMemberWindowStatus(memberWindow, '2026-12-03T10:00').eligible, true);
  assert.equal(getMemberWindowStatus(memberWindow, '2026-12-03T18:00').eligible, true);
  assert.equal(getMemberWindowStatus(memberWindow, '2026-12-03T18:01').eligible, false);
  // Date-only expense on the exact same calendar day as join/leave is eligible
  assert.equal(getMemberWindowStatus(memberWindow, '2026-12-03').eligible, true);
  assert.equal(getMemberWindowStatus(memberWindow, '2026-12-02').eligible, false);
  assert.equal(getMemberWindowStatus(memberWindow, '2026-12-04').eligible, false);

  // Timezone-aware offset comparison: 10:00+05:30 equals 04:30Z
  const tzMember = mkMember('2026-12-03T10:00+05:30', '2026-12-03T20:00+05:30');
  assert.equal(getMemberWindowStatus(tzMember, '2026-12-03T04:29Z').eligible, false);
  assert.equal(getMemberWindowStatus(tzMember, '2026-12-03T04:30Z').eligible, true);
  assert.equal(getMemberWindowStatus(tzMember, '2026-12-03T14:30Z').eligible, true);
  assert.equal(getMemberWindowStatus(tzMember, '2026-12-03T14:31Z').eligible, false);

  // API rejects invalid calendar dates on trip create
  const badTrip = await api('/api/trips', {
    method: 'POST',
    body: {
      name: 'Invalid Feb Trip',
      origin: 'Delhi',
      destination: 'Agra',
      startDate: '2026-02-30',
      endDate: '2026-03-02',
      creatorName: 'Host',
    },
  });
  assert.equal(badTrip.status, 400);

  // API accepts valid leap year trip
  const leapTrip = await createTripFixture({
    name: 'Leap Year Expedition',
    startDate: '2028-02-28',
    endDate: '2028-03-02',
  });
  assert.ok(leapTrip.code);

  // API rejects invalid date on join, expense, and stop, and departure < arrival on stop
  const badJoin = await api(`/api/trips/${leapTrip.code}/join`, {
    method: 'POST',
    body: { name: 'Tester', joinedAt: '2025-02-29T10:00' },
  });
  assert.equal(badJoin.status, 400);

  const badExpenseTime = await api(`/api/trips/${leapTrip.code}/expenses`, {
    method: 'POST',
    token: leapTrip.adminToken,
    body: {
      title: 'Impossible Hour',
      amountMinor: 5000,
      paidByMemberId: leapTrip.adminId,
      category: 'food',
      splitType: 'equal',
      expenseDate: '2028-02-29T25:30',
      participantIds: [leapTrip.adminId],
    },
  });
  assert.equal(badExpenseTime.status, 400);

  const badStopOrder = await api(`/api/trips/${leapTrip.code}/stops`, {
    method: 'POST',
    token: leapTrip.adminToken,
    body: {
      name: 'Jaipur',
      arrivalAt: '2028-02-29T16:00',
      departureAt: '2028-02-29T10:00',
      travelModeToNext: 'car_cab',
    },
  });
  assert.equal(badStopOrder.status, 400);

  const leapExpense = await api(`/api/trips/${leapTrip.code}/expenses`, {
    method: 'POST',
    token: leapTrip.adminToken,
    body: {
      title: 'Leap Day Dinner',
      amountMinor: 10000,
      paidByMemberId: leapTrip.adminId,
      category: 'food',
      splitType: 'equal',
      expenseDate: '2028-02-29T20:00',
      participantIds: [leapTrip.adminId],
    },
  });
  assert.equal(leapExpense.status, 201);
});

test('Payer excluded from split, max/zero amounts, and route stop reordering with stale version guard', async () => {
  const fx = await createTripFixture({
    name: 'Edge Case Route',
    origin: 'Mumbai',
    destination: 'Goa',
    currency: 'INR',
  });
  const m2 = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: 'Rohan', joinedAt: '2026-12-01' },
  });
  const m3 = await api(`/api/trips/${fx.code}/join`, {
    method: 'POST',
    body: { name: 'Meera', joinedAt: '2026-12-01' },
  });

  // Payer pays ₹1,000 exclusively for Rohan and Meera (payer excluded from participants)
  const excludedPayerRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Surf Lessons for Rohan & Meera',
      amountMinor: 100000,
      paidByMemberId: fx.adminId,
      category: 'activities',
      splitType: 'equal',
      expenseDate: '2026-12-02T11:00',
      participantIds: [m2.json.memberId, m3.json.memberId],
    },
  });
  assert.equal(excludedPayerRes.status, 201);

  const fullAfterExcluded = (await getFullTripData(fx.code))!;
  const analyticsExcluded = computeTripAnalytics(
    fullAfterExcluded.members,
    fullAfterExcluded.expenses,
    fullAfterExcluded.trip.startDate,
    fullAfterExcluded.trip.endDate
  );
  const payerBal = analyticsExcluded.memberSummaries.find((b) => b.memberId === fx.adminId)!;
  const rohanBal = analyticsExcluded.memberSummaries.find((b) => b.memberId === m2.json.memberId)!;
  const meeraBal = analyticsExcluded.memberSummaries.find((b) => b.memberId === m3.json.memberId)!;
  assert.equal(payerBal.totalPaidMinor, 100000);
  assert.equal(payerBal.totalConsumedMinor, 0);
  assert.equal(payerBal.netBalanceMinor, 100000);
  assert.equal(rohanBal.netBalanceMinor, -50000);
  assert.equal(meeraBal.netBalanceMinor, -50000);

  // Zero amount rejected; exact max amount accepted; max + 1 rejected
  const zeroRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Zero Expense',
      amountMinor: 0,
      paidByMemberId: fx.adminId,
      category: 'other',
      splitType: 'equal',
      expenseDate: '2026-12-02T12:00',
      participantIds: [fx.adminId],
    },
  });
  assert.equal(zeroRes.status, 400);

  const maxInr = getMaxAmountMinor('INR');
  const overMaxRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Over Max INR',
      amountMinor: maxInr + 1,
      paidByMemberId: fx.adminId,
      category: 'other',
      splitType: 'equal',
      expenseDate: '2026-12-02T12:00',
      participantIds: [fx.adminId],
    },
  });
  assert.equal(overMaxRes.status, 400);

  const exactMaxRes = await api(`/api/trips/${fx.code}/expenses`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      title: 'Exact Max INR',
      amountMinor: maxInr,
      paidByMemberId: fx.adminId,
      category: 'other',
      splitType: 'equal',
      expenseDate: '2026-12-02T12:05',
      participantIds: [fx.adminId],
    },
  });
  assert.equal(exactMaxRes.status, 201);

  // Insert intermediate stop then reorder stops and check stale version conflict (409)
  const addStop = await api(`/api/trips/${fx.code}/stops`, {
    method: 'POST',
    token: fx.adminToken,
    body: {
      name: 'Ratnagiri',
      insertAtPosition: 1,
      travelModeToNext: 'car_cab',
      expectedVersion: exactMaxRes.json.data.trip.version,
    },
  });
  assert.equal(addStop.status, 201);
  const stopsBefore = addStop.json.data.stops;
  assert.deepEqual(
    stopsBefore.map((s: any) => s.name),
    ['Mumbai', 'Ratnagiri', 'Goa']
  );

  // Reorder to [Ratnagiri, Mumbai, Goa]
  const newOrder = [stopsBefore[1].id, stopsBefore[0].id, stopsBefore[2].id];
  const staleReorder = await api(`/api/trips/${fx.code}/stops/reorder`, {
    method: 'POST',
    token: fx.adminToken,
    body: { orderedStopIds: newOrder, expectedVersion: addStop.json.data.trip.version - 1 },
  });
  assert.equal(staleReorder.status, 409);

  const reorderRes = await api(`/api/trips/${fx.code}/stops/reorder`, {
    method: 'POST',
    token: fx.adminToken,
    body: { orderedStopIds: newOrder, expectedVersion: addStop.json.data.trip.version },
  });
  assert.equal(reorderRes.status, 200);
  assert.deepEqual(
    reorderRes.json.data.stops.map((s: any) => s.name),
    ['Ratnagiri', 'Mumbai', 'Goa']
  );
  assert.equal(reorderRes.json.data.trip.origin, 'Ratnagiri');
  assert.equal(reorderRes.json.data.trip.destination, 'Goa');
});

test('Deployment & Vercel readiness: PG SQL placeholder converter, no-store API headers, and serverless SSE 204', async () => {
  assert.equal(
    convertSqlitePlaceholdersToPg(
      `SELECT * FROM members WHERE trip_id = ? AND notes != 'why?' AND status = ?`
    ),
    `SELECT * FROM members WHERE trip_id = $1 AND notes != 'why?' AND status = $2`
  );

  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('cache-control'), 'no-store');
  const healthJson = (await healthRes.json()) as { status: string; storage: string };
  assert.equal(healthJson.status, 'ok');
  assert.equal(healthJson.storage, 'sqlite-disk');

  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  try {
    const hubStreamRes = await fetch(`${baseUrl}/api/trips/stream`);
    assert.equal(hubStreamRes.status, 204);

    const tripStreamRes = await fetch(`${baseUrl}/api/trips/RAJ-2026/stream`);
    assert.equal(tripStreamRes.status, 204);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }

  // Verify Vercel serverless entry point (api/index.js) serves /api/health and /api/trips/RAJ-2026 cleanly
  const vercelHandlerMod = await import('../api/index.js');
  const vercelServer = http.createServer((req, res) => {
    void vercelHandlerMod.default(req, res);
  });
  await new Promise<void>((resolve) => vercelServer.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = vercelServer.address();
    assert.ok(addr && typeof addr === 'object');
    const vRes = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
    assert.equal(vRes.status, 200);
    const vJson = (await vRes.json()) as { status: string; storage: string };
    assert.equal(vJson.status, 'ok');

    const vTripRes = await fetch(`http://127.0.0.1:${addr.port}/api/trips/RAJ-2026`);
    assert.equal(vTripRes.status, 200);
    const vTripJson = (await vTripRes.json()) as { data?: { trip?: { joinCode?: string } } };
    assert.equal(vTripJson.data?.trip?.joinCode, 'RAJ-2026');
  } finally {
    await new Promise<void>((resolve, reject) =>
      vercelServer.close((err) => (err ? reject(err) : resolve()))
    );
  }
});



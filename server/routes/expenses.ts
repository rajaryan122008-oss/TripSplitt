import express from 'express';
import {
  dbExecute,
  dbQueryOne,
  getFullTripData,
  getTripByIdOrCode,
  logAudit,
  newId,
  runInTransaction,
} from '../db.ts';
import {
  computeEqualSplits,
  formatMinorAsDecimalString,
  getMaxAmountMinor,
  getMemberWindowStatus,
  normalizeDateTimeInput,
} from '../../src/shared/finance.ts';
import type { ExpenseCategory, MemberRole, SplitType } from '../../src/shared/types.ts';
import {
  asyncHandler,
  broadcastTripUpdate,
  bumpTripVersion,
  getAuthenticatedActor,
  parseSafePositiveMinor,
  VALID_CATEGORIES,
} from '../lib/apiHelpers.ts';

export const expensesRouter = express.Router();

// Add or update an expense with deterministic split validation and Admin override enforcement
async function validateAndComputeSplits(params: {
  tripId: string;
  amountMinor: number;
  expenseDate: string;
  splitType: SplitType;
  participantIds: string[];
  exactSplits: Array<{ memberId: string; amountMinor: number }>;
  overrideMemberIds: string[];
  actorRole: MemberRole;
}): Promise<
  | { ok: true; splits: Array<{ memberId: string; amountMinor: number }>; overrides: string[] }
  | { ok: false; error: string; status: number }
> {
  const {
    tripId,
    amountMinor,
    expenseDate,
    splitType,
    participantIds,
    exactSplits,
    overrideMemberIds,
    actorRole,
  } = params;

  const fullTrip = await getFullTripData(tripId);
  if (!fullTrip) return { ok: false, error: 'Trip not found.', status: 404 };

  const currency = fullTrip.trip.currency;
  const maxMinor = getMaxAmountMinor(currency);
  const memberMap = new Map(fullTrip.members.map((m) => [m.id, m]));

  const exactMergedMap = new Map<string, number>();
  if (splitType === 'exact') {
    for (const row of exactSplits) {
      const mId = String(row?.memberId || '').trim();
      const rawVal = row?.amountMinor;
      if (rawVal !== undefined && rawVal !== null && Number(rawVal) < 0) {
        return { ok: false, error: 'Exact split amounts cannot be negative.', status: 400 };
      }
      const val = parseSafePositiveMinor(rawVal, currency);
      if (!mId || val === null) {
        if (Number(rawVal) > maxMinor) {
          return { ok: false, error: 'Exact split amount exceeds maximum supported limit.', status: 400 };
        }
        continue;
      }
      const nextSum = (exactMergedMap.get(mId) || 0) + val;
      if (!Number.isSafeInteger(nextSum) || nextSum > maxMinor) {
        return { ok: false, error: 'Exact split amount exceeds maximum supported limit.', status: 400 };
      }
      exactMergedMap.set(mId, nextSum);
    }
  }

  const selectedIds =
    splitType === 'equal'
      ? Array.from(new Set(participantIds))
      : Array.from(exactMergedMap.keys());

  if (selectedIds.length === 0) {
    return {
      ok: false,
      error:
        splitType === 'exact'
          ? 'Enter positive exact amounts for at least one person.'
          : 'Select at least one person to split this expense.',
      status: 400,
    };
  }

  const verifiedOverrides: string[] = [];
  for (const mId of selectedIds) {
    const member = memberMap.get(mId);
    if (!member) {
      return { ok: false, error: 'One or more selected participants do not belong to this trip.', status: 400 };
    }
    const win = getMemberWindowStatus(member, expenseDate);
    if (!win.eligible) {
      const wantsOverride = overrideMemberIds.includes(mId);
      if (!wantsOverride) {
        return {
          ok: false,
          error: `${member.name} is outside the active window for this date (${win.reason}). Only a Trip Admin can override inclusion.`,
          status: 400,
        };
      }
      if (actorRole !== 'admin') {
        return {
          ok: false,
          error: `Only a Trip Admin can include out-of-window member ${member.name} (${win.reason}).`,
          status: 403,
        };
      }
      verifiedOverrides.push(mId);
    }
  }

  if (splitType === 'equal') {
    const splits = computeEqualSplits(amountMinor, selectedIds);
    return { ok: true, splits, overrides: verifiedOverrides };
  }

  const cleanedExact = Array.from(exactMergedMap.entries()).map(([memberId, minor]) => ({
    memberId,
    amountMinor: minor,
  }));

  const sum = cleanedExact.reduce((acc, s) => acc + s.amountMinor, 0);
  if (sum !== amountMinor) {
    return {
      ok: false,
      error: `Exact split amounts (${formatMinorAsDecimalString(sum, currency)}) must equal the total expense (${formatMinorAsDecimalString(amountMinor, currency)}).`,
      status: 400,
    };
  }

  return { ok: true, splits: cleanedExact, overrides: verifiedOverrides };
}

expensesRouter.post(
  '/api/trips/:idOrCode/expenses',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to record expenses.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Trip is closed. Reopen the trip to log additional expenses.' });
      return;
    }

    const body = req.body || {};
    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim().slice(0, 280);
    const amountMinor = parseSafePositiveMinor(body.amountMinor, trip.currency);
    const category = body.category as ExpenseCategory;
    const expenseDateRaw = String(body.expenseDate || '').trim();
    const expenseDate = normalizeDateTimeInput(expenseDateRaw, '12:00');
    const isFixedAdvance = Boolean(body.isFixedAdvance);
    const paidByMemberId = String(body.paidByMemberId || '').trim();
    const splitType = body.splitType as SplitType;
    const participantIds = Array.isArray(body.participantIds) ? body.participantIds.map(String) : [];
    const exactSplits = Array.isArray(body.exactSplits) ? body.exactSplits : [];
    const overrideMemberIds = Array.isArray(body.overrideMemberIds)
      ? body.overrideMemberIds.map(String)
      : [];
    const clientRequestId =
      typeof body.clientRequestId === 'string' && body.clientRequestId.trim()
        ? body.clientRequestId.trim().slice(0, 80)
        : null;
    const allowDuplicate = Boolean(body.allowDuplicate);

    if (!title) {
      res.status(400).json({ error: 'Expense title is required.' });
      return;
    }
    if (amountMinor === null) {
      res.status(400).json({
        error: 'Expense amount must be a positive integer in minor units up to 1,000,000,000 major units.',
      });
      return;
    }
    if (!VALID_CATEGORIES.has(category)) {
      res.status(400).json({ error: 'Invalid expense category.' });
      return;
    }
    if (!expenseDate) {
      res.status(400).json({ error: 'Expense date must be a real calendar date and valid 24-hour time.' });
      return;
    }
    if (splitType !== 'equal' && splitType !== 'exact') {
      res.status(400).json({ error: 'Split type must be equal or exact.' });
      return;
    }

    if (clientRequestId) {
      const alreadyCreated = await dbQueryOne<{ id: string }>(
        `SELECT id FROM expenses WHERE trip_id = ? AND client_request_id = ?`,
        [trip.id, clientRequestId]
      );
      if (alreadyCreated) {
        res.status(200).json({ data: await getFullTripData(trip.id), deduplicated: true });
        return;
      }
    }

    const payerExists = await dbQueryOne<{ id: string }>(
      `SELECT id FROM members WHERE id = ? AND trip_id = ?`,
      [paidByMemberId, trip.id]
    );
    if (!payerExists) {
      res.status(400).json({ error: 'Selected payer does not belong to this trip.' });
      return;
    }

    const validated = await validateAndComputeSplits({
      tripId: trip.id,
      amountMinor,
      expenseDate,
      splitType,
      participantIds,
      exactSplits,
      overrideMemberIds,
      actorRole: actor.role,
    });

    if (!validated.ok) {
      res.status(validated.status).json({
        error: validated.error,
        data: await getFullTripData(trip.id),
      });
      return;
    }

    if (!allowDuplicate) {
      const cutoffIso = new Date(Date.now() - 5000).toISOString();
      const recentMatch = await dbQueryOne<{ id: string }>(
        `SELECT id FROM expenses
         WHERE trip_id = ? AND LOWER(title) = LOWER(?) AND amount_minor = ? AND category = ?
           AND expense_date = ? AND paid_by_member_id = ? AND split_type = ? AND created_at >= ?
         LIMIT 1`,
        [
          trip.id,
          title,
          amountMinor,
          category,
          expenseDate,
          paidByMemberId,
          splitType,
          cutoffIso,
        ]
      );

      if (recentMatch) {
        res.status(409).json({
          error: 'Duplicate expense submission blocked. Wait a moment or adjust details before saving again.',
          data: await getFullTripData(trip.id),
        });
        return;
      }
    }

    const expenseId = newId('exp');
    const now = new Date().toISOString();

    await runInTransaction(async () => {
      await dbExecute(
        `INSERT INTO expenses (id, trip_id, title, description, amount_minor, category, expense_date, is_fixed_advance, paid_by_member_id, split_type, included_override_ids, created_by_member_id, created_at, updated_at, client_request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          expenseId,
          trip.id,
          title,
          description,
          amountMinor,
          category,
          expenseDate,
          isFixedAdvance ? 1 : 0,
          paidByMemberId,
          splitType,
          JSON.stringify(validated.overrides),
          actor.id,
          now,
          now,
          clientRequestId,
        ]
      );

      for (const sp of validated.splits) {
        await dbExecute(
          `INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`,
          [newId('spl'), expenseId, sp.memberId, sp.amountMinor]
        );
      }

      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        'Expense added',
        `${title} (${formatMinorAsDecimalString(amountMinor, trip.currency)} ${trip.currency}, ${validated.splits.length} split)`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'expense_added', actor.name);
    res.status(201).json({ data });
  })
);

expensesRouter.patch(
  '/api/trips/:idOrCode/expenses/:expenseId',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to edit expenses.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Trip is closed. Reopen the trip to modify expenses.' });
      return;
    }

    const existing = await dbQueryOne<Record<string, unknown>>(
      `SELECT * FROM expenses WHERE id = ? AND trip_id = ?`,
      [req.params.expenseId, trip.id]
    );

    if (!existing) {
      res.status(404).json({
        error: 'This expense was deleted by another member. Synced latest ledger.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    if (req.body?.expectedUpdatedAt && req.body.expectedUpdatedAt !== String(existing.updated_at)) {
      res.status(409).json({
        error: 'This expense was just modified by another member. Refreshed latest entry.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const body = req.body || {};
    const title = String(body.title ?? existing.title).trim();
    const description = String(body.description ?? existing.description ?? '').trim().slice(0, 280);
    const amountMinor = parseSafePositiveMinor(
      body.amountMinor ?? Number(existing.amount_minor),
      trip.currency
    );
    const category = (body.category ?? existing.category) as ExpenseCategory;
    const expenseDateRaw = String(body.expenseDate ?? existing.expense_date).trim();
    const expenseDate = normalizeDateTimeInput(expenseDateRaw, '12:00');
    const isFixedAdvance =
      body.isFixedAdvance !== undefined
        ? Boolean(body.isFixedAdvance)
        : Boolean(Number(existing.is_fixed_advance));
    const paidByMemberId = String(body.paidByMemberId ?? existing.paid_by_member_id).trim();
    const splitType = (body.splitType ?? existing.split_type) as SplitType;
    const participantIds = Array.isArray(body.participantIds) ? body.participantIds.map(String) : [];
    const exactSplits = Array.isArray(body.exactSplits) ? body.exactSplits : [];
    const overrideMemberIds = Array.isArray(body.overrideMemberIds)
      ? body.overrideMemberIds.map(String)
      : [];

    if (!title || amountMinor === null || !VALID_CATEGORIES.has(category)) {
      res.status(400).json({
        error: 'Valid expense title, positive amount within limits, and category are required.',
      });
      return;
    }
    if (!expenseDate) {
      res.status(400).json({ error: 'Expense date must be a real calendar date and valid 24-hour time.' });
      return;
    }
    if (splitType !== 'equal' && splitType !== 'exact') {
      res.status(400).json({ error: 'Split type must be equal or exact.' });
      return;
    }

    const payerExists = await dbQueryOne<{ id: string }>(
      `SELECT id FROM members WHERE id = ? AND trip_id = ?`,
      [paidByMemberId, trip.id]
    );
    if (!payerExists) {
      res.status(400).json({ error: 'Selected payer does not belong to this trip.' });
      return;
    }

    const validated = await validateAndComputeSplits({
      tripId: trip.id,
      amountMinor,
      expenseDate,
      splitType,
      participantIds,
      exactSplits,
      overrideMemberIds,
      actorRole: actor.role,
    });

    if (!validated.ok) {
      res.status(validated.status).json({
        error: validated.error,
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const now = new Date().toISOString();
    await runInTransaction(async () => {
      await dbExecute(
        `UPDATE expenses
         SET title = ?, description = ?, amount_minor = ?, category = ?, expense_date = ?, is_fixed_advance = ?, paid_by_member_id = ?, split_type = ?, included_override_ids = ?, updated_at = ?
         WHERE id = ?`,
        [
          title,
          description,
          amountMinor,
          category,
          expenseDate,
          isFixedAdvance ? 1 : 0,
          paidByMemberId,
          splitType,
          JSON.stringify(validated.overrides),
          now,
          String(existing.id),
        ]
      );

      await dbExecute(`DELETE FROM expense_splits WHERE expense_id = ?`, [String(existing.id)]);
      for (const sp of validated.splits) {
        await dbExecute(
          `INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`,
          [newId('spl'), String(existing.id), sp.memberId, sp.amountMinor]
        );
      }

      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        'Expense updated',
        `${title} (${formatMinorAsDecimalString(amountMinor, trip.currency)} ${trip.currency})`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'expense_updated', actor.name);
    res.json({ data });
  })
);

expensesRouter.delete(
  '/api/trips/:idOrCode/expenses/:expenseId',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to delete expenses.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Trip is closed. Reopen the trip to delete expenses.' });
      return;
    }

    const existing = await dbQueryOne<{ id: string; title: string; updated_at: string }>(
      `SELECT id, title, updated_at FROM expenses WHERE id = ? AND trip_id = ?`,
      [req.params.expenseId, trip.id]
    );

    if (!existing) {
      res.status(404).json({
        error: 'Expense was already removed by another member. Synced latest ledger.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const expectedUpdatedAt =
      typeof req.body?.expectedUpdatedAt === 'string'
        ? req.body.expectedUpdatedAt
        : typeof req.query?.expectedUpdatedAt === 'string'
          ? req.query.expectedUpdatedAt
          : undefined;

    if (expectedUpdatedAt && expectedUpdatedAt !== existing.updated_at) {
      res.status(409).json({
        error: 'This expense was edited by another member just before deletion. Refreshed latest ledger.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    await runInTransaction(async () => {
      await dbExecute(`DELETE FROM expenses WHERE id = ?`, [existing.id]);
      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Expense removed', `Deleted ${existing.title}`);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'expense_deleted', actor.name);
    res.json({ data });
  })
);

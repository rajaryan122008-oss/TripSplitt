import express from 'express';
import {
  dbExecute,
  dbQueryAll,
  dbQueryOne,
  getFullTripData,
  getTripByIdOrCode,
  logAudit,
  newId,
  runInTransaction,
} from '../db.ts';
import {
  computeEqualSplits,
  getMemberWindowStatus,
  isValidDateTimeInput,
  normalizeDateTimeInput,
  parseDateToMs,
} from '../../src/shared/finance.ts';
import type { MemberRole } from '../../src/shared/types.ts';
import {
  asyncHandler,
  broadcastTripUpdate,
  bumpTripVersion,
  getAuthenticatedActor,
  validateContactFields,
} from '../lib/apiHelpers.ts';

export const membersRouter = express.Router();

// Admin (or Self for marking Left/Active): Update member status (active/left) or role (admin/member)
membersRouter.patch(
  '/api/trips/:idOrCode/members/:memberId',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to update member status.' });
      return;
    }

    const target = await dbQueryOne<Record<string, unknown>>(
      `SELECT id, name, role, status, joined_at, left_at FROM members WHERE id = ? AND trip_id = ?`,
      [req.params.memberId, trip.id]
    );

    if (!target) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    if (typeof req.body?.expectedVersion === 'number' && req.body.expectedVersion !== trip.version) {
      res.status(409).json({
        error: 'Trip member list was updated by another user. Synced latest state.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const nextStatus = req.body?.status as 'active' | 'left' | undefined;
    const nextRole = req.body?.role as MemberRole | undefined;
    const leftAtRaw = req.body?.leftAt as string | undefined;
    const joinedAtRaw = req.body?.joinedAt as string | undefined;
    const recalculateLaterExpenses = req.body?.recalculateLaterExpenses !== false;

    if (nextRole && actor.role !== 'admin') {
      res.status(403).json({ error: 'Only a Trip Admin can change member roles.' });
      return;
    }
    if (actor.role !== 'admin' && actor.id !== String(target.id)) {
      res.status(403).json({
        error: 'You can only mark yourself as left/inactive unless you are a Trip Admin.',
      });
      return;
    }

    if (nextStatus && nextStatus !== 'active' && nextStatus !== 'left') {
      res.status(400).json({ error: 'Invalid member status specified.' });
      return;
    }
    if (nextRole && nextRole !== 'admin' && nextRole !== 'member') {
      res.status(400).json({ error: 'Invalid role specified.' });
      return;
    }
    if (joinedAtRaw !== undefined && joinedAtRaw !== '' && !isValidDateTimeInput(joinedAtRaw)) {
      res.status(400).json({ error: 'Invalid join date/time. Enter a real calendar date and 24-hour time.' });
      return;
    }
    if (leftAtRaw !== undefined && leftAtRaw !== '' && !isValidDateTimeInput(leftAtRaw)) {
      res.status(400).json({ error: 'Invalid leave date/time. Enter a real calendar date and 24-hour time.' });
      return;
    }

    if (trip.status === 'closed' && (nextStatus || leftAtRaw || joinedAtRaw)) {
      res.status(400).json({ error: 'Trip is closed. Reopen the trip to modify active/left dates.' });
      return;
    }

    if (nextRole === 'member' && target.role === 'admin') {
      const adminCount = await dbQueryOne<{ cnt: number | string }>(
        `SELECT COUNT(*) AS cnt FROM members WHERE trip_id = ? AND role = 'admin'`,
        [trip.id]
      );
      if (Number(adminCount?.cnt || 0) <= 1) {
        res.status(400).json({ error: 'A trip must retain at least one Trip Admin.' });
        return;
      }
    }

    const candidateJoinedAt =
      joinedAtRaw && isValidDateTimeInput(joinedAtRaw)
        ? normalizeDateTimeInput(joinedAtRaw, '09:00') || String(target.joined_at)
        : String(target.joined_at);

    const candidateLeftAt =
      nextStatus === 'active'
        ? null
        : nextStatus === 'left' || (req.body?.status === undefined && String(target.status) === 'left' && leftAtRaw)
          ? leftAtRaw && isValidDateTimeInput(leftAtRaw)
            ? normalizeDateTimeInput(leftAtRaw, '18:00') || new Date().toISOString().slice(0, 16)
            : new Date().toISOString().slice(0, 16)
          : target.left_at
            ? String(target.left_at)
            : null;

    if (candidateLeftAt && parseDateToMs(candidateLeftAt) < parseDateToMs(candidateJoinedAt)) {
      res.status(400).json({ error: 'Leave date and time cannot be earlier than join date and time.' });
      return;
    }

    let adjustedExpensesCount = 0;
    let skippedCustomCount = 0;
    let finalStatus = String(target.status);
    let finalLeftAt: string | null = target.left_at ? String(target.left_at) : null;

    await runInTransaction(async () => {
      const targetId = String(target.id);
      const updatedRole = nextRole || String(target.role);
      const updatedStatus =
        nextStatus || (candidateLeftAt && nextStatus === undefined && leftAtRaw ? 'left' : String(target.status));
      const updatedLeftAt = candidateLeftAt;
      const updatedJoinedAt = candidateJoinedAt;

      await dbExecute(
        `UPDATE members SET role = ?, status = ?, joined_at = ?, left_at = ? WHERE id = ?`,
        [updatedRole, updatedStatus, updatedJoinedAt, updatedLeftAt, targetId]
      );

      if (updatedStatus === 'left' && updatedLeftAt && recalculateLaterExpenses) {
        const expenseRows = await dbQueryAll<{
          id: string;
          amount_minor: number | string;
          expense_date: string;
          is_fixed_advance: number | string;
          split_type: string;
          included_override_ids: string;
        }>(
          `SELECT id, amount_minor, expense_date, is_fixed_advance, split_type, included_override_ids
           FROM expenses WHERE trip_id = ?`,
          [trip.id]
        );

        const nowIso = new Date().toISOString();
        const updatedMemberSnapshot = {
          id: targetId,
          tripId: trip.id,
          name: String(target.name),
          role: updatedRole as MemberRole,
          status: 'left' as const,
          joinedAt: updatedJoinedAt,
          leftAt: updatedLeftAt,
          email: '',
          phone: '',
          upiId: '',
          upiQr: '',
          contactNote: '',
        };

        for (const exp of expenseRows) {
          const win = getMemberWindowStatus(updatedMemberSnapshot, exp.expense_date);
          const isAfterLeftPoint = !win.eligible && Boolean(win.reason?.startsWith('Left'));
          if (!isAfterLeftPoint) continue;

          let overrides: string[] = [];
          try {
            const parsed = JSON.parse(exp.included_override_ids || '[]');
            if (Array.isArray(parsed)) overrides = parsed.map(String);
          } catch {
            overrides = [];
          }

          if (overrides.includes(targetId)) continue;

          const splitRows = await dbQueryAll<{ member_id: string }>(
            `SELECT member_id FROM expense_splits WHERE expense_id = ?`,
            [exp.id]
          );

          if (!splitRows.some((s) => s.member_id === targetId)) continue;

          const isFixed = Boolean(Number(exp.is_fixed_advance));
          if (isFixed || exp.split_type !== 'equal') {
            if (!isFixed) {
              skippedCustomCount += 1;
            }
            continue;
          }

          const remainingIds = splitRows
            .map((s) => s.member_id)
            .filter((id) => id !== targetId);

          if (remainingIds.length === 0) {
            skippedCustomCount += 1;
            continue;
          }

          const newSplits = computeEqualSplits(Number(exp.amount_minor), remainingIds);
          await dbExecute(`DELETE FROM expense_splits WHERE expense_id = ?`, [exp.id]);
          for (const sp of newSplits) {
            await dbExecute(
              `INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`,
              [newId('spl'), exp.id, sp.memberId, sp.amountMinor]
            );
          }
          await dbExecute(`UPDATE expenses SET updated_at = ? WHERE id = ?`, [nowIso, exp.id]);
          adjustedExpensesCount += 1;
        }
      }

      finalStatus = updatedStatus;
      finalLeftAt = updatedLeftAt;

      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        'Member updated',
        `${target.name}: role=${updatedRole}, status=${updatedStatus}${updatedLeftAt ? ` (left ${updatedLeftAt.replace('T', ' ')})` : ''}${adjustedExpensesCount > 0 ? `; excluded from ${adjustedExpensesCount} later expense(s)` : ''}`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'member_updated', actor.name);

    let notice: string | undefined;
    if (finalStatus === 'left' && finalLeftAt) {
      notice = `${target.name} marked left/inactive from ${finalLeftAt.replace('T', ' ')}.`;
      if (adjustedExpensesCount > 0) {
        notice += ` Removed from ${adjustedExpensesCount} later equal expense(s) and updated balances.`;
      }
      if (skippedCustomCount > 0) {
        notice += ` ${skippedCustomCount} exact-split or sole-payer later expense(s) kept as entered.`;
      }
    } else if (nextStatus === 'active') {
      notice = `${target.name} is marked active again for upcoming expenses.`;
    }

    res.json({ data, notice });
  })
);

// Self or Admin: Update a member's contact details (email, phone, UPI / preference note)
membersRouter.patch(
  '/api/trips/:idOrCode/members/:memberId/contact',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to update contact details.' });
      return;
    }

    const target = await dbQueryOne<{ id: string; name: string }>(
      `SELECT id, name FROM members WHERE id = ? AND trip_id = ?`,
      [req.params.memberId, trip.id]
    );

    if (!target) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    if (actor.id !== target.id && actor.role !== 'admin') {
      res.status(403).json({
        error: 'You can only edit your own contact info unless you are a Trip Admin.',
      });
      return;
    }

    const contactCheck = validateContactFields({
      email: req.body?.email,
      phone: req.body?.phone,
      upiId: req.body?.upiId,
      upiQr: req.body?.upiQr,
      contactNote: req.body?.contactNote,
    });
    if (!contactCheck.ok) {
      res.status(400).json({ error: contactCheck.error });
      return;
    }

    const { email, phone, upiId, upiQr, contactNote } = contactCheck.fields;

    await runInTransaction(async () => {
      await dbExecute(
        `UPDATE members SET email = ?, phone = ?, upi_id = ?, upi_qr = ?, contact_note = ? WHERE id = ? AND trip_id = ?`,
        [email, phone, upiId, upiQr, contactNote, target.id, trip.id]
      );
      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Contact updated', `Updated contact info for ${target.name}`);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'member_contact_updated', actor.name);
    res.json({ data });
  })
);

// Send a group note or direct message to another trip member
membersRouter.post(
  '/api/trips/:idOrCode/messages',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to message group members.' });
      return;
    }

    const messageBody = String(req.body?.body || '').trim();
    if (!messageBody) {
      res.status(400).json({ error: 'Message text cannot be empty.' });
      return;
    }
    if (messageBody.length > 500) {
      res.status(400).json({ error: 'Keep messages concise (under 500 characters).' });
      return;
    }

    const recipientIdRaw = req.body?.recipientMemberId
      ? String(req.body.recipientMemberId).trim()
      : null;

    let recipientName: string | null = null;
    if (recipientIdRaw) {
      const recipient = await dbQueryOne<{ id: string; name: string }>(
        `SELECT id, name FROM members WHERE id = ? AND trip_id = ?`,
        [recipientIdRaw, trip.id]
      );
      if (!recipient) {
        res.status(404).json({ error: 'Selected recipient is not part of this trip.' });
        return;
      }
      recipientName = recipient.name;
    }

    await runInTransaction(async () => {
      await dbExecute(
        `INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [newId('msg'), trip.id, actor.id, recipientIdRaw, messageBody, new Date().toISOString()]
      );

      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        recipientName ? 'Direct message' : 'Group note',
        recipientName
          ? `Sent note to ${recipientName}`
          : `Posted group note (${messageBody.slice(0, 60)}${messageBody.length > 60 ? '...' : ''})`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'message_posted', actor.name);
    res.status(201).json({ data });
  })
);

// Create an activity poll in the group section
membersRouter.post(
  '/api/trips/:idOrCode/polls',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to create a poll.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Trip is closed. Reopen the trip to create new polls.' });
      return;
    }

    const question = String(req.body?.question || '').trim();
    const stopName = String(req.body?.stopName || '').trim().slice(0, 80);
    const allowMultiple = Boolean(req.body?.allowMultiple);
    const rawOptions = Array.isArray(req.body?.options) ? req.body.options : [];

    if (!question) {
      res.status(400).json({ error: 'Poll question is required.' });
      return;
    }
    if (question.length > 180) {
      res.status(400).json({ error: 'Poll question must be 180 characters or fewer.' });
      return;
    }

    const seenLabels = new Set<string>();
    const cleanOptions: string[] = [];
    for (const item of rawOptions) {
      const label = String(item || '').trim().slice(0, 100);
      if (!label) continue;
      const key = label.toLowerCase();
      if (seenLabels.has(key)) continue;
      seenLabels.add(key);
      cleanOptions.push(label);
    }

    if (cleanOptions.length < 2) {
      res.status(400).json({ error: 'Add at least 2 distinct activity options for members to vote on.' });
      return;
    }
    if (cleanOptions.length > 8) {
      res.status(400).json({ error: 'Polls support up to 8 activity options.' });
      return;
    }

    const pollId = newId('poll');
    const nowIso = new Date().toISOString();

    await runInTransaction(async () => {
      await dbExecute(
        `INSERT INTO trip_polls (id, trip_id, question, stop_name, allow_multiple, status, created_by_member_id, created_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
        [pollId, trip.id, question, stopName, allowMultiple ? 1 : 0, actor.id, nowIso]
      );

      for (let idx = 0; idx < cleanOptions.length; idx += 1) {
        await dbExecute(
          `INSERT INTO trip_poll_options (id, poll_id, position, label) VALUES (?, ?, ?, ?)`,
          [newId('popt'), pollId, idx, cleanOptions[idx]]
        );
      }

      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        'Poll created',
        `${question} (${cleanOptions.length} options${stopName ? `, ${stopName}` : ''})`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'poll_created', actor.name);
    res.status(201).json({ data, pollId });
  })
);

// Cast or toggle vote on an activity poll option
membersRouter.post(
  '/api/trips/:idOrCode/polls/:pollId/vote',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to vote on polls.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Trip is closed. Polls are locked.' });
      return;
    }

    const poll = await dbQueryOne<{
      id: string;
      question: string;
      allow_multiple: number | string;
      status: string;
    }>(
      `SELECT id, question, allow_multiple, status FROM trip_polls WHERE id = ? AND trip_id = ?`,
      [req.params.pollId, trip.id]
    );

    if (!poll) {
      res.status(404).json({ error: 'Poll not found.' });
      return;
    }
    if (poll.status === 'closed') {
      res.status(400).json({ error: 'This poll is closed. Reopen it to change votes.' });
      return;
    }

    const optionId = String(req.body?.optionId || '').trim();
    if (!optionId) {
      res.status(400).json({ error: 'Select an activity option to vote.' });
      return;
    }

    const option = await dbQueryOne<{ id: string; label: string }>(
      `SELECT id, label FROM trip_poll_options WHERE id = ? AND poll_id = ?`,
      [optionId, poll.id]
    );

    if (!option) {
      res.status(404).json({ error: 'Selected poll option was not found.' });
      return;
    }

    const allowMultiple = Boolean(Number(poll.allow_multiple));

    await runInTransaction(async () => {
      const existingVote = await dbQueryOne<{ id: string }>(
        `SELECT id FROM trip_poll_votes WHERE poll_id = ? AND option_id = ? AND member_id = ?`,
        [poll.id, option.id, actor.id]
      );

      if (!allowMultiple) {
        await dbExecute(`DELETE FROM trip_poll_votes WHERE poll_id = ? AND member_id = ?`, [
          poll.id,
          actor.id,
        ]);
        if (!existingVote) {
          await dbExecute(
            `INSERT INTO trip_poll_votes (id, poll_id, option_id, member_id, created_at) VALUES (?, ?, ?, ?, ?)`,
            [newId('pvot'), poll.id, option.id, actor.id, new Date().toISOString()]
          );
        }
      } else if (existingVote) {
        await dbExecute(`DELETE FROM trip_poll_votes WHERE id = ?`, [existingVote.id]);
      } else {
        await dbExecute(
          `INSERT INTO trip_poll_votes (id, poll_id, option_id, member_id, created_at) VALUES (?, ?, ?, ?, ?)`,
          [newId('pvot'), poll.id, option.id, actor.id, new Date().toISOString()]
        );
      }

      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        existingVote ? 'Poll vote removed' : 'Poll vote cast',
        `${option.label} — "${poll.question}"`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'poll_voted', actor.name);
    res.json({ data });
  })
);

// Close or reopen an activity poll (creator or Trip Admin)
membersRouter.patch(
  '/api/trips/:idOrCode/polls/:pollId',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to update polls.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Trip is closed. Reopen the trip to update polls.' });
      return;
    }

    const poll = await dbQueryOne<{
      id: string;
      question: string;
      status: string;
      created_by_member_id: string;
    }>(
      `SELECT id, question, status, created_by_member_id FROM trip_polls WHERE id = ? AND trip_id = ?`,
      [req.params.pollId, trip.id]
    );

    if (!poll) {
      res.status(404).json({ error: 'Poll not found.' });
      return;
    }

    if (actor.role !== 'admin' && poll.created_by_member_id !== actor.id) {
      res.status(403).json({ error: 'Only the poll creator or a Trip Admin can close or reopen this poll.' });
      return;
    }

    const nextStatus = req.body?.status as 'open' | 'closed';
    if (nextStatus !== 'open' && nextStatus !== 'closed') {
      res.status(400).json({ error: 'Poll status must be open or closed.' });
      return;
    }

    await runInTransaction(async () => {
      await dbExecute(`UPDATE trip_polls SET status = ? WHERE id = ?`, [nextStatus, poll.id]);
      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        nextStatus === 'closed' ? 'Poll closed' : 'Poll reopened',
        poll.question
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'poll_updated', actor.name);
    res.json({ data });
  })
);

// Delete an activity poll (creator or Trip Admin)
membersRouter.delete(
  '/api/trips/:idOrCode/polls/:pollId',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to delete polls.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Trip is closed. Reopen the trip to delete polls.' });
      return;
    }

    const poll = await dbQueryOne<{
      id: string;
      question: string;
      created_by_member_id: string;
    }>(
      `SELECT id, question, created_by_member_id FROM trip_polls WHERE id = ? AND trip_id = ?`,
      [req.params.pollId, trip.id]
    );

    if (!poll) {
      res.status(404).json({ error: 'Poll not found.' });
      return;
    }

    if (actor.role !== 'admin' && poll.created_by_member_id !== actor.id) {
      res.status(403).json({ error: 'Only the poll creator or a Trip Admin can delete this poll.' });
      return;
    }

    await runInTransaction(async () => {
      await dbExecute(`DELETE FROM trip_polls WHERE id = ?`, [poll.id]);
      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Poll deleted', poll.question);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'poll_deleted', actor.name);
    res.json({ data });
  })
);

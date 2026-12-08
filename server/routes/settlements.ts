import express from 'express';
import {
  dbExecute,
  dbQueryOne,
  getFullTripData,
  getNotificationsForMember,
  getTripByIdOrCode,
  logAudit,
  newId,
  runInTransaction,
} from '../db.ts';
import { computeTripAnalytics, formatMoney } from '../../src/shared/finance.ts';
import type { TripNotification } from '../../src/shared/types.ts';
import {
  asyncHandler,
  broadcastNotificationPing,
  broadcastTripUpdate,
  bumpTripVersion,
  getAuthenticatedActor,
  parseSafePositiveMinor,
  verifyMemberToken,
} from '../lib/apiHelpers.ts';

export const settlementsRouter = express.Router();

// Mark or unmark a settlement transfer as paid
settlementsRouter.post(
  '/api/trips/:idOrCode/settlements/toggle',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to update settlement status.' });
      return;
    }

    const fromMemberId = String(req.body?.fromMemberId || '');
    const toMemberId = String(req.body?.toMemberId || '');
    const amountMinor = parseSafePositiveMinor(req.body?.amountMinor, trip.currency);
    const hasDesiredPaid = typeof req.body?.desiredPaid === 'boolean';
    const desiredPaid = hasDesiredPaid ? Boolean(req.body.desiredPaid) : undefined;

    if (!fromMemberId || !toMemberId || amountMinor === null) {
      res.status(400).json({ error: 'Invalid settlement transfer details.' });
      return;
    }

    let changed = false;
    await runInTransaction(async () => {
      const existing = await dbQueryOne<{ id: string }>(
        `SELECT id FROM settlement_records
         WHERE trip_id = ? AND from_member_id = ? AND to_member_id = ? AND amount_minor = ?`,
        [trip.id, fromMemberId, toMemberId, amountMinor]
      );

      const shouldBePaid = hasDesiredPaid ? Boolean(desiredPaid) : !existing;

      if (!shouldBePaid && existing) {
        await dbExecute(`DELETE FROM settlement_records WHERE id = ?`, [existing.id]);
        await logAudit(trip.id, actor.name, 'Settlement unmarked', 'Reverted paid status on transfer');
        changed = true;
      } else if (shouldBePaid && !existing) {
        await dbExecute(
          `INSERT INTO settlement_records (id, trip_id, from_member_id, to_member_id, amount_minor, marked_paid_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [newId('stl'), trip.id, fromMemberId, toMemberId, amountMinor, new Date().toISOString()]
        );
        await logAudit(trip.id, actor.name, 'Settlement paid', 'Marked transfer as paid');
        changed = true;
      }

      if (changed) {
        await bumpTripVersion(trip.id);
      }
    });

    const data = await getFullTripData(trip.id);
    if (changed) {
      await broadcastTripUpdate(trip.id, 'settlement_toggled', actor.name);
    }
    res.json({ data });
  })
);

// In-app payment notifications & reminders (strictly recipient-scoped)
settlementsRouter.get(
  '/api/trips/:idOrCode/notifications',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }
    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const notifications = await getNotificationsForMember(trip.id, actor.id);
    const unreadCount = notifications.filter((n) => !n.isRead).length;
    res.json({ notifications, unreadCount });
  })
);

settlementsRouter.post(
  '/api/notifications/inbox',
  asyncHandler(async (req, res) => {
    const rawSessions = Array.isArray(req.body?.sessions) ? req.body.sessions.slice(0, 50) : [];
    const seenKeys = new Set<string>();
    const combined: TripNotification[] = [];

    for (const item of rawSessions) {
      const token = typeof item?.token === 'string' ? item.token.trim() : '';
      if (!token) continue;
      const verified = verifyMemberToken(token);
      if (!verified) continue;
      const key = `${verified.tripId}:${verified.memberId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const memberExists = await dbQueryOne<{ id: string }>(
        `SELECT id FROM members WHERE id = ? AND trip_id = ?`,
        [verified.memberId, verified.tripId]
      );
      if (!memberExists) continue;

      const list = await getNotificationsForMember(verified.tripId, verified.memberId);
      combined.push(...list);
    }

    combined.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const unreadCount = combined.filter((n) => !n.isRead).length;
    res.json({ notifications: combined, unreadCount });
  })
);

settlementsRouter.post(
  '/api/trips/:idOrCode/notifications',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }
    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const recipientMemberId = String(req.body?.recipientMemberId || '').trim();
    const amountMinor = parseSafePositiveMinor(req.body?.amountMinor, trip.currency);
    const customMessage = String(req.body?.message || '').trim().slice(0, 240);

    if (!recipientMemberId || amountMinor === null) {
      res.status(400).json({ error: 'Valid recipient and amount are required.' });
      return;
    }
    if (recipientMemberId === actor.id) {
      res.status(400).json({ error: 'You cannot send a payment reminder to yourself.' });
      return;
    }

    const recipientExists = await dbQueryOne<{ id: string; name: string }>(
      `SELECT id, name FROM members WHERE id = ? AND trip_id = ?`,
      [recipientMemberId, trip.id]
    );
    if (!recipientExists) {
      res.status(400).json({ error: 'Recipient member does not belong to this trip.' });
      return;
    }

    const fullTrip = await getFullTripData(trip.id);
    if (!fullTrip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const analytics = computeTripAnalytics(
      fullTrip.members,
      fullTrip.expenses,
      fullTrip.trip.startDate,
      fullTrip.trip.endDate
    );

    const matchingTransfer = analytics.simplifiedSettlements.find(
      (tr) =>
        tr.fromMemberId === recipientMemberId &&
        tr.toMemberId === actor.id &&
        tr.amountMinor === amountMinor
    );
    if (!matchingTransfer) {
      res.status(403).json({
        error: 'Only the creditor owed this active settlement amount can send a payment reminder.',
      });
      return;
    }

    const alreadyPaid = fullTrip.settlementRecords.some(
      (sr) =>
        sr.fromMemberId === recipientMemberId &&
        sr.toMemberId === actor.id &&
        sr.amountMinor === amountMinor
    );
    if (alreadyPaid) {
      res.status(400).json({ error: 'This settlement transfer has already been marked as paid.' });
      return;
    }

    const existingUnread = await dbQueryOne<{ id: string }>(
      `SELECT id FROM trip_notifications
       WHERE trip_id = ? AND recipient_member_id = ?
         AND (sender_member_id = ? OR (sender_member_id = '' AND sender_name = ?))
         AND amount_minor = ? AND is_read = 0`,
      [trip.id, recipientMemberId, actor.id, actor.name, amountMinor]
    );
    if (existingUnread) {
      res.status(409).json({
        error: `An unread payment reminder for ${recipientExists.name} (${formatMoney(amountMinor, trip.currency)}) is already pending.`,
        duplicate: true,
      });
      return;
    }

    const notifId = newId('notif');
    const now = new Date().toISOString();
    const formattedAmount = formatMoney(amountMinor, trip.currency);
    const message =
      customMessage ||
      `${actor.name} has reminded you about your pending ${trip.name} settlement of ${formattedAmount}.`;

    await runInTransaction(async () => {
      await dbExecute(
        `INSERT INTO trip_notifications (id, trip_id, recipient_member_id, sender_member_id, sender_name, amount_minor, currency, message, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          notifId,
          trip.id,
          recipientMemberId,
          actor.id,
          actor.name,
          amountMinor,
          trip.currency,
          message,
          now,
        ]
      );
      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        'Reminder sent',
        `Sent in-app payment reminder to ${recipientExists.name} (${formattedAmount})`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'notification_created', actor.name);
    broadcastNotificationPing(trip.id, recipientMemberId);
    res.status(201).json({
      success: true,
      notification: {
        id: notifId,
        tripId: trip.id,
        tripName: trip.name,
        tripJoinCode: trip.joinCode,
        recipientMemberId,
        senderMemberId: actor.id,
        senderName: actor.name,
        amountMinor,
        currency: trip.currency,
        message,
        isRead: false,
        createdAt: now,
      },
      data,
    });
  })
);

settlementsRouter.patch(
  '/api/trips/:idOrCode/notifications/read-all',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }
    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    await runInTransaction(async () => {
      await dbExecute(
        `UPDATE trip_notifications SET is_read = 1 WHERE trip_id = ? AND recipient_member_id = ?`,
        [trip.id, actor.id]
      );
      await bumpTripVersion(trip.id);
    });

    const notifications = await getNotificationsForMember(trip.id, actor.id);
    broadcastNotificationPing(trip.id, actor.id);
    res.json({ notifications, unreadCount: 0 });
  })
);

settlementsRouter.patch(
  '/api/trips/:idOrCode/notifications/:notificationId/read',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }
    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const notificationId = req.params.notificationId;
    const existing = await dbQueryOne<{ id: string; recipient_member_id: string }>(
      `SELECT id, recipient_member_id FROM trip_notifications WHERE id = ? AND trip_id = ?`,
      [notificationId, trip.id]
    );

    if (!existing) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    if (existing.recipient_member_id !== actor.id) {
      res.status(403).json({ error: 'You can only mark your own notifications as read.' });
      return;
    }

    await runInTransaction(async () => {
      await dbExecute(
        `UPDATE trip_notifications SET is_read = 1 WHERE id = ? AND trip_id = ? AND recipient_member_id = ?`,
        [notificationId, trip.id, actor.id]
      );
      await bumpTripVersion(trip.id);
    });

    const notifications = await getNotificationsForMember(trip.id, actor.id);
    const unreadCount = notifications.filter((n) => !n.isRead).length;
    broadcastNotificationPing(trip.id, actor.id);
    res.json({ notifications, unreadCount });
  })
);

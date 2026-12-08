import express from 'express';
import {
  dbExecute,
  dbQueryAll,
  dbQueryOne,
  getFullTripData,
  getTripByIdOrCode,
  logAudit,
  newId,
  normalizeStopPositions,
  runInTransaction,
} from '../db.ts';
import { generateStopGuide, GuideGenerationError } from '../travelIntelligence.ts';
import {
  isValidDateTimeInput,
  normalizeDateTimeInput,
  parseDateToMs,
} from '../../src/shared/finance.ts';
import type { TravelMode } from '../../src/shared/types.ts';
import {
  asyncHandler,
  broadcastTripUpdate,
  bumpTripVersion,
  getAuthenticatedActor,
  syncTripEndpointsFromStops,
  VALID_TRAVEL_MODES,
} from '../lib/apiHelpers.ts';

export const stopsRouter = express.Router();

// Add a stop (supports inserting at any index, e.g. between two existing stops)
stopsRouter.post(
  '/api/trips/:idOrCode/stops',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to edit the route.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Reopen the trip to modify route stops.' });
      return;
    }

    const expectedVersion = req.body?.expectedVersion;
    if (typeof expectedVersion === 'number' && expectedVersion !== trip.version) {
      res.status(409).json({
        error: 'The route was modified concurrently by another member. Synced latest route.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Stop name is required.' });
      return;
    }

    const arrivalAtRaw = req.body?.arrivalAt ? String(req.body.arrivalAt).trim() : null;
    const departureAtRaw = req.body?.departureAt ? String(req.body.departureAt).trim() : null;
    if (arrivalAtRaw && !isValidDateTimeInput(arrivalAtRaw)) {
      res.status(400).json({ error: 'Stop arrival must be a real calendar date and valid 24-hour time.' });
      return;
    }
    if (departureAtRaw && !isValidDateTimeInput(departureAtRaw)) {
      res.status(400).json({ error: 'Stop departure must be a real calendar date and valid 24-hour time.' });
      return;
    }
    if (arrivalAtRaw && departureAtRaw && parseDateToMs(departureAtRaw) < parseDateToMs(arrivalAtRaw)) {
      res.status(400).json({ error: 'Stop departure cannot be earlier than arrival.' });
      return;
    }
    const arrivalAt = arrivalAtRaw ? normalizeDateTimeInput(arrivalAtRaw, '09:00') : null;
    const departureAt = departureAtRaw ? normalizeDateTimeInput(departureAtRaw, '18:00') : null;
    const durationLabel = String(req.body?.durationLabel || '').trim();
    const notes = String(req.body?.notes || '').trim();
    const travelModeToNext = VALID_TRAVEL_MODES.has(req.body?.travelModeToNext)
      ? (req.body.travelModeToNext as TravelMode)
      : 'car_cab';

    const insertIndexRaw = req.body?.insertAtPosition;

    await runInTransaction(async () => {
      const existingStops = await dbQueryAll<{ id: string; position: number | string }>(
        `SELECT id, position FROM stops WHERE trip_id = ? ORDER BY position ASC`,
        [trip.id]
      );

      const targetPos =
        typeof insertIndexRaw === 'number'
          ? Math.max(0, Math.min(insertIndexRaw, existingStops.length))
          : Math.max(0, existingStops.length - 1);

      for (let i = existingStops.length - 1; i >= targetPos; i -= 1) {
        await dbExecute(`UPDATE stops SET position = position + 1 WHERE id = ?`, [existingStops[i].id]);
      }

      const isAppendingAtEnd = targetPos === existingStops.length && existingStops.length > 0;
      if (isAppendingAtEnd && req.body?.travelModeToNext && VALID_TRAVEL_MODES.has(req.body.travelModeToNext)) {
        await dbExecute(`UPDATE stops SET travel_mode_to_next = ? WHERE id = ?`, [
          travelModeToNext,
          existingStops[existingStops.length - 1].id,
        ]);
      }

      const stopId = newId('stp');
      await dbExecute(
        `INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
         VALUES (?, ?, ?, ?, 'intermediate', ?, ?, ?, ?, ?)`,
        [
          stopId,
          trip.id,
          targetPos,
          name,
          arrivalAt,
          departureAt,
          durationLabel,
          notes,
          isAppendingAtEnd ? null : travelModeToNext,
        ]
      );

      await normalizeStopPositions(trip.id);
      await syncTripEndpointsFromStops(trip.id);
      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Stop added', `Added ${name} at position ${targetPos + 1}`);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'stop_added', actor.name);
    res.status(201).json({ data });
  })
);

// Edit a stop or its travel mode to the next stop
stopsRouter.patch(
  '/api/trips/:idOrCode/stops/:stopId',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to edit stops.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Reopen the trip to modify route stops.' });
      return;
    }

    if (typeof req.body?.expectedVersion === 'number' && req.body.expectedVersion !== trip.version) {
      res.status(409).json({
        error: 'Another member updated the route at the same time. Synced latest route.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const stop = await dbQueryOne<Record<string, unknown>>(
      `SELECT * FROM stops WHERE id = ? AND trip_id = ?`,
      [req.params.stopId, trip.id]
    );

    if (!stop) {
      res.status(404).json({
        error: 'Stop was removed by another member. Synced latest route.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : String(stop.name);
    if (!nextName) {
      res.status(400).json({ error: 'Stop name cannot be empty.' });
      return;
    }

    const nextArrivalRaw =
      req.body?.arrivalAt !== undefined
        ? req.body.arrivalAt
          ? String(req.body.arrivalAt).trim()
          : null
        : stop.arrival_at
          ? String(stop.arrival_at)
          : null;
    const nextDepartureRaw =
      req.body?.departureAt !== undefined
        ? req.body.departureAt
          ? String(req.body.departureAt).trim()
          : null
        : stop.departure_at
          ? String(stop.departure_at)
          : null;
    if (nextArrivalRaw && !isValidDateTimeInput(nextArrivalRaw)) {
      res.status(400).json({ error: 'Stop arrival must be a real calendar date and valid 24-hour time.' });
      return;
    }
    if (nextDepartureRaw && !isValidDateTimeInput(nextDepartureRaw)) {
      res.status(400).json({ error: 'Stop departure must be a real calendar date and valid 24-hour time.' });
      return;
    }
    if (nextArrivalRaw && nextDepartureRaw && parseDateToMs(nextDepartureRaw) < parseDateToMs(nextArrivalRaw)) {
      res.status(400).json({ error: 'Stop departure cannot be earlier than arrival.' });
      return;
    }
    const nextArrival = nextArrivalRaw ? normalizeDateTimeInput(nextArrivalRaw, '09:00') : null;
    const nextDeparture = nextDepartureRaw ? normalizeDateTimeInput(nextDepartureRaw, '18:00') : null;
    const nextDuration =
      req.body?.durationLabel !== undefined
        ? String(req.body.durationLabel).trim()
        : String(stop.duration_label || '');
    const nextNotes =
      req.body?.notes !== undefined ? String(req.body.notes).trim() : String(stop.notes || '');

    let nextMode = stop.travel_mode_to_next ? String(stop.travel_mode_to_next) : null;
    if (req.body?.travelModeToNext !== undefined) {
      if (req.body.travelModeToNext === null) {
        nextMode = null;
      } else if (VALID_TRAVEL_MODES.has(req.body.travelModeToNext)) {
        nextMode = req.body.travelModeToNext;
      } else {
        res.status(400).json({ error: 'Unsupported travel mode.' });
        return;
      }
    }

    await runInTransaction(async () => {
      await dbExecute(
        `UPDATE stops SET name = ?, arrival_at = ?, departure_at = ?, duration_label = ?, notes = ?, travel_mode_to_next = ?
         WHERE id = ?`,
        [nextName, nextArrival, nextDeparture, nextDuration, nextNotes, nextMode, String(stop.id)]
      );

      await normalizeStopPositions(trip.id);
      await syncTripEndpointsFromStops(trip.id);
      await bumpTripVersion(trip.id);
      await logAudit(
        trip.id,
        actor.name,
        'Stop updated',
        req.body?.travelModeToNext
          ? `Updated ${nextName} leg mode to ${req.body.travelModeToNext}`
          : `Updated ${nextName} details`
      );
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'stop_updated', actor.name);
    res.json({ data });
  })
);

// Reorder stops (supports concurrent conflict detection via expectedVersion)
stopsRouter.post(
  '/api/trips/:idOrCode/stops/reorder',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to reorder stops.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Reopen the trip to reorder stops.' });
      return;
    }

    if (typeof req.body?.expectedVersion === 'number' && req.body.expectedVersion !== trip.version) {
      res.status(409).json({
        error: 'Another member updated the route at the same time. Refreshed latest route order.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const orderedStopIds = Array.isArray(req.body?.orderedStopIds)
      ? (req.body.orderedStopIds as string[])
      : [];
    const existing = await dbQueryAll<{ id: string }>(
      `SELECT id FROM stops WHERE trip_id = ? ORDER BY position ASC`,
      [trip.id]
    );

    if (
      orderedStopIds.length !== existing.length ||
      !existing.every((e) => orderedStopIds.includes(e.id))
    ) {
      res.status(400).json({ error: 'Stop list mismatch during reorder. Refreshed latest stops.' });
      return;
    }

    await runInTransaction(async () => {
      for (let idx = 0; idx < orderedStopIds.length; idx += 1) {
        await dbExecute(`UPDATE stops SET position = ? WHERE id = ? AND trip_id = ?`, [
          idx,
          orderedStopIds[idx],
          trip.id,
        ]);
      }
      await normalizeStopPositions(trip.id);
      const ordered = await syncTripEndpointsFromStops(trip.id);
      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Route reordered', ordered.map((s) => s.name).join(' -> '));
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'route_reordered', actor.name);
    res.json({ data });
  })
);

// Delete a stop (must leave at least 2 stops: origin + destination)
stopsRouter.delete(
  '/api/trips/:idOrCode/stops/:stopId',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor) {
      res.status(401).json({ error: 'Select or join as a trip member to remove stops.' });
      return;
    }
    if (trip.status === 'closed') {
      res.status(400).json({ error: 'Reopen the trip to modify route stops.' });
      return;
    }

    if (typeof req.body?.expectedVersion === 'number' && req.body.expectedVersion !== trip.version) {
      res.status(409).json({
        error: 'Another member updated the route at the same time. Synced latest route.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const countRow = await dbQueryOne<{ cnt: number | string }>(
      `SELECT COUNT(*) AS cnt FROM stops WHERE trip_id = ?`,
      [trip.id]
    );
    if (Number(countRow?.cnt || 0) <= 2) {
      res.status(400).json({ error: 'A route requires at least an origin and a destination stop.' });
      return;
    }

    const target = await dbQueryOne<{ id: string; name: string }>(
      `SELECT id, name FROM stops WHERE id = ? AND trip_id = ?`,
      [req.params.stopId, trip.id]
    );

    if (!target) {
      res.status(404).json({
        error: 'Stop was already removed by another member. Synced latest route.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    await runInTransaction(async () => {
      await dbExecute(`DELETE FROM stops WHERE id = ?`, [target.id]);
      await normalizeStopPositions(trip.id);
      await syncTripEndpointsFromStops(trip.id);
      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Stop removed', `Removed ${target.name} from route`);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'stop_removed', actor.name);
    res.json({ data });
  })
);

// Grounded Gemini AI + Wikivoyage/Wikipedia-backed Places & Food Tips for a stop/destination
stopsRouter.post(
  '/api/trips/:idOrCode/stops/:stopId/suggestions',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const stops = await dbQueryAll<{
      id: string;
      position: number | string;
      name: string;
      travel_mode_to_next: string | null;
    }>(
      `SELECT id, position, name, travel_mode_to_next FROM stops WHERE trip_id = ? ORDER BY position ASC`,
      [trip.id]
    );

    const idx = stops.findIndex((s) => s.id === req.params.stopId);
    if (idx === -1) {
      res.status(404).json({ error: 'Stop not found.' });
      return;
    }

    const targetStop = stops[idx];
    const prevStop = idx > 0 ? stops[idx - 1] : null;
    const forceRefresh = Boolean(req.body?.forceRefresh) || req.query?.refresh === '1';

    try {
      const suggestion = await generateStopGuide({
        stopName: targetStop.name,
        tripDestination: trip.destination,
        tripOrigin: trip.origin,
        tripName: trip.name,
        prevStopName: prevStop?.name || null,
        travelModeToNext: prevStop?.travel_mode_to_next || null,
        forceRefresh,
      });
      res.json({ suggestion });
    } catch (err) {
      if (err instanceof GuideGenerationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(503).json({
        error: `Could not load verified Places & Food Tips for "${targetStop.name}" right now.`,
      });
    }
  })
);

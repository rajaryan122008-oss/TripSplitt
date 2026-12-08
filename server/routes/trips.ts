import express from 'express';
import {
  dbExecute,
  dbQueryOne,
  getFullTripData,
  getStorageMode,
  getTripByIdOrCode,
  listTripSummaries,
  logAudit,
  newId,
  runInTransaction,
} from '../db.ts';
import { resolveDestinationImage } from '../travelIntelligence.ts';
import {
  isValidCalendarDate,
  isValidCurrencyCode,
  isValidDateTimeInput,
  normalizeDateTimeInput,
} from '../../src/shared/finance.ts';
import {
  isLoopbackHostname,
  normalizeBaseOrigin,
  toAiStudioSharedOrigin,
  type InviteConfigResponse,
} from '../../src/shared/shareUrl.ts';
import type { MemberRole, TravelMode } from '../../src/shared/types.ts';
import {
  asyncHandler,
  broadcastTripsDirectory,
  broadcastTripUpdate,
  bumpTripVersion,
  generateJoinCode,
  getAuthenticatedActor,
  getLanOrigins,
  getRequestOrigin,
  hubSseClients,
  isAiStudioSharedLive,
  isServerlessRuntime,
  PORT,
  safeSseWrite,
  signMemberToken,
  sseClients,
  VALID_TRAVEL_MODES,
  validateContactFields,
} from '../lib/apiHelpers.ts';

export const tripsRouter = express.Router();

// Health check
tripsRouter.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', storage: getStorageMode() });
});

// Resolve external-device share origin (public HTTPS deployment, Vercel domain, live Shared URL, or LAN IP)
tripsRouter.get(
  '/api/invite-config',
  asyncHandler(async (req, res) => {
    const vercelHost =
      process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '';
    const vercelOrigin = vercelHost
      ? normalizeBaseOrigin(
          vercelHost.startsWith('http://') || vercelHost.startsWith('https://')
            ? vercelHost
            : `https://${vercelHost}`
        )
      : null;

    const envPublicOrigin = normalizeBaseOrigin(
      process.env.PUBLIC_URL || process.env.SHARED_APP_URL || ''
    );
    const envAppOrigin = normalizeBaseOrigin(process.env.APP_URL || '') || vercelOrigin;
    const requestOrigin = getRequestOrigin(req);
    let effectivePort = PORT;
    if (requestOrigin) {
      try {
        const parsedReq = new URL(requestOrigin);
        if (parsedReq.port) {
          effectivePort = Number(parsedReq.port) || PORT;
        }
      } catch {
        effectivePort = PORT;
      }
    }
    const lanOrigins = getLanOrigins(effectivePort);

    const reqHost = requestOrigin ? new URL(requestOrigin).hostname : '';
    const appHost = envAppOrigin ? new URL(envAppOrigin).hostname : '';
    const pubHost = envPublicOrigin ? new URL(envPublicOrigin).hostname : '';

    const sharedAppOrigin =
      (requestOrigin ? toAiStudioSharedOrigin(requestOrigin) : null) ||
      (envAppOrigin ? toAiStudioSharedOrigin(envAppOrigin) : null);

    let mode: InviteConfigResponse['mode'] = 'local';
    let isPubliclyAccessible = false;
    let recommendedOrigin = '';

    if (envPublicOrigin && !isLoopbackHostname(pubHost) && !pubHost.startsWith('ais-dev-')) {
      mode = 'public';
      isPubliclyAccessible = true;
      recommendedOrigin = envPublicOrigin;
    } else if (requestOrigin && !isLoopbackHostname(reqHost) && !reqHost.startsWith('ais-dev-')) {
      mode = reqHost.startsWith('ais-pre-') ? 'aistudio-shared' : 'public';
      isPubliclyAccessible = true;
      recommendedOrigin = requestOrigin;
    } else if (envAppOrigin && !isLoopbackHostname(appHost) && !appHost.startsWith('ais-dev-')) {
      mode = appHost.startsWith('ais-pre-') ? 'aistudio-shared' : 'public';
      isPubliclyAccessible = true;
      recommendedOrigin = envAppOrigin;
    } else if (sharedAppOrigin) {
      const live = await isAiStudioSharedLive(sharedAppOrigin);
      if (live) {
        mode = 'aistudio-shared';
        isPubliclyAccessible = true;
        recommendedOrigin = sharedAppOrigin;
      } else {
        mode = 'preview-unpublished';
        isPubliclyAccessible = false;
        recommendedOrigin = '';
      }
    } else if (lanOrigins.length > 0) {
      mode = 'lan';
      isPubliclyAccessible = false;
      recommendedOrigin = lanOrigins[0];
    } else {
      const isLocal = isLoopbackHostname(reqHost || appHost || 'localhost');
      mode = isLocal ? 'local' : 'public';
      isPubliclyAccessible = !isLocal && Boolean(requestOrigin || envAppOrigin);
      recommendedOrigin = isLocal ? '' : requestOrigin || envAppOrigin || '';
    }

    const payload: InviteConfigResponse = {
      mode,
      isPubliclyAccessible,
      recommendedOrigin,
      sharedAppOrigin,
      lanOrigins,
      requestOrigin,
    };
    res.json(payload);
  })
);

// Resolve & cache destination-specific photograph (Wikivoyage / Wikipedia / Commons + safe fallback)
tripsRouter.get(
  '/api/destination-image',
  asyncHandler(async (req, res) => {
    const destination = String(req.query?.destination || '').trim().slice(0, 120);
    if (!destination) {
      res.status(400).json({ error: 'Destination query parameter is required.' });
      return;
    }
    try {
      const info = await resolveDestinationImage(destination);
      res.json(info);
    } catch {
      res.json({
        destination,
        imageUrl: '',
        altText: `${destination} travel destination`,
        source: 'fallback',
      });
    }
  })
);

// List all trips
tripsRouter.get(
  '/api/trips',
  asyncHandler(async (_req, res) => {
    const summaries = await listTripSummaries();
    res.json({ trips: summaries });
  })
);

// SSE real-time stream for the Saved Trips directory
tripsRouter.get('/api/trips/stream', (req, res) => {
  if (isServerlessRuntime()) {
    res.status(204).end();
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  hubSseClients.add(res);
  safeSseWrite(
    hubSseClients,
    res,
    `retry: 2000\nevent: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`
  );

  const keepalive = setInterval(() => {
    safeSseWrite(hubSseClients, res, ': ping\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(keepalive);
    hubSseClients.delete(res);
  });
});

// Create a new trip
tripsRouter.post(
  '/api/trips',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const origin = String(body.origin || '').trim();
    const destination = String(body.destination || '').trim();
    const startDate = String(body.startDate || '').trim();
    const endDate = String(body.endDate || '').trim();
    const currency = String(body.currency || 'INR').trim().toUpperCase();
    const creatorName = String(body.creatorName || '').trim();
    const initialTravelMode = VALID_TRAVEL_MODES.has(body.initialTravelMode)
      ? (body.initialTravelMode as TravelMode)
      : 'train';

    const contactCheck = validateContactFields({
      email: body.creatorEmail,
      phone: body.creatorPhone,
      upiId: body.creatorUpiId,
      upiQr: body.creatorUpiQr,
      contactNote: body.creatorContactNote,
    });
    if (!contactCheck.ok) {
      res.status(400).json({ error: contactCheck.error });
      return;
    }

    if (!name || !origin || !destination || !startDate || !endDate || !creatorName) {
      res.status(400).json({ error: 'All trip fields and creator name are required.' });
      return;
    }
    if (!isValidCalendarDate(startDate) || !isValidCalendarDate(endDate)) {
      res.status(400).json({ error: 'Start and end dates must be real calendar dates in YYYY-MM-DD format.' });
      return;
    }
    if (!isValidCurrencyCode(currency)) {
      res.status(400).json({ error: 'Currency must be a valid 3-letter ISO currency code (e.g. INR, USD, EUR).' });
      return;
    }
    if (endDate < startDate) {
      res.status(400).json({ error: 'End date cannot be earlier than start date.' });
      return;
    }

    let joinCode = generateJoinCode(name);
    while (await getTripByIdOrCode(joinCode)) {
      joinCode = generateJoinCode(name);
    }

    const tripId = newId('trip');
    const adminId = newId('mem');
    const joinedAt = `${startDate}T08:00`;
    const { email, phone, upiId, upiQr, contactNote } = contactCheck.fields;

    await runInTransaction(async () => {
      await dbExecute(
        `INSERT INTO trips (id, join_code, name, origin, destination, start_date, end_date, currency, status, version, created_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, NULL)`,
        [tripId, joinCode, name, origin, destination, startDate, endDate, currency, new Date().toISOString()]
      );

      await dbExecute(
        `INSERT INTO members (id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note)
         VALUES (?, ?, ?, 'admin', 'active', ?, NULL, ?, ?, ?, ?, ?)`,
        [adminId, tripId, creatorName, joinedAt, email, phone, upiId, upiQr, contactNote]
      );

      await dbExecute(
        `INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
         VALUES (?, ?, 0, ?, 'origin', NULL, ?, 'Departure', '', ?)`,
        [newId('stp'), tripId, origin, `${startDate}T08:00`, initialTravelMode]
      );

      await dbExecute(
        `INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
         VALUES (?, ?, 1, ?, 'destination', ?, ?, 'Arrival', '', NULL)`,
        [newId('stp'), tripId, destination, `${endDate}T12:00`, `${endDate}T18:00`]
      );

      await logAudit(tripId, creatorName, 'Trip created', `Created ${name} (${origin} to ${destination})`);
    });

    const data = await getFullTripData(tripId);
    const token = signMemberToken(tripId, adminId);
    if (process.env.TRIPSPLIT_NO_LISTEN !== '1' && !isServerlessRuntime()) {
      void resolveDestinationImage(destination).catch(() => undefined);
    }
    await broadcastTripsDirectory();
    res.status(201).json({ data, memberId: adminId, token });
  })
);

// Lightweight version check for real-time fallback polling
tripsRouter.get(
  '/api/trips/:idOrCode/version',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }
    res.json({ version: trip.version });
  })
);

// Get full trip data by id or joinCode
tripsRouter.get(
  '/api/trips/:idOrCode',
  asyncHandler(async (req, res) => {
    const data = await getFullTripData(req.params.idOrCode);
    if (!data) {
      const storage = getStorageMode();
      res.status(404).json({
        error:
          storage === 'sqlite-ephemeral'
            ? 'Trip not found on this serverless instance. Connect a PostgreSQL DATABASE_URL in Vercel Storage so created trips persist across shared invite links.'
            : 'Trip not found. Check the join code and try again.',
      });
      return;
    }
    res.json({ data });
  })
);

// SSE real-time stream for a trip
tripsRouter.get(
  '/api/trips/:idOrCode/stream',
  asyncHandler(async (req, res) => {
    if (isServerlessRuntime()) {
      res.status(204).end();
      return;
    }

    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    if (!sseClients.has(trip.id)) {
      sseClients.set(trip.id, new Set());
    }
    const set = sseClients.get(trip.id)!;
    set.add(res);

    safeSseWrite(
      set,
      res,
      `retry: 2000\nevent: connected\ndata: ${JSON.stringify({ tripId: trip.id, version: trip.version })}\n\n`
    );

    const keepalive = setInterval(() => {
      safeSseWrite(set, res, ': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepalive);
      set.delete(res);
    });
  })
);

// Obtain a signed session token for a member (for demo switching or active session)
tripsRouter.post(
  '/api/trips/:idOrCode/session',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }
    const memberId = String(req.body?.memberId || '').trim();
    const member = await dbQueryOne<{ id: string; name: string; role: MemberRole }>(
      `SELECT id, name, role FROM members WHERE id = ? AND trip_id = ?`,
      [memberId, trip.id]
    );

    if (!member) {
      res.status(404).json({ error: 'Member not found in this trip.' });
      return;
    }

    const token = signMemberToken(trip.id, member.id);
    res.json({ memberId: member.id, token });
  })
);

// Join an existing trip (records join date/time)
tripsRouter.post(
  '/api/trips/:idOrCode/join',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'No trip matches that join code.' });
      return;
    }

    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Please enter your name to join the trip.' });
      return;
    }

    const rawEmail = String(req.body?.email || '').trim().slice(0, 120);

    const existingByName = await dbQueryOne<{
      id: string;
      name: string;
      role: MemberRole;
      status: string;
      joined_at: string;
    }>(
      `SELECT id, name, role, status, joined_at FROM members WHERE trip_id = ? AND LOWER(name) = LOWER(?)`,
      [trip.id, name]
    );

    if (existingByName) {
      res.status(409).json({
        duplicate: true,
        existingMember: {
          id: existingByName.id,
          name: existingByName.name,
          role: existingByName.role,
          status: existingByName.status,
        },
        error: `A traveler named "${existingByName.name}" is already registered in this trip. Continue as ${existingByName.name} or use a distinct name.`,
      });
      return;
    }

    if (rawEmail) {
      const existingByEmail = await dbQueryOne<{
        id: string;
        name: string;
        role: MemberRole;
        status: string;
      }>(
        `SELECT id, name, role, status FROM members WHERE trip_id = ? AND email != '' AND LOWER(email) = LOWER(?)`,
        [trip.id, rawEmail]
      );
      if (existingByEmail) {
        res.status(409).json({
          duplicate: true,
          existingMember: {
            id: existingByEmail.id,
            name: existingByEmail.name,
            role: existingByEmail.role,
            status: existingByEmail.status,
          },
          error: `That email is already registered under "${existingByEmail.name}". Continue as ${existingByEmail.name} instead of creating a duplicate.`,
        });
        return;
      }
    }

    if (trip.status === 'closed') {
      res.status(400).json({ error: 'This trip is closed and no longer accepting new members.' });
      return;
    }

    const joinedAtRaw = String(req.body?.joinedAt || '').trim();
    const nowLocal = new Date().toISOString().slice(0, 16);
    if (joinedAtRaw && !isValidDateTimeInput(joinedAtRaw)) {
      res.status(400).json({ error: 'Invalid join date/time. Enter a real calendar date and 24-hour time.' });
      return;
    }
    const joinedAt = joinedAtRaw
      ? normalizeDateTimeInput(joinedAtRaw, '09:00') || nowLocal
      : nowLocal;

    const contactCheck = validateContactFields({
      email: rawEmail,
      phone: req.body?.phone,
      upiId: req.body?.upiId,
      upiQr: req.body?.upiQr,
      contactNote: req.body?.contactNote,
    });
    if (!contactCheck.ok) {
      res.status(400).json({ error: contactCheck.error });
      return;
    }

    const memberId = newId('mem');
    const { email, phone, upiId, upiQr, contactNote } = contactCheck.fields;

    await runInTransaction(async () => {
      await dbExecute(
        `INSERT INTO members (id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note)
         VALUES (?, ?, ?, 'member', 'active', ?, NULL, ?, ?, ?, ?, ?)`,
        [memberId, trip.id, name, joinedAt, email, phone, upiId, upiQr, contactNote]
      );
      await bumpTripVersion(trip.id);
      await logAudit(trip.id, name, 'Member joined', `${name} joined on ${joinedAt.replace('T', ' ')}`);
    });

    const data = await getFullTripData(trip.id);
    const token = signMemberToken(trip.id, memberId);
    await broadcastTripUpdate(trip.id, 'member_joined', name);
    res.status(201).json({ data, memberId, token, reconnected: false });
  })
);

// Admin: Close or reopen trip, or update trip settings
tripsRouter.patch(
  '/api/trips/:idOrCode',
  asyncHandler(async (req, res) => {
    const trip = await getTripByIdOrCode(req.params.idOrCode);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found.' });
      return;
    }

    const actor = await getAuthenticatedActor(req, trip.id);
    if (!actor || actor.role !== 'admin') {
      res.status(403).json({ error: 'Only a Trip Admin can modify trip settings or close the trip.' });
      return;
    }

    if (typeof req.body?.expectedVersion === 'number' && req.body.expectedVersion !== trip.version) {
      res.status(409).json({
        error: 'Trip was updated by another member. Synced latest state.',
        data: await getFullTripData(trip.id),
      });
      return;
    }

    const nextStatus = req.body?.status as 'active' | 'closed' | undefined;
    const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : trip.name;
    const nextCurrency = req.body?.currency ? String(req.body.currency).trim().toUpperCase() : trip.currency;
    const nextStart = req.body?.startDate ? String(req.body.startDate).trim() : trip.startDate;
    const nextEnd = req.body?.endDate ? String(req.body.endDate).trim() : trip.endDate;

    if (nextStatus && nextStatus !== 'active' && nextStatus !== 'closed') {
      res.status(400).json({ error: 'Trip status must be active or closed.' });
      return;
    }
    if (!nextName) {
      res.status(400).json({ error: 'Trip name cannot be empty.' });
      return;
    }
    if (!isValidCurrencyCode(nextCurrency)) {
      res.status(400).json({ error: 'Currency must be a valid 3-letter ISO currency code.' });
      return;
    }
    if (!isValidCalendarDate(nextStart) || !isValidCalendarDate(nextEnd)) {
      res.status(400).json({ error: 'Start and end dates must be real calendar dates in YYYY-MM-DD format.' });
      return;
    }
    if (nextEnd < nextStart) {
      res.status(400).json({ error: 'End date cannot be earlier than start date.' });
      return;
    }

    await runInTransaction(async () => {
      const status = nextStatus || trip.status;
      const closedAt =
        status === 'closed'
          ? trip.closedAt || new Date().toISOString()
          : null;

      await dbExecute(
        `UPDATE trips SET name = ?, currency = ?, start_date = ?, end_date = ?, status = ?, closed_at = ?, version = version + 1 WHERE id = ?`,
        [nextName, nextCurrency, nextStart, nextEnd, status, closedAt, trip.id]
      );

      const action =
        nextStatus && nextStatus !== trip.status
          ? status === 'closed'
            ? 'Trip closed'
            : 'Trip reopened'
          : 'Trip updated';
      await logAudit(trip.id, actor.name, action, `${nextName} (${status})`);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'trip_updated', actor.name);
    res.json({ data });
  })
);

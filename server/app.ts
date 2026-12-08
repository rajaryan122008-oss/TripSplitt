import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import os from 'node:os';
import {
  generateStopGuide,
  GuideGenerationError,
  resolveDestinationImage,
} from './travelIntelligence.ts';
import {
  dbExecute,
  dbQueryAll,
  dbQueryOne,
  ensureDbReady,
  getFullTripData,
  getNotificationsForMember,
  getStorageMode,
  getTripByIdOrCode,
  listTripSummaries,
  logAudit,
  newId,
  normalizeStopPositions,
  runInTransaction,
} from './db.ts';
import {
  computeEqualSplits,
  computeTripAnalytics,
  formatMinorAsDecimalString,
  formatMoney,
  getMaxAmountMinor,
  getMemberWindowStatus,
  isValidCalendarDate,
  isValidCurrencyCode,
  isValidDateTimeInput,
  normalizeDateTimeInput,
  parseDateToMs,
} from '../src/shared/finance.ts';
import type {
  ExpenseCategory,
  MemberRole,
  SplitType,
  TravelMode,
  TripNotification,
} from '../src/shared/types.ts';
import {
  isLoopbackHostname,
  normalizeBaseOrigin,
  toAiStudioSharedOrigin,
  type InviteConfigResponse,
} from '../src/shared/shareUrl.ts';

export const app = express();
app.use(express.json({ limit: '1mb' }));

// Ensure dynamic API responses are never cached by CDN/proxies and DB is initialized
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.path === '/health') {
    ensureDbReady()
      .then(() => next())
      .catch(next);
    return;
  }
  ensureDbReady()
    .then(() => next())
    .catch(next);
});

const PORT = Number(process.env.PORT) || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

function isServerlessRuntime(): boolean {
  return process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function parseSafePositiveMinor(raw: unknown, currency = 'INR'): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  const maxMinor = getMaxAmountMinor(currency);
  if (!Number.isFinite(num) || !Number.isSafeInteger(num) || num <= 0 || num > maxMinor) {
    return null;
  }
  return num;
}

interface SessionPayload {
  tripId: string;
  memberId: string;
  exp: number;
}

function signMemberToken(tripId: string, memberId: string): string {
  const payload: SessionPayload = {
    tripId,
    memberId,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyMemberToken(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (decoded.exp < Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

async function getAuthenticatedActor(
  req: Request,
  tripId: string
): Promise<{
  id: string;
  name: string;
  role: MemberRole;
} | null> {
  const authHeader = req.headers.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const verified = verifyMemberToken(bearer);
  if (!verified || verified.tripId !== tripId) {
    return null;
  }
  const row = await dbQueryOne<{ id: string; name: string; role: MemberRole }>(
    `SELECT id, name, role FROM members WHERE id = ? AND trip_id = ?`,
    [verified.memberId, tripId]
  );
  return row || null;
}

// Server-Sent Events hubs for real-time multi-user collaboration (long-lived Node servers)
const sseClients = new Map<string, Set<Response>>();
const hubSseClients = new Set<Response>();

function safeSseWrite(clients: Set<Response>, res: Response, chunk: string): void {
  try {
    res.write(chunk);
  } catch {
    clients.delete(res);
  }
}

async function broadcastTripsDirectory(): Promise<void> {
  if (hubSseClients.size === 0) return;
  const summaries = await listTripSummaries();
  const payload = JSON.stringify({ trips: summaries });
  for (const res of Array.from(hubSseClients)) {
    safeSseWrite(hubSseClients, res, `event: trips_update\ndata: ${payload}\n\n`);
  }
}

async function broadcastTripUpdate(
  tripId: string,
  eventType: string,
  actorName: string
): Promise<void> {
  await broadcastTripsDirectory();
  const clients = sseClients.get(tripId);
  if (!clients || clients.size === 0) return;
  const fullData = await getFullTripData(tripId);
  if (!fullData) return;
  const payload = JSON.stringify({
    type: eventType,
    actorName,
    version: fullData.trip.version,
    data: fullData,
  });
  for (const res of Array.from(clients)) {
    safeSseWrite(clients, res, `event: trip_update\ndata: ${payload}\n\n`);
  }
}

function broadcastNotificationPing(tripId: string, recipientMemberId: string): void {
  const payload = JSON.stringify({ tripId, recipientMemberId });
  const tripClients = sseClients.get(tripId);
  if (tripClients) {
    for (const res of Array.from(tripClients)) {
      safeSseWrite(tripClients, res, `event: notification_ping\ndata: ${payload}\n\n`);
    }
  }
  for (const res of Array.from(hubSseClients)) {
    safeSseWrite(hubSseClients, res, `event: notification_ping\ndata: ${payload}\n\n`);
  }
}

const VALID_TRAVEL_MODES = new Set<TravelMode>([
  'car_cab',
  'bus',
  'train',
  'flight',
  'bike',
  'walking',
]);

const VALID_CATEGORIES = new Set<ExpenseCategory>([
  'stay',
  'food',
  'transport',
  'activities',
  'shopping',
  'other',
]);

function generateJoinCode(name: string): string {
  const prefix = name
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase()
    .slice(0, 3)
    .padEnd(3, 'X');
  const suffix = crypto.randomInt(1000, 9999);
  return `${prefix}-${suffix}`;
}

async function bumpTripVersion(tripId: string): Promise<void> {
  await dbExecute(`UPDATE trips SET version = version + 1 WHERE id = ?`, [tripId]);
}

function getLanOrigins(port: number): string[] {
  // Container IPs in Cloud Run / AI Studio / Vercel are internal and unreachable from phones
  if (process.env.K_SERVICE || isServerlessRuntime()) {
    return [];
  }
  const interfaces = os.networkInterfaces();
  const privateLan: string[] = [];
  const otherLan: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal || !info.address) continue;
      if (info.address.startsWith('169.254.')) continue;
      const candidate = `http://${info.address}:${port}`;
      if (
        info.address.startsWith('192.168.') ||
        info.address.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(info.address)
      ) {
        privateLan.push(candidate);
      } else {
        otherLan.push(candidate);
      }
    }
  }
  return Array.from(new Set([...privateLan, ...otherLan]));
}

function getRequestOrigin(req: Request): string | null {
  const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = rawProto === 'https' || rawProto === 'http' ? rawProto : 'http';
  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '')
    .split(',')[0]
    .trim();
  if (!rawHost || !/^[a-zA-Z0-9.\-:[\]]+$/.test(rawHost)) {
    return null;
  }
  return normalizeBaseOrigin(`${proto}://${rawHost}`);
}

const sharedHealthCache = new Map<string, { live: boolean; checkedAt: number }>();

async function isAiStudioSharedLive(sharedOrigin: string): Promise<boolean> {
  if (process.env.TRIPSPLIT_NO_LISTEN === '1') {
    return false;
  }
  try {
    const parsed = new URL(sharedOrigin);
    if (
      parsed.protocol !== 'https:' ||
      !parsed.hostname.startsWith('ais-pre-') ||
      !parsed.hostname.endsWith('.run.app')
    ) {
      return false;
    }
  } catch {
    return false;
  }
  const now = Date.now();
  const cached = sharedHealthCache.get(sharedOrigin);
  if (cached && now - cached.checkedAt < 25000) {
    return cached.live;
  }
  try {
    const res = await fetch(`${sharedOrigin}/api/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(1200),
    });
    const json = res.ok ? ((await res.json().catch(() => null)) as { status?: string } | null) : null;
    const live = Boolean(res.ok && json?.status === 'ok');
    sharedHealthCache.set(sharedOrigin, { live, checkedAt: now });
    return live;
  } catch {
    sharedHealthCache.set(sharedOrigin, { live: false, checkedAt: now });
    return false;
  }
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', storage: getStorageMode() });
});

// Resolve external-device share origin (public HTTPS deployment, Vercel domain, live Shared URL, or LAN IP)
app.get(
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

// List all trips
app.get(
  '/api/trips',
  asyncHandler(async (_req, res) => {
    const summaries = await listTripSummaries();
    res.json({ trips: summaries });
  })
);

// SSE real-time stream for the Saved Trips directory
app.get('/api/trips/stream', (req, res) => {
  if (isServerlessRuntime()) {
    // Cleanly stop browser EventSource retries on serverless platforms; client polling handles sync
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

function sanitizeUpiId(raw: unknown): string | null {
  const cleaned = String(raw ?? '').trim().slice(0, 100);
  if (!cleaned) return '';
  if (!/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function sanitizeUpiQr(raw: unknown): string | null {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return '';
  if (
    cleaned.length > 450000 ||
    !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

// Create a new trip
app.post(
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
    const creatorEmail = String(body.creatorEmail || '').trim().slice(0, 120);
    const creatorPhone = String(body.creatorPhone || '').trim().slice(0, 40);
    const creatorUpiId = sanitizeUpiId(body.creatorUpiId);
    const creatorUpiQr = sanitizeUpiQr(body.creatorUpiQr);
    const creatorContactNote = String(body.creatorContactNote || '').trim().slice(0, 140);
    const initialTravelMode = VALID_TRAVEL_MODES.has(body.initialTravelMode)
      ? (body.initialTravelMode as TravelMode)
      : 'train';

    if (creatorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(creatorEmail)) {
      res.status(400).json({ error: 'Enter a valid email address or leave email blank.' });
      return;
    }
    if (creatorPhone && !/^[0-9+\-().\s]{6,30}$/.test(creatorPhone)) {
      res.status(400).json({ error: 'Enter a valid phone number or leave phone blank.' });
      return;
    }
    if (creatorUpiId === null) {
      res.status(400).json({ error: 'Enter a valid UPI ID (e.g. name@bank) or leave it blank.' });
      return;
    }
    if (creatorUpiQr === null) {
      res.status(400).json({ error: 'UPI QR must be a valid PNG, JPEG, or WebP image under 300 KB.' });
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

    await runInTransaction(async () => {
      await dbExecute(
        `INSERT INTO trips (id, join_code, name, origin, destination, start_date, end_date, currency, status, version, created_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, NULL)`,
        [
          tripId,
          joinCode,
          name,
          origin,
          destination,
          startDate,
          endDate,
          currency,
          new Date().toISOString(),
        ]
      );

      await dbExecute(
        `INSERT INTO members (id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note)
         VALUES (?, ?, ?, 'admin', 'active', ?, NULL, ?, ?, ?, ?, ?)`,
        [
          adminId,
          tripId,
          creatorName,
          joinedAt,
          creatorEmail,
          creatorPhone,
          creatorUpiId,
          creatorUpiQr,
          creatorContactNote,
        ]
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
app.get(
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
app.get(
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
app.get(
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
app.post(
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
app.post(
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

    const email = String(req.body?.email || '').trim().slice(0, 120);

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

    if (email) {
      const existingByEmail = await dbQueryOne<{
        id: string;
        name: string;
        role: MemberRole;
        status: string;
      }>(
        `SELECT id, name, role, status FROM members WHERE trip_id = ? AND email != '' AND LOWER(email) = LOWER(?)`,
        [trip.id, email]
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

    const phone = String(req.body?.phone || '').trim().slice(0, 40);
    const upiId = sanitizeUpiId(req.body?.upiId);
    const upiQr = sanitizeUpiQr(req.body?.upiQr);
    const contactNote = String(req.body?.contactNote || '').trim().slice(0, 140);

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Enter a valid email address or leave email blank.' });
      return;
    }
    if (phone && !/^[0-9+\-().\s]{6,30}$/.test(phone)) {
      res.status(400).json({ error: 'Enter a valid phone number or leave phone blank.' });
      return;
    }
    if (upiId === null) {
      res.status(400).json({ error: 'Enter a valid UPI ID (e.g. name@bank) or leave it blank.' });
      return;
    }
    if (upiQr === null) {
      res.status(400).json({ error: 'UPI QR must be a valid PNG, JPEG, or WebP image under 300 KB.' });
      return;
    }

    const memberId = newId('mem');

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

// Admin (or Self for marking Left/Active): Update member status (active/left) or role (admin/member)
app.patch(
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

      // Recalculate existing later non-fixed equal-split expenses so the departed member is not charged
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
app.patch(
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

    const email = String(req.body?.email ?? '').trim().slice(0, 120);
    const phone = String(req.body?.phone ?? '').trim().slice(0, 40);
    const upiId = sanitizeUpiId(req.body?.upiId);
    const upiQr = sanitizeUpiQr(req.body?.upiQr);
    const contactNote = String(req.body?.contactNote ?? '').trim().slice(0, 140);

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Enter a valid email address or leave it blank.' });
      return;
    }
    if (phone && !/^[0-9+\-().\s]{6,30}$/.test(phone)) {
      res.status(400).json({ error: 'Enter a valid phone number (6 to 30 digits/symbols) or leave blank.' });
      return;
    }
    if (upiId === null) {
      res.status(400).json({ error: 'Enter a valid UPI ID (e.g. name@bank) or leave it blank.' });
      return;
    }
    if (upiQr === null) {
      res.status(400).json({ error: 'UPI QR must be a valid PNG, JPEG, or WebP image under 300 KB.' });
      return;
    }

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
app.post(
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
app.post(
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
app.post(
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
app.patch(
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
app.delete(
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

// Admin: Close or reopen trip, or update trip settings
app.patch(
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

// Add a stop (supports inserting at any index, e.g. between two existing stops)
app.post(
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

      const ordered = await dbQueryAll<{ name: string }>(
        `SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`,
        [trip.id]
      );
      if (ordered.length >= 2) {
        await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
          ordered[0].name,
          ordered[ordered.length - 1].name,
          trip.id,
        ]);
      }

      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Stop added', `Added ${name} at position ${targetPos + 1}`);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'stop_added', actor.name);
    res.status(201).json({ data });
  })
);

// Edit a stop or its travel mode to the next stop
app.patch(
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

      const ordered = await dbQueryAll<{ name: string }>(
        `SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`,
        [trip.id]
      );
      if (ordered.length >= 2) {
        await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
          ordered[0].name,
          ordered[ordered.length - 1].name,
          trip.id,
        ]);
      }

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
app.post(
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

      const ordered = await dbQueryAll<{ name: string }>(
        `SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`,
        [trip.id]
      );
      if (ordered.length >= 2) {
        await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
          ordered[0].name,
          ordered[ordered.length - 1].name,
          trip.id,
        ]);
      }

      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Route reordered', ordered.map((s) => s.name).join(' -> '));
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'route_reordered', actor.name);
    res.json({ data });
  })
);

// Delete a stop (must leave at least 2 stops: origin + destination)
app.delete(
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

      const ordered = await dbQueryAll<{ name: string }>(
        `SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`,
        [trip.id]
      );
      if (ordered.length >= 2) {
        await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
          ordered[0].name,
          ordered[ordered.length - 1].name,
          trip.id,
        ]);
      }

      await bumpTripVersion(trip.id);
      await logAudit(trip.id, actor.name, 'Stop removed', `Removed ${target.name} from route`);
    });

    const data = await getFullTripData(trip.id);
    await broadcastTripUpdate(trip.id, 'stop_removed', actor.name);
    res.json({ data });
  })
);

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

  // Verify every participant belongs to trip & enforce late-joiner / early-leaver rule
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

app.post(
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

app.patch(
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

app.delete(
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

// Mark or unmark a settlement transfer as paid
app.post(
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
app.get(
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

app.post(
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

app.post(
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

app.patch(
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

app.patch(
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

// Resolve & cache destination-specific photograph (Wikivoyage / Wikipedia / Commons + safe fallback)
app.get(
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

// Grounded Gemini AI + Wikivoyage-backed Places & Food Tips for a stop/destination (never touches money/math)
app.post(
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

// Centralized JSON error handler for unexpected async errors
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('TripSplit API error:', err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'An internal server error occurred. Please try again.' });
});

export { ensureDbReady };

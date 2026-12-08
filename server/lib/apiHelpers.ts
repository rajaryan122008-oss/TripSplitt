import crypto from 'node:crypto';
import os from 'node:os';
import type { NextFunction, Request, Response } from 'express';
import {
  dbExecute,
  dbQueryAll,
  dbQueryOne,
  getFullTripData,
  listTripSummaries,
} from '../db.ts';
import { getMaxAmountMinor } from '../../src/shared/finance.ts';
import { normalizeBaseOrigin } from '../../src/shared/shareUrl.ts';
import type { ExpenseCategory, MemberRole, TravelMode } from '../../src/shared/types.ts';

export const PORT = Number(process.env.PORT) || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

export function isServerlessRuntime(): boolean {
  return process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function parseSafePositiveMinor(raw: unknown, currency = 'INR'): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  const maxMinor = getMaxAmountMinor(currency);
  if (!Number.isFinite(num) || !Number.isSafeInteger(num) || num <= 0 || num > maxMinor) {
    return null;
  }
  return num;
}

export interface SessionPayload {
  tripId: string;
  memberId: string;
  exp: number;
}

export function signMemberToken(tripId: string, memberId: string): string {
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

export function verifyMemberToken(token: string | undefined): SessionPayload | null {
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

export interface AuthenticatedActor {
  id: string;
  name: string;
  role: MemberRole;
}

export async function getAuthenticatedActor(
  req: Request,
  tripId: string
): Promise<AuthenticatedActor | null> {
  const authHeader = req.headers.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const verified = verifyMemberToken(bearer);
  if (!verified || verified.tripId !== tripId) {
    return null;
  }
  const row = await dbQueryOne<AuthenticatedActor>(
    `SELECT id, name, role FROM members WHERE id = ? AND trip_id = ?`,
    [verified.memberId, tripId]
  );
  return row || null;
}

// Server-Sent Events hubs for real-time multi-user collaboration (long-lived Node servers)
export const sseClients = new Map<string, Set<Response>>();
export const hubSseClients = new Set<Response>();

export function safeSseWrite(clients: Set<Response>, res: Response, chunk: string): void {
  try {
    res.write(chunk);
  } catch {
    clients.delete(res);
  }
}

export async function broadcastTripsDirectory(): Promise<void> {
  if (hubSseClients.size === 0) return;
  const summaries = await listTripSummaries();
  const payload = JSON.stringify({ trips: summaries });
  for (const res of Array.from(hubSseClients)) {
    safeSseWrite(hubSseClients, res, `event: trips_update\ndata: ${payload}\n\n`);
  }
}

export async function broadcastTripUpdate(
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

export function broadcastNotificationPing(tripId: string, recipientMemberId: string): void {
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

export const VALID_TRAVEL_MODES = new Set<TravelMode>([
  'car_cab',
  'bus',
  'train',
  'flight',
  'bike',
  'walking',
]);

export const VALID_CATEGORIES = new Set<ExpenseCategory>([
  'stay',
  'food',
  'transport',
  'activities',
  'shopping',
  'other',
]);

export function generateJoinCode(name: string): string {
  const prefix = name
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase()
    .slice(0, 3)
    .padEnd(3, 'X');
  const suffix = crypto.randomInt(1000, 9999);
  return `${prefix}-${suffix}`;
}

export async function bumpTripVersion(tripId: string): Promise<void> {
  await dbExecute(`UPDATE trips SET version = version + 1 WHERE id = ?`, [tripId]);
}

export async function syncTripEndpointsFromStops(tripId: string): Promise<Array<{ name: string }>> {
  const ordered = await dbQueryAll<{ name: string }>(
    `SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`,
    [tripId]
  );
  if (ordered.length >= 2) {
    await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
      ordered[0].name,
      ordered[ordered.length - 1].name,
      tripId,
    ]);
  }
  return ordered;
}

export function sanitizeUpiId(raw: unknown): string | null {
  const cleaned = String(raw ?? '').trim().slice(0, 100);
  if (!cleaned) return '';
  if (!/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function sanitizeUpiQr(raw: unknown): string | null {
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

export interface ValidatedContactFields {
  email: string;
  phone: string;
  upiId: string;
  upiQr: string;
  contactNote: string;
}

export function validateContactFields(raw: {
  email?: unknown;
  phone?: unknown;
  upiId?: unknown;
  upiQr?: unknown;
  contactNote?: unknown;
}): { ok: true; fields: ValidatedContactFields } | { ok: false; error: string } {
  const email = String(raw.email ?? '').trim().slice(0, 120);
  const phone = String(raw.phone ?? '').trim().slice(0, 40);
  const upiId = sanitizeUpiId(raw.upiId);
  const upiQr = sanitizeUpiQr(raw.upiQr);
  const contactNote = String(raw.contactNote ?? '').trim().slice(0, 140);

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Enter a valid email address or leave email blank.' };
  }
  if (phone && !/^[0-9+\-().\s]{6,30}$/.test(phone)) {
    return { ok: false, error: 'Enter a valid phone number or leave phone blank.' };
  }
  if (upiId === null) {
    return { ok: false, error: 'Enter a valid UPI ID (e.g. name@bank) or leave it blank.' };
  }
  if (upiQr === null) {
    return { ok: false, error: 'UPI QR must be a valid PNG, JPEG, or WebP image under 300 KB.' };
  }

  return { ok: true, fields: { email, phone, upiId, upiQr, contactNote } };
}

export function getLanOrigins(port: number): string[] {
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

export function getRequestOrigin(req: Request): string | null {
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

export async function isAiStudioSharedLive(sharedOrigin: string): Promise<boolean> {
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

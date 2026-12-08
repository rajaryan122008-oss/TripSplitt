import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { computeEqualSplits, computeTripAnalytics } from '../src/shared/finance.ts';
import type {
  AuditEntry,
  ExpenseCategory,
  FullTripData,
  MemberRole,
  PollOption,
  SettlementPaymentRecord,
  SplitType,
  TravelMode,
  Trip,
  TripExpense,
  TripMember,
  TripMessage,
  TripNotification,
  TripPoll,
  TripStop,
  TripSummary,
} from '../src/shared/types.ts';

type SqliteDatabaseSync = import('node:sqlite').DatabaseSync;
type SqliteInputValue = string | number | bigint | Uint8Array | null;

export type StorageMode = 'postgres' | 'sqlite-disk' | 'sqlite-ephemeral';

function resolvePostgresConnectionString(): string {
  const directCandidates = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.DATABASE_URL_UNPOOLED,
    process.env.POSTGRES_URL_NON_POOLING,
    process.env.NEON_DATABASE_URL,
  ];
  for (const val of directCandidates) {
    const trimmed = String(val || '').trim();
    if (/^postgres(ql)?:\/\//i.test(trimmed)) return trimmed;
  }
  for (const [key, val] of Object.entries(process.env)) {
    if (/(^|_)(DATABASE_URL|POSTGRES_URL|POSTGRES_PRISMA_URL)$/i.test(key)) {
      const trimmed = String(val || '').trim();
      if (/^postgres(ql)?:\/\//i.test(trimmed)) return trimmed;
    }
  }
  return '';
}

const POSTGRES_CONNECTION_STRING = resolvePostgresConnectionString();

const IS_POSTGRES = /^postgres(ql)?:\/\//i.test(POSTGRES_CONNECTION_STRING);
const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);

let sqliteDb: SqliteDatabaseSync | null = null;
let pgPool: Pool | null = null;
let storageMode: StorageMode = IS_POSTGRES
  ? 'postgres'
  : IS_VERCEL && !process.env.TRIPSPLIT_DB_PATH
    ? 'sqlite-ephemeral'
    : 'sqlite-disk';

const pgTxStorage = new AsyncLocalStorage<PoolClient>();
const sqliteTxStorage = new AsyncLocalStorage<boolean>();
let sqliteTxChain: Promise<void> = Promise.resolve();
let initPromise: Promise<void> | null = null;

export function getStorageMode(): StorageMode {
  return storageMode;
}

/**
 * Converts SQLite-style `?` positional parameters to PostgreSQL `$1, $2, ...`
 * while ignoring `?` characters inside single-quoted string literals.
 */
export function convertSqlitePlaceholdersToPg(sql: string): string {
  let out = '';
  let paramIndex = 0;
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (!inSingleQuote && ch === '?') {
      paramIndex += 1;
      out += `$${paramIndex}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function normalizeSqlParams(params: unknown[]): SqliteInputValue[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (typeof p === 'string' || typeof p === 'number' || typeof p === 'bigint' || p instanceof Uint8Array) {
      return p;
    }
    return String(p);
  });
}

function shouldUsePgSsl(connectionString: string): boolean | { rejectUnauthorized: false } {
  try {
    const parsed = new URL(connectionString);
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (sslMode === 'disable') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return sslMode === 'require' || sslMode === 'verify-full' ? { rejectUnauthorized: false } : false;
    }
    return { rejectUnauthorized: false };
  } catch {
    return { rejectUnauthorized: false };
  }
}

async function initBackend(): Promise<void> {
  if (IS_POSTGRES) {
    const pgMod = await import('pg');
    const pgTypes = pgMod.types || pgMod.default?.types;
    if (pgTypes && typeof pgTypes.setTypeParser === 'function') {
      pgTypes.setTypeParser(20, (val: string) => Number(val));
    }
    const PoolCtor = pgMod.Pool || pgMod.default?.Pool;
    pgPool = new PoolCtor({
      connectionString: POSTGRES_CONNECTION_STRING,
      ssl: shouldUsePgSsl(POSTGRES_CONNECTION_STRING),
      max: IS_VERCEL ? 5 : 10,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 8_000,
    });
    storageMode = 'postgres';
    await createPostgresSchema(pgPool);
  } else {
    const { DatabaseSync } = await import('node:sqlite');
    const defaultDir = IS_VERCEL ? '/tmp' : path.resolve(process.cwd(), 'data');
    const dbPath = process.env.TRIPSPLIT_DB_PATH
      ? path.resolve(process.env.TRIPSPLIT_DB_PATH)
      : path.join(defaultDir, 'tripsplit.db');

    const dbDir = path.dirname(dbPath);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }

    sqliteDb = new DatabaseSync(dbPath);
    storageMode = IS_VERCEL && !process.env.TRIPSPLIT_DB_PATH ? 'sqlite-ephemeral' : 'sqlite-disk';
    createSqliteSchema(sqliteDb);
  }

  await seedDemoTripIfEmpty();
  await ensureDemoContactsBackfilled();
}

export function ensureDbReady(): Promise<void> {
  if (!initPromise) {
    initPromise = initBackend().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function closeDb(): Promise<void> {
  if (sqliteDb) {
    sqliteDb.close();
    sqliteDb = null;
  }
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
  initPromise = null;
}

function createSqliteSchema(db: SqliteDatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS trips (
      id TEXT PRIMARY KEY,
      join_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      origin TEXT NOT NULL,
      destination TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS members (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      joined_at TEXT NOT NULL,
      left_at TEXT
    );

    CREATE TABLE IF NOT EXISTS stops (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      stop_type TEXT NOT NULL,
      arrival_at TEXT,
      departure_at TEXT,
      duration_label TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      travel_mode_to_next TEXT
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      category TEXT NOT NULL,
      expense_date TEXT NOT NULL,
      is_fixed_advance INTEGER NOT NULL DEFAULT 0,
      paid_by_member_id TEXT NOT NULL REFERENCES members(id),
      split_type TEXT NOT NULL,
      included_override_ids TEXT NOT NULL DEFAULT '[]',
      created_by_member_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expense_splits (
      id TEXT PRIMARY KEY,
      expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES members(id),
      amount_minor INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settlement_records (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      from_member_id TEXT NOT NULL,
      to_member_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      marked_paid_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trip_messages (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      sender_member_id TEXT NOT NULL,
      recipient_member_id TEXT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trip_polls (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      stop_name TEXT NOT NULL DEFAULT '',
      allow_multiple INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      created_by_member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trip_poll_options (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES trip_polls(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS trip_poll_votes (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES trip_polls(id) ON DELETE CASCADE,
      option_id TEXT NOT NULL REFERENCES trip_poll_options(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE(option_id, member_id)
    );

    CREATE TABLE IF NOT EXISTS trip_notifications (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      recipient_member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      sender_name TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS destination_image_cache (
      destination_key TEXT PRIMARY KEY,
      destination_label TEXT NOT NULL,
      image_url TEXT NOT NULL,
      alt_text TEXT NOT NULL,
      source TEXT NOT NULL,
      attribution TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stop_guide_cache (
      cache_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );
  `);

  const memberCols = db.prepare(`PRAGMA table_info(members)`).all() as Array<{ name: string }>;
  const memberColNames = new Set(memberCols.map((c) => c.name));
  if (!memberColNames.has('email')) {
    db.exec(`ALTER TABLE members ADD COLUMN email TEXT NOT NULL DEFAULT ''`);
  }
  if (!memberColNames.has('phone')) {
    db.exec(`ALTER TABLE members ADD COLUMN phone TEXT NOT NULL DEFAULT ''`);
  }
  if (!memberColNames.has('contact_note')) {
    db.exec(`ALTER TABLE members ADD COLUMN contact_note TEXT NOT NULL DEFAULT ''`);
  }
  if (!memberColNames.has('upi_id')) {
    db.exec(`ALTER TABLE members ADD COLUMN upi_id TEXT NOT NULL DEFAULT ''`);
  }
  if (!memberColNames.has('upi_qr')) {
    db.exec(`ALTER TABLE members ADD COLUMN upi_qr TEXT NOT NULL DEFAULT ''`);
  }

  const expenseCols = db.prepare(`PRAGMA table_info(expenses)`).all() as Array<{ name: string }>;
  const expenseColNames = new Set(expenseCols.map((c) => c.name));
  if (!expenseColNames.has('client_request_id')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN client_request_id TEXT`);
  }
  if (!expenseColNames.has('description')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN description TEXT NOT NULL DEFAULT ''`);
  }
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_trip_client_req ON expenses(trip_id, client_request_id) WHERE client_request_id IS NOT NULL`
  );

  const notificationCols = db.prepare(`PRAGMA table_info(trip_notifications)`).all() as Array<{ name: string }>;
  const notificationColNames = new Set(notificationCols.map((c) => c.name));
  if (!notificationColNames.has('sender_member_id')) {
    db.exec(`ALTER TABLE trip_notifications ADD COLUMN sender_member_id TEXT NOT NULL DEFAULT ''`);
  }
}

async function createPostgresSchema(pool: Pool): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS trips (
      id TEXT PRIMARY KEY,
      join_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      origin TEXT NOT NULL,
      destination TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      closed_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS members (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      joined_at TEXT NOT NULL,
      left_at TEXT,
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      contact_note TEXT NOT NULL DEFAULT '',
      upi_id TEXT NOT NULL DEFAULT '',
      upi_qr TEXT NOT NULL DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS stops (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      stop_type TEXT NOT NULL,
      arrival_at TEXT,
      departure_at TEXT,
      duration_label TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      travel_mode_to_next TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      amount_minor BIGINT NOT NULL,
      category TEXT NOT NULL,
      expense_date TEXT NOT NULL,
      is_fixed_advance INTEGER NOT NULL DEFAULT 0,
      paid_by_member_id TEXT NOT NULL REFERENCES members(id),
      split_type TEXT NOT NULL,
      included_override_ids TEXT NOT NULL DEFAULT '[]',
      created_by_member_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      client_request_id TEXT
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_trip_client_req ON expenses(trip_id, client_request_id) WHERE client_request_id IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS expense_splits (
      id TEXT PRIMARY KEY,
      expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES members(id),
      amount_minor BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS settlement_records (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      from_member_id TEXT NOT NULL,
      to_member_id TEXT NOT NULL,
      amount_minor BIGINT NOT NULL,
      marked_paid_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS trip_messages (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      sender_member_id TEXT NOT NULL,
      recipient_member_id TEXT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS trip_polls (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      stop_name TEXT NOT NULL DEFAULT '',
      allow_multiple INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      created_by_member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS trip_poll_options (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES trip_polls(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      label TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS trip_poll_votes (
      id TEXT PRIMARY KEY,
      poll_id TEXT NOT NULL REFERENCES trip_polls(id) ON DELETE CASCADE,
      option_id TEXT NOT NULL REFERENCES trip_poll_options(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE(option_id, member_id)
    )`,
    `CREATE TABLE IF NOT EXISTS trip_notifications (
      id TEXT PRIMARY KEY,
      trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
      recipient_member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      sender_member_id TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL,
      amount_minor BIGINT NOT NULL,
      currency TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS destination_image_cache (
      destination_key TEXT PRIMARY KEY,
      destination_label TEXT NOT NULL,
      image_url TEXT NOT NULL,
      alt_text TEXT NOT NULL,
      source TEXT NOT NULL,
      attribution TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS stop_guide_cache (
      cache_key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    )`,
    `ALTER TABLE members ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE members ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE members ADD COLUMN IF NOT EXISTS contact_note TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE members ADD COLUMN IF NOT EXISTS upi_id TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE members ADD COLUMN IF NOT EXISTS upi_qr TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE expenses ADD COLUMN IF NOT EXISTS client_request_id TEXT`,
    `ALTER TABLE expenses ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE trip_notifications ADD COLUMN IF NOT EXISTS sender_member_id TEXT NOT NULL DEFAULT ''`,
  ];

  for (const stmt of statements) {
    await pool.query(stmt);
  }
}

export async function dbQueryOne<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T | undefined> {
  const safeParams = normalizeSqlParams(params);
  if (IS_POSTGRES) {
    const client = pgTxStorage.getStore() || pgPool;
    if (!client) throw new Error('PostgreSQL database is not initialized.');
    const pgSql = convertSqlitePlaceholdersToPg(sql);
    const res = await client.query(pgSql, safeParams);
    return (res.rows[0] as T | undefined) ?? undefined;
  }
  if (!sqliteDb) throw new Error('SQLite database is not initialized.');
  return sqliteDb.prepare(sql).get(...safeParams) as T | undefined;
}

export async function dbQueryAll<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  const safeParams = normalizeSqlParams(params);
  if (IS_POSTGRES) {
    const client = pgTxStorage.getStore() || pgPool;
    if (!client) throw new Error('PostgreSQL database is not initialized.');
    const pgSql = convertSqlitePlaceholdersToPg(sql);
    const res = await client.query(pgSql, safeParams);
    return res.rows as T[];
  }
  if (!sqliteDb) throw new Error('SQLite database is not initialized.');
  return sqliteDb.prepare(sql).all(...safeParams) as T[];
}

export async function dbExecute(sql: string, params: unknown[] = []): Promise<void> {
  const safeParams = normalizeSqlParams(params);
  if (IS_POSTGRES) {
    const client = pgTxStorage.getStore() || pgPool;
    if (!client) throw new Error('PostgreSQL database is not initialized.');
    const pgSql = convertSqlitePlaceholdersToPg(sql);
    await client.query(pgSql, safeParams);
    return;
  }
  if (!sqliteDb) throw new Error('SQLite database is not initialized.');
  sqliteDb.prepare(sql).run(...safeParams);
}

export async function runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
  if (IS_POSTGRES) {
    if (pgTxStorage.getStore()) {
      return fn();
    }
    if (!pgPool) throw new Error('PostgreSQL pool is not initialized.');
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const result = await pgTxStorage.run(client, fn);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  if (sqliteTxStorage.getStore()) {
    return fn();
  }

  let releaseQueue!: () => void;
  const previous = sqliteTxChain;
  sqliteTxChain = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  await previous;
  try {
    if (!sqliteDb) throw new Error('SQLite database is not initialized.');
    sqliteDb.exec('BEGIN IMMEDIATE');
    try {
      const result = await sqliteTxStorage.run(true, fn);
      sqliteDb.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        sqliteDb.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  } finally {
    releaseQueue();
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function normalizeDestinationKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export interface CachedDestinationImageRow {
  destinationKey: string;
  destinationLabel: string;
  imageUrl: string;
  altText: string;
  source: string;
  attribution: string;
  fetchedAt: string;
}

export async function getCachedDestinationImage(
  destination: string
): Promise<CachedDestinationImageRow | null> {
  const key = normalizeDestinationKey(destination);
  if (!key) return null;
  const row = await dbQueryOne<Record<string, unknown>>(
    `SELECT destination_key, destination_label, image_url, alt_text, source, attribution, fetched_at
     FROM destination_image_cache WHERE destination_key = ?`,
    [key]
  );
  if (!row) return null;
  return {
    destinationKey: String(row.destination_key),
    destinationLabel: String(row.destination_label),
    imageUrl: String(row.image_url),
    altText: String(row.alt_text),
    source: String(row.source),
    attribution: String(row.attribution),
    fetchedAt: String(row.fetched_at),
  };
}

export async function setCachedDestinationImage(entry: {
  destination: string;
  imageUrl: string;
  altText: string;
  source: string;
  attribution: string;
}): Promise<void> {
  const key = normalizeDestinationKey(entry.destination);
  if (!key) return;
  await dbExecute(
    `INSERT INTO destination_image_cache (destination_key, destination_label, image_url, alt_text, source, attribution, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(destination_key) DO UPDATE SET
       destination_label = excluded.destination_label,
       image_url = excluded.image_url,
       alt_text = excluded.alt_text,
       source = excluded.source,
       attribution = excluded.attribution,
       fetched_at = excluded.fetched_at`,
    [
      key,
      entry.destination.trim(),
      entry.imageUrl,
      entry.altText,
      entry.source,
      entry.attribution,
      new Date().toISOString(),
    ]
  );
}

export async function getCachedStopGuide(
  cacheKey: string
): Promise<{ payloadJson: string; fetchedAt: string } | null> {
  const row = await dbQueryOne<{ payload_json: string; fetched_at: string }>(
    `SELECT payload_json, fetched_at FROM stop_guide_cache WHERE cache_key = ?`,
    [cacheKey]
  );
  if (!row) return null;
  return {
    payloadJson: String(row.payload_json),
    fetchedAt: String(row.fetched_at),
  };
}

export async function setCachedStopGuide(cacheKey: string, payloadJson: string): Promise<void> {
  await dbExecute(
    `INSERT INTO stop_guide_cache (cache_key, payload_json, fetched_at)
     VALUES (?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       payload_json = excluded.payload_json,
       fetched_at = excluded.fetched_at`,
    [cacheKey, payloadJson, new Date().toISOString()]
  );
}

export async function logAudit(
  tripId: string,
  actorName: string,
  action: string,
  details: string
): Promise<void> {
  await dbExecute(
    `INSERT INTO audit_log (id, trip_id, actor_name, action, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [newId('aud'), tripId, actorName, action, details, new Date().toISOString()]
  );
}

export async function getTripByIdOrCode(idOrCode: string): Promise<Trip | null> {
  const cleaned = String(idOrCode || '').trim();
  if (!cleaned) return null;
  const row = await dbQueryOne<Record<string, unknown>>(
    `SELECT id, join_code, name, origin, destination, start_date, end_date, currency, status, version, created_at, closed_at
     FROM trips WHERE id = ? OR UPPER(join_code) = UPPER(?)`,
    [cleaned, cleaned]
  );

  if (!row) return null;
  return {
    id: String(row.id),
    joinCode: String(row.join_code),
    name: String(row.name),
    origin: String(row.origin),
    destination: String(row.destination),
    startDate: String(row.start_date),
    endDate: String(row.end_date),
    currency: String(row.currency),
    status: String(row.status) as Trip['status'],
    version: Number(row.version),
    createdAt: String(row.created_at),
    closedAt: row.closed_at ? String(row.closed_at) : null,
  };
}

export async function getFullTripData(idOrCode: string): Promise<FullTripData | null> {
  const trip = await getTripByIdOrCode(idOrCode);
  if (!trip) return null;

  const [memberRows, stopRows, expenseRows, splitRowsAll, auditRows, settlementRows, messageRows, pollRows] =
    await Promise.all([
      dbQueryAll<Record<string, unknown>>(
        `SELECT id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note
         FROM members WHERE trip_id = ? ORDER BY joined_at ASC, id ASC`,
        [trip.id]
      ),
      dbQueryAll<Record<string, unknown>>(
        `SELECT id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next
         FROM stops WHERE trip_id = ? ORDER BY position ASC`,
        [trip.id]
      ),
      dbQueryAll<Record<string, unknown>>(
        `SELECT id, trip_id, title, description, amount_minor, category, expense_date, is_fixed_advance, paid_by_member_id, split_type, included_override_ids, created_by_member_id, created_at, updated_at
         FROM expenses WHERE trip_id = ? ORDER BY expense_date ASC, created_at ASC`,
        [trip.id]
      ),
      dbQueryAll<Record<string, unknown>>(
        `SELECT es.expense_id, es.member_id, es.amount_minor
         FROM expense_splits es
         JOIN expenses e ON e.id = es.expense_id
         WHERE e.trip_id = ?
         ORDER BY es.member_id ASC`,
        [trip.id]
      ),
      dbQueryAll<Record<string, unknown>>(
        `SELECT id, trip_id, actor_name, action, details, created_at
         FROM audit_log WHERE trip_id = ? ORDER BY created_at DESC LIMIT 40`,
        [trip.id]
      ),
      dbQueryAll<Record<string, unknown>>(
        `SELECT id, trip_id, from_member_id, to_member_id, amount_minor, marked_paid_at
         FROM settlement_records WHERE trip_id = ? ORDER BY marked_paid_at DESC`,
        [trip.id]
      ),
      dbQueryAll<Record<string, unknown>>(
        `SELECT id, trip_id, sender_member_id, recipient_member_id, body, created_at
         FROM trip_messages WHERE trip_id = ? ORDER BY created_at DESC LIMIT 60`,
        [trip.id]
      ),
      dbQueryAll<Record<string, unknown>>(
        `SELECT id, trip_id, question, stop_name, allow_multiple, status, created_by_member_id, created_at
         FROM trip_polls WHERE trip_id = ? ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC`,
        [trip.id]
      ),
    ]);

  const members: TripMember[] = memberRows.map((r) => ({
    id: String(r.id),
    tripId: String(r.trip_id),
    name: String(r.name),
    role: String(r.role) as MemberRole,
    status: String(r.status) as TripMember['status'],
    joinedAt: String(r.joined_at),
    leftAt: r.left_at ? String(r.left_at) : null,
    email: String(r.email || ''),
    phone: String(r.phone || ''),
    upiId: String(r.upi_id || ''),
    upiQr: String(r.upi_qr || ''),
    contactNote: String(r.contact_note || ''),
  }));

  const stops: TripStop[] = stopRows.map((r) => ({
    id: String(r.id),
    tripId: String(r.trip_id),
    position: Number(r.position),
    name: String(r.name),
    stopType: String(r.stop_type) as TripStop['stopType'],
    arrivalAt: r.arrival_at ? String(r.arrival_at) : null,
    departureAt: r.departure_at ? String(r.departure_at) : null,
    durationLabel: String(r.duration_label || ''),
    notes: String(r.notes || ''),
    travelModeToNext: r.travel_mode_to_next
      ? (String(r.travel_mode_to_next) as TravelMode)
      : null,
  }));

  const splitsByExpenseId = new Map<string, Array<{ memberId: string; amountMinor: number }>>();
  for (const s of splitRowsAll) {
    const expId = String(s.expense_id);
    const list = splitsByExpenseId.get(expId) || [];
    list.push({
      memberId: String(s.member_id),
      amountMinor: Number(s.amount_minor),
    });
    splitsByExpenseId.set(expId, list);
  }

  const expenses: TripExpense[] = expenseRows.map((r) => {
    const expId = String(r.id);
    let overrideIds: string[] = [];
    try {
      overrideIds = JSON.parse(String(r.included_override_ids || '[]'));
    } catch {
      overrideIds = [];
    }

    return {
      id: expId,
      tripId: String(r.trip_id),
      title: String(r.title),
      description: String(r.description || ''),
      amountMinor: Number(r.amount_minor),
      category: String(r.category) as ExpenseCategory,
      expenseDate: String(r.expense_date),
      isFixedAdvance: Boolean(Number(r.is_fixed_advance)),
      paidByMemberId: String(r.paid_by_member_id),
      splitType: String(r.split_type) as SplitType,
      includedOverrideIds: Array.isArray(overrideIds) ? overrideIds : [],
      splits: splitsByExpenseId.get(expId) || [],
      createdByMemberId: String(r.created_by_member_id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  });

  const auditLog: AuditEntry[] = auditRows.map((r) => ({
    id: String(r.id),
    tripId: String(r.trip_id),
    actorName: String(r.actor_name),
    action: String(r.action),
    details: String(r.details),
    createdAt: String(r.created_at),
  }));

  const settlementRecords: SettlementPaymentRecord[] = settlementRows.map((r) => ({
    id: String(r.id),
    tripId: String(r.trip_id),
    fromMemberId: String(r.from_member_id),
    toMemberId: String(r.to_member_id),
    amountMinor: Number(r.amount_minor),
    markedPaidAt: String(r.marked_paid_at),
  }));

  const memberNameById = new Map(members.map((m) => [m.id, m.name]));
  const messages: TripMessage[] = messageRows.map((r) => {
    const senderId = String(r.sender_member_id);
    const recipientId = r.recipient_member_id ? String(r.recipient_member_id) : null;
    return {
      id: String(r.id),
      tripId: String(r.trip_id),
      senderMemberId: senderId,
      senderName: memberNameById.get(senderId) || 'Trip Member',
      recipientMemberId: recipientId,
      recipientName: recipientId ? memberNameById.get(recipientId) || 'Trip Member' : null,
      body: String(r.body),
      createdAt: String(r.created_at),
    };
  });

  const [allOptionRows, allVoteRows] =
    pollRows.length > 0
      ? await Promise.all([
          dbQueryAll<Record<string, unknown>>(
            `SELECT po.id, po.poll_id, po.position, po.label
             FROM trip_poll_options po
             JOIN trip_polls p ON p.id = po.poll_id
             WHERE p.trip_id = ?
             ORDER BY po.position ASC`,
            [trip.id]
          ),
          dbQueryAll<{ poll_id: string; option_id: string; member_id: string }>(
            `SELECT pv.poll_id, pv.option_id, pv.member_id
             FROM trip_poll_votes pv
             JOIN trip_polls p ON p.id = pv.poll_id
             WHERE p.trip_id = ?
             ORDER BY pv.created_at ASC`,
            [trip.id]
          ),
        ])
      : [[], []];

  const votersByOption = new Map<string, string[]>();
  for (const v of allVoteRows) {
    const list = votersByOption.get(v.option_id) || [];
    list.push(v.member_id);
    votersByOption.set(v.option_id, list);
  }

  const optionsByPoll = new Map<string, PollOption[]>();
  for (const opt of allOptionRows) {
    const pollId = String(opt.poll_id);
    const optId = String(opt.id);
    const list = optionsByPoll.get(pollId) || [];
    list.push({
      id: optId,
      pollId,
      position: Number(opt.position),
      label: String(opt.label),
      voterMemberIds: votersByOption.get(optId) || [],
    });
    optionsByPoll.set(pollId, list);
  }

  const polls: TripPoll[] = pollRows.map((pr) => {
    const pollId = String(pr.id);
    const createdById = String(pr.created_by_member_id);
    return {
      id: pollId,
      tripId: String(pr.trip_id),
      question: String(pr.question),
      stopName: String(pr.stop_name || ''),
      allowMultiple: Boolean(Number(pr.allow_multiple)),
      status: String(pr.status) === 'closed' ? 'closed' : 'open',
      createdByMemberId: createdById,
      createdByName: memberNameById.get(createdById) || 'Trip Member',
      createdAt: String(pr.created_at),
      options: optionsByPoll.get(pollId) || [],
    };
  });

  // Notifications are recipient-private and loaded strictly via authenticated per-member endpoints.
  const notifications: TripNotification[] = [];

  return {
    trip,
    members,
    stops,
    expenses,
    auditLog,
    settlementRecords,
    messages,
    polls,
    notifications,
  };
}

export async function getNotificationsForMember(
  tripId: string,
  memberId: string
): Promise<TripNotification[]> {
  const rows = await dbQueryAll<Record<string, unknown>>(
    `SELECT n.id, n.trip_id, t.name AS trip_name, t.join_code AS trip_join_code,
            n.recipient_member_id, n.sender_member_id, n.sender_name,
            n.amount_minor, n.currency, n.message, n.is_read, n.created_at
     FROM trip_notifications n
     JOIN trips t ON t.id = n.trip_id
     WHERE n.trip_id = ? AND n.recipient_member_id = ?
     ORDER BY n.created_at DESC`,
    [tripId, memberId]
  );

  return rows.map((r) => ({
    id: String(r.id),
    tripId: String(r.trip_id),
    tripName: String(r.trip_name || ''),
    tripJoinCode: String(r.trip_join_code || ''),
    recipientMemberId: String(r.recipient_member_id),
    senderMemberId: String(r.sender_member_id || ''),
    senderName: String(r.sender_name),
    amountMinor: Number(r.amount_minor),
    currency: String(r.currency),
    message: String(r.message),
    isRead: Boolean(Number(r.is_read)),
    createdAt: String(r.created_at),
  }));
}

export async function listTripSummaries(): Promise<TripSummary[]> {
  const rows = await dbQueryAll<Record<string, unknown>>(
    `SELECT t.id, t.join_code, t.name, t.origin, t.destination, t.start_date, t.end_date, t.currency, t.status,
            (SELECT COUNT(*) FROM members m WHERE m.trip_id = t.id) AS member_count,
            (SELECT COUNT(*) FROM stops s WHERE s.trip_id = t.id) AS stop_count,
            (SELECT COALESCE(SUM(e.amount_minor), 0) FROM expenses e WHERE e.trip_id = t.id) AS total_minor
     FROM trips t
     ORDER BY CASE WHEN t.join_code = 'RAJ-2026' THEN 0 ELSE 1 END, t.created_at DESC`
  );

  return Promise.all(
    rows.map(async (r) => {
      const tripId = String(r.id);
      const [full, cachedImage] = await Promise.all([
        getFullTripData(tripId),
        getCachedDestinationImage(String(r.destination)),
      ]);
      let pendingTransferCount = 0;
      let totalTransferCount = 0;
      let pendingTransferMinor = 0;

      if (full) {
        const analytics = computeTripAnalytics(
          full.members,
          full.expenses,
          full.trip.startDate,
          full.trip.endDate
        );
        totalTransferCount = analytics.simplifiedSettlements.length;
        for (const tr of analytics.simplifiedSettlements) {
          const isPaid = full.settlementRecords.some(
            (sr) =>
              sr.fromMemberId === tr.fromMemberId &&
              sr.toMemberId === tr.toMemberId &&
              sr.amountMinor === tr.amountMinor
          );
          if (!isPaid) {
            pendingTransferCount += 1;
            pendingTransferMinor += tr.amountMinor;
          }
        }
      }

      return {
        id: tripId,
        joinCode: String(r.join_code),
        name: String(r.name),
        origin: String(r.origin),
        destination: String(r.destination),
        startDate: String(r.start_date),
        endDate: String(r.end_date),
        currency: String(r.currency),
        status: String(r.status) as Trip['status'],
        memberCount: Number(r.member_count),
        memberNames: full ? full.members.map((m) => m.name) : [],
        stopCount: Number(r.stop_count),
        totalMinor: Number(r.total_minor),
        pendingTransferCount,
        totalTransferCount,
        pendingTransferMinor,
        ...(cachedImage && cachedImage.imageUrl
          ? {
              coverImageUrl: cachedImage.imageUrl,
              coverImageAlt: cachedImage.altText,
              coverImageAttribution: cachedImage.attribution,
            }
          : {}),
      };
    })
  );
}

export async function normalizeStopPositions(tripId: string): Promise<void> {
  const rows = await dbQueryAll<{ id: string; travel_mode_to_next: string | null }>(
    `SELECT id, travel_mode_to_next FROM stops WHERE trip_id = ? ORDER BY position ASC, id ASC`,
    [tripId]
  );

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    const isFirst = idx === 0;
    const isLast = idx === rows.length - 1;
    const stopType = isFirst ? 'origin' : isLast ? 'destination' : 'intermediate';
    const mode = isLast ? null : row.travel_mode_to_next || 'car_cab';
    await dbExecute(
      `UPDATE stops SET position = ?, stop_type = ?, travel_mode_to_next = ? WHERE id = ?`,
      [idx, stopType, mode, row.id]
    );
  }
}

export async function seedDemoTripIfEmpty(): Promise<void> {
  const existing = await dbQueryOne<{ cnt: number | string }>(`SELECT COUNT(*) AS cnt FROM trips`);
  if (Number(existing?.cnt || 0) > 0) return;

  await runInTransaction(async () => {
    const insideCheck = await dbQueryOne<{ cnt: number | string }>(`SELECT COUNT(*) AS cnt FROM trips`);
    if (Number(insideCheck?.cnt || 0) > 0) return;

    const tripId = 'trip_raj_demo';
    const now = '2026-12-01T08:00:00.000Z';

    await dbExecute(
      `INSERT INTO trips (id, join_code, name, origin, destination, start_date, end_date, currency, status, version, created_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, NULL)`,
      [
        tripId,
        'RAJ-2026',
        'Rajasthan Trip',
        'Delhi',
        'Udaipur',
        '2026-12-01',
        '2026-12-06',
        'INR',
        now,
      ]
    );

    const amanId = 'mem_aman';
    const riyaId = 'mem_riya';
    const karanId = 'mem_karan';
    const nehaId = 'mem_neha';

    const insertMemberSql = `INSERT INTO members (id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note)
      VALUES (?, ?, ?, ?, 'active', ?, NULL, ?, ?, ?, '', ?)`;

    await dbExecute(insertMemberSql, [
      amanId,
      tripId,
      'Aman',
      'admin',
      '2026-12-01T08:00',
      'aman@rajtrip.example',
      '+91 98200 00101',
      'aman@upi.example',
      'Trip coordinator',
    ]);
    await dbExecute(insertMemberSql, [
      riyaId,
      tripId,
      'Riya',
      'member',
      '2026-12-01T08:15',
      'riya@rajtrip.example',
      '+91 98200 00102',
      '',
      'Prefers email or group board for receipts',
    ]);
    await dbExecute(insertMemberSql, [
      karanId,
      tripId,
      'Karan',
      'member',
      '2026-12-01T08:30',
      'karan@rajtrip.example',
      '+91 98200 00103',
      'karan@upi.example',
      'Handles cab coordination',
    ]);
    await dbExecute(insertMemberSql, [
      nehaId,
      tripId,
      'Neha',
      'member',
      '2026-12-04T09:00',
      'neha@rajtrip.example',
      '+91 98200 00104',
      '',
      'Joined at Pushkar on Day 4 morning',
    ]);

    const insertStopSql = `INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    await dbExecute(insertStopSql, [
      'stp_delhi',
      tripId,
      0,
      'Delhi',
      'origin',
      null,
      '2026-12-01T06:30',
      'Departure Hub',
      'Morning Shatabdi Express from New Delhi Railway Station.',
      'train',
    ]);
    await dbExecute(insertStopSql, [
      'stp_jaipur',
      tripId,
      1,
      'Jaipur',
      'intermediate',
      '2026-12-01T11:30',
      '2026-12-03T09:00',
      '2 nights',
      'Amber Fort, Hawa Mahal, and Johari Bazaar heritage stay.',
      'car_cab',
    ]);
    await dbExecute(insertStopSql, [
      'stp_ajmer',
      tripId,
      2,
      'Ajmer',
      'intermediate',
      '2026-12-03T11:30',
      '2026-12-03T15:30',
      '4 hours',
      'Inserted mid-trip on Day 3 between Jaipur and Pushkar.',
      'car_cab',
    ]);
    await dbExecute(insertStopSql, [
      'stp_pushkar',
      tripId,
      3,
      'Pushkar',
      'intermediate',
      '2026-12-03T16:15',
      '2026-12-05T08:30',
      '2 nights',
      'Pushkar Lake ghats; Neha joins on Day 4 morning.',
      'bus',
    ]);
    await dbExecute(insertStopSql, [
      'stp_udaipur',
      tripId,
      4,
      'Udaipur',
      'destination',
      '2026-12-05T15:00',
      '2026-12-06T19:00',
      '1 night',
      'Lake Pichola boat ride and City Palace before return.',
      null,
    ]);

    const seedExp = async (
      id: string,
      title: string,
      amountMinor: number,
      category: ExpenseCategory,
      expenseDate: string,
      isFixedAdvance: boolean,
      paidByMemberId: string,
      participantIds: string[]
    ) => {
      await dbExecute(
        `INSERT INTO expenses (id, trip_id, title, amount_minor, category, expense_date, is_fixed_advance, paid_by_member_id, split_type, included_override_ids, created_by_member_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          tripId,
          title,
          amountMinor,
          category,
          expenseDate,
          isFixedAdvance ? 1 : 0,
          paidByMemberId,
          'equal',
          '[]',
          paidByMemberId,
          expenseDate,
          expenseDate,
        ]
      );
      const splits = computeEqualSplits(amountMinor, participantIds);
      for (const sp of splits) {
        await dbExecute(
          `INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`,
          [newId('spl'), id, sp.memberId, sp.amountMinor]
        );
      }
    };

    await seedExp(
      'exp_hotel',
      'Jaipur Hotel Booking (Pre-booked)',
      900000,
      'stay',
      '2026-12-01T12:00',
      true,
      amanId,
      [amanId, riyaId, karanId]
    );
    await seedExp(
      'exp_dinner',
      'Jaipur Heritage Dinner',
      240000,
      'food',
      '2026-12-02T20:30',
      false,
      riyaId,
      [amanId, riyaId, karanId]
    );
    await seedExp(
      'exp_ajmer',
      'Ajmer Stopover Lunch & Snacks',
      100000,
      'food',
      '2026-12-03T13:30',
      false,
      karanId,
      [amanId, riyaId, karanId]
    );
    await seedExp(
      'exp_scooter',
      'Pushkar Scooter Rental',
      120000,
      'transport',
      '2026-12-04T11:00',
      false,
      karanId,
      [amanId, riyaId, karanId, nehaId]
    );
    await seedExp(
      'exp_udaipur',
      'Lake Pichola Boat & City Palace',
      200000,
      'activities',
      '2026-12-05T16:30',
      false,
      amanId,
      [amanId, riyaId, karanId, nehaId]
    );

    await logAudit(tripId, 'Aman', 'Trip created', 'Created Rajasthan Trip (Delhi to Udaipur, INR)');
    await logAudit(tripId, 'Aman', 'Stop inserted', 'Added Ajmer between Jaipur and Pushkar');
    await logAudit(tripId, 'Neha', 'Member joined', 'Joined ongoing trip on Day 4 (2026-12-04 09:00)');
    await logAudit(
      tripId,
      'Karan',
      'Expense added',
      'Pushkar Scooter Rental split among 4 active members'
    );

    const insertMessageSql = `INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`;
    await dbExecute(insertMessageSql, [
      'msg_demo_1',
      tripId,
      amanId,
      null,
      'Morning everyone! Shatabdi departs 06:30 sharp from New Delhi station. Reach Coach C4 by 06:10.',
      '2026-12-01T05:50:00.000Z',
    ]);
    await dbExecute(insertMessageSql, [
      'msg_demo_2',
      tripId,
      riyaId,
      amanId,
      'Added the Jaipur heritage dinner receipt. Let us settle once Udaipur boating is logged.',
      '2026-12-04T19:15:00.000Z',
    ]);

    await seedDemoPollsForTrip(tripId);
  });
}

async function seedDemoPollsForTrip(tripId: string): Promise<void> {
  const existingPolls = await dbQueryOne<{ cnt: number | string }>(
    `SELECT COUNT(*) AS cnt FROM trip_polls WHERE trip_id = ?`,
    [tripId]
  );
  if (Number(existingPolls?.cnt || 0) > 0) return;

  const memberRows = await dbQueryAll<{ id: string }>(
    `SELECT id FROM members WHERE trip_id = ?`,
    [tripId]
  );
  const memberIds = new Set(memberRows.map((r) => r.id));
  if (!memberIds.has('mem_aman')) return;

  const insertPollSql = `INSERT INTO trip_polls (id, trip_id, question, stop_name, allow_multiple, status, created_by_member_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`;
  const insertOptionSql = `INSERT INTO trip_poll_options (id, poll_id, position, label) VALUES (?, ?, ?, ?)`;
  const insertVoteSql = `INSERT INTO trip_poll_votes (id, poll_id, option_id, member_id, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(option_id, member_id) DO NOTHING`;

  const poll1Id = 'poll_demo_sunset';
  await dbExecute(insertPollSql, [
    poll1Id,
    tripId,
    'Which sunset activity should we book in Jaipur & Pushkar?',
    'Jaipur',
    0,
    'mem_aman',
    '2026-12-02T14:30:00.000Z',
  ]);
  await dbExecute(insertOptionSql, ['popt_nahargarh', poll1Id, 0, 'Nahargarh Fort Sunset & Rooftop Chai']);
  await dbExecute(insertOptionSql, ['popt_balloon', poll1Id, 1, 'Hot Air Balloon Ride over Amber']);
  await dbExecute(insertOptionSql, ['popt_camel', poll1Id, 2, 'Pushkar Camel Safari & Desert Camp']);
  await dbExecute(insertOptionSql, ['popt_chokhi', poll1Id, 3, 'Chokhi Dhani Folk Dinner & Village Walk']);

  const castIfMember = async (
    id: string,
    pollId: string,
    optionId: string,
    memberId: string,
    at: string
  ) => {
    if (memberIds.has(memberId)) {
      await dbExecute(insertVoteSql, [id, pollId, optionId, memberId, at]);
    }
  };

  await castIfMember('pvot_1', poll1Id, 'popt_nahargarh', 'mem_aman', '2026-12-02T14:35:00.000Z');
  await castIfMember('pvot_2', poll1Id, 'popt_nahargarh', 'mem_riya', '2026-12-02T14:42:00.000Z');
  await castIfMember('pvot_3', poll1Id, 'popt_balloon', 'mem_karan', '2026-12-02T15:05:00.000Z');
  await castIfMember('pvot_4', poll1Id, 'popt_camel', 'mem_neha', '2026-12-04T09:20:00.000Z');

  const poll2Id = 'poll_demo_udaipur';
  await dbExecute(insertPollSql, [
    poll2Id,
    tripId,
    'Which Udaipur activities do you want to join on Day 5? (Pick all that interest you)',
    'Udaipur',
    1,
    'mem_riya',
    '2026-12-04T18:10:00.000Z',
  ]);
  await dbExecute(insertOptionSql, ['popt_pichola', poll2Id, 0, 'Lake Pichola Sunset Boat Cruise']);
  await dbExecute(insertOptionSql, ['popt_bagore', poll2Id, 1, 'Bagore Ki Haveli Evening Folk Dance']);
  await dbExecute(insertOptionSql, ['popt_monsoon', poll2Id, 2, 'Monsoon Palace (Sajjangarh) Hilltop Cab']);
  await dbExecute(insertOptionSql, ['popt_cafes', poll2Id, 3, 'Old City Rooftop Dinner & Cafe Hop']);

  await castIfMember('pvot_5', poll2Id, 'popt_pichola', 'mem_aman', '2026-12-04T18:15:00.000Z');
  await castIfMember('pvot_6', poll2Id, 'popt_pichola', 'mem_riya', '2026-12-04T18:16:00.000Z');
  await castIfMember('pvot_7', poll2Id, 'popt_pichola', 'mem_neha', '2026-12-04T18:25:00.000Z');
  await castIfMember('pvot_8', poll2Id, 'popt_bagore', 'mem_riya', '2026-12-04T18:17:00.000Z');
  await castIfMember('pvot_9', poll2Id, 'popt_bagore', 'mem_karan', '2026-12-04T18:30:00.000Z');
  await castIfMember('pvot_10', poll2Id, 'popt_monsoon', 'mem_karan', '2026-12-04T18:31:00.000Z');
  await castIfMember('pvot_11', poll2Id, 'popt_cafes', 'mem_aman', '2026-12-04T18:40:00.000Z');
}

export async function ensureDemoContactsBackfilled(): Promise<void> {
  const demoTrip = await dbQueryOne<{ id: string }>(
    `SELECT id FROM trips WHERE id = 'trip_raj_demo'`
  );
  if (!demoTrip) return;

  const sampleContacts: Array<{
    id: string;
    email: string;
    phone: string;
    upiId: string;
    note: string;
  }> = [
    {
      id: 'mem_aman',
      email: 'aman@rajtrip.example',
      phone: '+91 98200 00101',
      upiId: 'aman@upi.example',
      note: 'Trip coordinator',
    },
    {
      id: 'mem_riya',
      email: 'riya@rajtrip.example',
      phone: '+91 98200 00102',
      upiId: '',
      note: 'Prefers email or group board for receipts',
    },
    {
      id: 'mem_karan',
      email: 'karan@rajtrip.example',
      phone: '+91 98200 00103',
      upiId: 'karan@upi.example',
      note: 'Handles cab coordination',
    },
    {
      id: 'mem_neha',
      email: 'neha@rajtrip.example',
      phone: '+91 98200 00104',
      upiId: '',
      note: 'Joined at Pushkar on Day 4 morning',
    },
  ];

  for (const c of sampleContacts) {
    await dbExecute(
      `UPDATE members SET email = ?, phone = ?, upi_id = ?, contact_note = ? WHERE id = ? AND trip_id = 'trip_raj_demo' AND email = ''`,
      [c.email, c.phone, c.upiId, c.note, c.id]
    );
    if (c.upiId) {
      await dbExecute(
        `UPDATE members SET upi_id = ?, contact_note = ? WHERE id = ? AND trip_id = 'trip_raj_demo' AND upi_id = ''`,
        [c.upiId, c.note, c.id]
      );
    }
  }

  const msgCnt = await dbQueryOne<{ cnt: number | string }>(
    `SELECT COUNT(*) AS cnt FROM trip_messages WHERE trip_id = 'trip_raj_demo'`
  );
  if (Number(msgCnt?.cnt || 0) === 0) {
    await dbExecute(
      `INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        'msg_demo_1',
        'trip_raj_demo',
        'mem_aman',
        null,
        'Morning everyone! Shatabdi departs 06:30 sharp from New Delhi station. Reach Coach C4 by 06:10.',
        '2026-12-01T05:50:00.000Z',
      ]
    );
    await dbExecute(
      `INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        'msg_demo_2',
        'trip_raj_demo',
        'mem_riya',
        'mem_aman',
        'Added the Jaipur heritage dinner receipt. Let us settle once Udaipur boating is logged.',
        '2026-12-04T19:15:00.000Z',
      ]
    );
  }

  await runInTransaction(async () => {
    await seedDemoPollsForTrip('trip_raj_demo');
  });
}

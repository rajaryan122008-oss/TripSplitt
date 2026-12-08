import "dotenv/config";
import express from "express";
import crypto from "node:crypto";
import os from "node:os";
import { GoogleGenAI, Type } from "@google/genai";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
// src/shared/finance.ts
var MAX_AMOUNT_MAJOR = 1e9;
var CURRENCY_META = {
	INR: {
		symbol: "₹",
		label: "INR (₹)",
		decimals: 2
	},
	USD: {
		symbol: "$",
		label: "USD ($)",
		decimals: 2
	},
	EUR: {
		symbol: "€",
		label: "EUR (€)",
		decimals: 2
	},
	GBP: {
		symbol: "£",
		label: "GBP (£)",
		decimals: 2
	},
	JPY: {
		symbol: "¥",
		label: "JPY (¥)",
		decimals: 0
	},
	AUD: {
		symbol: "A$",
		label: "AUD (A$)",
		decimals: 2
	},
	SGD: {
		symbol: "S$",
		label: "SGD (S$)",
		decimals: 2
	}
};
var ZERO_DECIMAL_CURRENCIES = /* @__PURE__ */ new Set([
	"BIF",
	"CLP",
	"DJF",
	"GNF",
	"JPY",
	"KMF",
	"KRW",
	"MGA",
	"PYG",
	"RWF",
	"UGX",
	"VND",
	"VUV",
	"XAF",
	"XOF",
	"XPF"
]);
var THREE_DECIMAL_CURRENCIES = /* @__PURE__ */ new Set([
	"BHD",
	"IQD",
	"JOD",
	"KWD",
	"LYD",
	"OMR",
	"TND"
]);
function getCurrencyDecimals(currency = "INR") {
	const code = String(currency || "INR").trim().toUpperCase();
	if (code in CURRENCY_META) return CURRENCY_META[code].decimals;
	if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
	if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
	return 2;
}
function getCurrencyScale(currency = "INR") {
	return 10 ** getCurrencyDecimals(currency);
}
function getMaxAmountMinor(currency = "INR") {
	return MAX_AMOUNT_MAJOR * getCurrencyScale(currency);
}
function formatMinorAsDecimalString(amountMinor, currency = "INR") {
	const decimals = getCurrencyDecimals(currency);
	const scale = 10 ** decimals;
	if (decimals === 0) return String(Math.round(amountMinor));
	return (amountMinor / scale).toFixed(decimals);
}
function isValidCurrencyCode(code) {
	const clean = code.trim().toUpperCase();
	return clean in CURRENCY_META || /^[A-Z]{3}$/.test(clean);
}
var CATEGORY_LABELS = {
	stay: "Stay & Lodging",
	food: "Food & Dining",
	transport: "Transport & Fuel",
	activities: "Activities & Entry",
	shopping: "Shopping & Supplies",
	other: "Other"
};
function formatMoney(amountMinor, currency) {
	const code = String(currency || "INR").trim().toUpperCase();
	const decimals = getCurrencyDecimals(code);
	const scale = 10 ** decimals;
	const meta = CURRENCY_META[code] || {
		symbol: `${code} `,
		label: code,
		decimals
	};
	const locale = code === "INR" ? "en-IN" : "en-US";
	const abs = Math.abs(amountMinor);
	const major = abs / scale;
	const isWhole = decimals === 0 || abs % scale === 0;
	const formatted = major.toLocaleString(locale, {
		minimumFractionDigits: isWhole ? 0 : decimals,
		maximumFractionDigits: decimals
	});
	return `${amountMinor < 0 ? "-" : ""}${meta.symbol}${formatted}`;
}
var DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
var DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))?)?$/;
function isValidCalendarDate(dateStr) {
	const match = String(dateStr || "").trim().match(DATE_ONLY_RE);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
	const d = new Date(Date.UTC(year, month - 1, day));
	return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}
/**
* Strictly validates real calendar dates (rejecting rollover dates such as 2026-02-30
* or 2025-02-29), valid 24-hour times (00:00..23:59:59), and optional ISO timezone
* offsets (Z or +/-HH:mm). Naive date/time inputs are evaluated in UTC wall-clock
* so comparisons never depend on the host machine's local timezone.
*/
function parseDateTimeInput(value) {
	const clean = String(value || "").trim();
	if (!clean) return null;
	const match = clean.match(DATE_TIME_RE);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const dateOnly = `${match[1]}-${match[2]}-${match[3]}`;
	if (!isValidCalendarDate(dateOnly)) return null;
	const hasTime = match[4] !== void 0;
	const hour = hasTime ? Number(match[4]) : 12;
	const minute = hasTime ? Number(match[5]) : 0;
	const second = match[6] !== void 0 ? Number(match[6]) : 0;
	if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
	let offsetMinutes = null;
	if (match[8]) {
		if (match[8] === "Z") offsetMinutes = 0;
		else {
			const sign = match[9] === "-" ? -1 : 1;
			const offH = Number(match[10]);
			const offM = Number(match[11]);
			if (offH > 14 || offM > 59 || offH === 14 && offM > 0) return null;
			offsetMinutes = sign * (offH * 60 + offM);
		}
	}
	const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);
	const utcMs = offsetMinutes !== null ? wallMs - offsetMinutes * 6e4 : wallMs;
	return {
		year,
		month,
		day,
		dateOnly,
		hasTime,
		hour,
		minute,
		second,
		offsetMinutes,
		utcMs
	};
}
function isValidDateTimeInput(value) {
	return parseDateTimeInput(value) !== null;
}
function normalizeDateTimeInput(value, defaultTime = "12:00") {
	const clean = String(value || "").trim();
	const parsed = parseDateTimeInput(clean);
	if (!parsed) return null;
	if (!parsed.hasTime) return `${parsed.dateOnly}T${defaultTime}`;
	return clean;
}
function parseDateToMs(value) {
	const parsed = parseDateTimeInput(value);
	return parsed ? parsed.utcMs : 0;
}
function compareDatePoints(a, b) {
	if (a.offsetMinutes !== null && b.offsetMinutes !== null) return Math.sign(a.utcMs - b.utcMs);
	if (!a.hasTime || !b.hasTime) {
		if (a.dateOnly < b.dateOnly) return -1;
		if (a.dateOnly > b.dateOnly) return 1;
		return 0;
	}
	return Math.sign(a.utcMs - b.utcMs);
}
/**
* Determines whether a member was active in the trip at the given expense timestamp.
* Late joiners are excluded from earlier expenses; early leavers are excluded from later expenses.
* Exact boundary timestamps (expense === joinedAt or expense === leftAt) are treated as eligible.
*/
function getMemberWindowStatus(member, expenseDate) {
	const expParsed = parseDateTimeInput(expenseDate);
	const joinParsed = parseDateTimeInput(member.joinedAt);
	if (!expParsed) return {
		eligible: false,
		reason: "Invalid expense date"
	};
	if (joinParsed) {
		if (compareDatePoints(expParsed, joinParsed) < 0) return {
			eligible: false,
			reason: `Joined ${expParsed.dateOnly === joinParsed.dateOnly && joinParsed.hasTime ? member.joinedAt.replace("T", " ") : joinParsed.dateOnly}`
		};
	}
	if (member.leftAt) {
		const leftParsed = parseDateTimeInput(member.leftAt);
		if (leftParsed) {
			if (compareDatePoints(expParsed, leftParsed) > 0) return {
				eligible: false,
				reason: `Left ${expParsed.dateOnly === leftParsed.dateOnly && leftParsed.hasTime ? member.leftAt.replace("T", " ") : leftParsed.dateOnly}`
			};
		}
	} else if (member.status === "left") return {
		eligible: false,
		reason: "Marked left / inactive"
	};
	return {
		eligible: true,
		reason: null
	};
}
/**
* Splits an integer amount in minor units across memberIds so that:
* sum(splits) === amountMinor ALWAYS holds with zero rounding loss.
*/
function computeEqualSplits(amountMinor, memberIds) {
	if (memberIds.length === 0) return [];
	const uniqueIds = Array.from(new Set(memberIds)).sort();
	const n = uniqueIds.length;
	const base = Math.floor(amountMinor / n);
	const remainder = amountMinor - base * n;
	return uniqueIds.map((memberId, index) => ({
		memberId,
		amountMinor: base + (index < remainder ? 1 : 0)
	}));
}
function computeTripAnalytics(members, expenses, tripStartDate, tripEndDate) {
	const paidMap = /* @__PURE__ */ new Map();
	const consumedMap = /* @__PURE__ */ new Map();
	const paidCountMap = /* @__PURE__ */ new Map();
	const partCountMap = /* @__PURE__ */ new Map();
	for (const m of members) {
		paidMap.set(m.id, 0);
		consumedMap.set(m.id, 0);
		paidCountMap.set(m.id, 0);
		partCountMap.set(m.id, 0);
	}
	let totalTripMinor = 0;
	const rawPairMap = /* @__PURE__ */ new Map();
	const categoryTotals = /* @__PURE__ */ new Map([
		["stay", {
			amount: 0,
			count: 0
		}],
		["food", {
			amount: 0,
			count: 0
		}],
		["transport", {
			amount: 0,
			count: 0
		}],
		["activities", {
			amount: 0,
			count: 0
		}],
		["shopping", {
			amount: 0,
			count: 0
		}],
		["other", {
			amount: 0,
			count: 0
		}]
	]);
	const dayTotals = /* @__PURE__ */ new Map();
	for (const exp of expenses) {
		totalTripMinor += exp.amountMinor;
		paidMap.set(exp.paidByMemberId, (paidMap.get(exp.paidByMemberId) || 0) + exp.amountMinor);
		paidCountMap.set(exp.paidByMemberId, (paidCountMap.get(exp.paidByMemberId) || 0) + 1);
		for (const sp of exp.splits) {
			consumedMap.set(sp.memberId, (consumedMap.get(sp.memberId) || 0) + sp.amountMinor);
			partCountMap.set(sp.memberId, (partCountMap.get(sp.memberId) || 0) + 1);
			if (sp.memberId !== exp.paidByMemberId && sp.amountMinor > 0) {
				const key = `${sp.memberId}->${exp.paidByMemberId}`;
				rawPairMap.set(key, (rawPairMap.get(key) || 0) + sp.amountMinor);
			}
		}
		const catEntry = categoryTotals.get(exp.category) || {
			amount: 0,
			count: 0
		};
		catEntry.amount += exp.amountMinor;
		catEntry.count += 1;
		categoryTotals.set(exp.category, catEntry);
		const parsedExp = parseDateTimeInput(exp.expenseDate);
		const dayKey = parsedExp ? parsedExp.dateOnly : exp.expenseDate.slice(0, 10);
		const dayEntry = dayTotals.get(dayKey) || {
			amount: 0,
			count: 0
		};
		dayEntry.amount += exp.amountMinor;
		dayEntry.count += 1;
		dayTotals.set(dayKey, dayEntry);
	}
	const memberSummaries = members.map((m) => {
		const totalPaidMinor = paidMap.get(m.id) || 0;
		const totalConsumedMinor = consumedMap.get(m.id) || 0;
		return {
			memberId: m.id,
			name: m.name,
			role: m.role,
			status: m.status,
			totalPaidMinor,
			totalConsumedMinor,
			netBalanceMinor: totalPaidMinor - totalConsumedMinor,
			expenseCountPaid: paidCountMap.get(m.id) || 0,
			expenseCountParticipated: partCountMap.get(m.id) || 0
		};
	});
	const simplifiedSettlements = simplifyDebts(memberSummaries);
	let rawPairwiseTransferCount = 0;
	const seenPairs = /* @__PURE__ */ new Set();
	for (const [key, amt] of rawPairMap.entries()) {
		if (amt <= 0) continue;
		const [a, b] = key.split("->");
		const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;
		if (seenPairs.has(pairKey)) continue;
		seenPairs.add(pairKey);
		if (amt !== (rawPairMap.get(`${b}->${a}`) || 0)) rawPairwiseTransferCount += 1;
	}
	const categoryBreakdown = Object.keys(CATEGORY_LABELS).map((cat) => {
		const item = categoryTotals.get(cat) || {
			amount: 0,
			count: 0
		};
		return {
			category: cat,
			label: CATEGORY_LABELS[cat],
			amountMinor: item.amount,
			percentage: totalTripMinor > 0 ? Math.round(item.amount / totalTripMinor * 1e3) / 10 : 0,
			count: item.count
		};
	});
	const allDates = new Set(dayTotals.keys());
	if (isValidCalendarDate(tripStartDate) && isValidCalendarDate(tripEndDate) && tripStartDate <= tripEndDate) {
		const cur = /* @__PURE__ */ new Date(`${tripStartDate}T12:00:00Z`);
		const end = /* @__PURE__ */ new Date(`${tripEndDate}T12:00:00Z`);
		let guard = 0;
		while (cur <= end && guard < 90) {
			allDates.add(cur.toISOString().slice(0, 10));
			cur.setUTCDate(cur.getUTCDate() + 1);
			guard += 1;
		}
	}
	const sortedDates = Array.from(allDates).sort();
	const baseStartDate = isValidCalendarDate(tripStartDate) ? tripStartDate : sortedDates[0] || "2026-01-01";
	const startMs = Date.parse(`${baseStartDate}T12:00:00Z`);
	const dayTrend = sortedDates.map((date) => {
		const dMs = Date.parse(`${date}T12:00:00Z`);
		const diffDays = Number.isFinite(dMs) && Number.isFinite(startMs) ? Math.round((dMs - startMs) / 864e5) + 1 : 1;
		const entry = dayTotals.get(date) || {
			amount: 0,
			count: 0
		};
		return {
			date,
			dayNumber: diffDays,
			amountMinor: entry.amount,
			count: entry.count
		};
	});
	const activeMemberCount = members.filter((m) => m.status === "active").length;
	const averagePerActiveMemberMinor = activeMemberCount > 0 ? Math.round(totalTripMinor / activeMemberCount) : 0;
	const averagePerMemberMinor = members.length > 0 ? Math.round(totalTripMinor / members.length) : 0;
	return {
		totalTripMinor,
		averagePerActiveMemberMinor,
		averagePerMemberMinor,
		activeMemberCount,
		memberSummaries,
		simplifiedSettlements,
		rawPairwiseTransferCount,
		categoryBreakdown,
		dayTrend
	};
}
function settleGroupGreedy(nodes) {
	const creditors = nodes.filter((n) => n.net > 0).map((n) => ({
		id: n.id,
		name: n.name,
		amount: n.net
	})).sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));
	const debtors = nodes.filter((n) => n.net < 0).map((n) => ({
		id: n.id,
		name: n.name,
		amount: -n.net
	})).sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));
	const transfers = [];
	let cIdx = 0;
	let dIdx = 0;
	while (cIdx < creditors.length && dIdx < debtors.length) {
		const c = creditors[cIdx];
		const d = debtors[dIdx];
		const amt = Math.min(c.amount, d.amount);
		if (amt > 0) {
			transfers.push({
				fromMemberId: d.id,
				fromName: d.name,
				toMemberId: c.id,
				toName: c.name,
				amountMinor: amt
			});
			c.amount -= amt;
			d.amount -= amt;
		}
		if (c.amount === 0) cIdx += 1;
		if (d.amount === 0) dIdx += 1;
	}
	return transfers;
}
/**
* Deterministic minimum-transfer debt simplification:
* 1. Exact opposite-balance pair matching (always optimal: every (+x, -x) pair forms
*    a minimal zero-sum subset of size 2 that settles in 1 transfer).
* 2. For up to EXACT_SETTLEMENT_MAX_PARTICIPANTS (14) remaining non-zero balances,
*    exact bitmask DP finds the maximum partition into disjoint non-empty zero-sum
*    subsets, yielding the provably minimum transfer count (k - maxSubsets).
*    For example, debtors [6, 4] and creditors [3, 3, 2, 2] partition into
*    {6 -> 3, 3} and {4 -> 2, 2} (4 transfers instead of greedy's 5).
* 3. For groups exceeding EXACT_SETTLEMENT_MAX_PARTICIPANTS after pair reduction,
*    falls back deterministically to largest-debtor to largest-creditor matching.
*
* Guarantees conservation of money, cancels circular debts, and produces stable output.
*/
function simplifyDebts(summaries) {
	const creditors = summaries.filter((s) => s.netBalanceMinor > 0).map((s) => ({
		id: s.memberId,
		name: s.name,
		amount: s.netBalanceMinor
	})).sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));
	const debtors = summaries.filter((s) => s.netBalanceMinor < 0).map((s) => ({
		id: s.memberId,
		name: s.name,
		amount: -s.netBalanceMinor
	})).sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));
	const transfers = [];
	for (const d of debtors) {
		if (d.amount === 0) continue;
		const exactCreditor = creditors.find((c) => c.amount === d.amount && c.amount > 0);
		if (exactCreditor) {
			transfers.push({
				fromMemberId: d.id,
				fromName: d.name,
				toMemberId: exactCreditor.id,
				toName: exactCreditor.name,
				amountMinor: d.amount
			});
			d.amount = 0;
			exactCreditor.amount = 0;
		}
	}
	const remaining = [...debtors.filter((d) => d.amount > 0).map((d) => ({
		id: d.id,
		name: d.name,
		net: -d.amount
	})), ...creditors.filter((c) => c.amount > 0).map((c) => ({
		id: c.id,
		name: c.name,
		net: c.amount
	}))].sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.id.localeCompare(b.id));
	const m = remaining.length;
	if (m === 0) return transfers;
	if (remaining.reduce((acc, node) => acc + node.net, 0) === 0 && m <= 14) {
		const totalMasks = 1 << m;
		const subsetSum = new Float64Array(totalMasks);
		for (let mask = 1; mask < totalMasks; mask += 1) {
			const lsb = mask & -mask;
			const bitIndex = Math.clz32(lsb) ^ 31;
			subsetSum[mask] = subsetSum[mask ^ lsb] + remaining[bitIndex].net;
		}
		const dp = new Int32Array(totalMasks);
		const choice = new Int32Array(totalMasks);
		for (let mask = 1; mask < totalMasks; mask += 1) {
			if (subsetSum[mask] !== 0) continue;
			dp[mask] = 1;
			choice[mask] = mask;
			const lsb = mask & -mask;
			for (let sub = mask - 1 & mask; sub > 0; sub = sub - 1 & mask) {
				if ((sub & lsb) === 0) continue;
				if (subsetSum[sub] !== 0) continue;
				const candidate = dp[sub] + dp[mask ^ sub];
				if (candidate > dp[mask]) {
					dp[mask] = candidate;
					choice[mask] = sub;
				}
			}
		}
		const groupMasks = [];
		const decompose = (mask) => {
			if (mask === 0) return;
			const split = choice[mask];
			if (split === 0 || split === mask) {
				groupMasks.push(mask);
				return;
			}
			decompose(split);
			decompose(mask ^ split);
		};
		decompose(totalMasks - 1);
		for (const gMask of groupMasks) {
			const groupNodes = [];
			for (let i = 0; i < m; i += 1) if ((gMask & 1 << i) !== 0) groupNodes.push(remaining[i]);
			transfers.push(...settleGroupGreedy(groupNodes));
		}
		return transfers.sort((a, b) => b.amountMinor - a.amountMinor || a.fromMemberId.localeCompare(b.fromMemberId) || a.toMemberId.localeCompare(b.toMemberId));
	}
	transfers.push(...settleGroupGreedy(remaining));
	return transfers.sort((a, b) => b.amountMinor - a.amountMinor || a.fromMemberId.localeCompare(b.fromMemberId) || a.toMemberId.localeCompare(b.toMemberId));
}
// server/db.ts
function resolvePostgresConnectionString() {
	const directCandidates = [
		process.env.DATABASE_URL,
		process.env.POSTGRES_URL,
		process.env.POSTGRES_PRISMA_URL,
		process.env.DATABASE_URL_UNPOOLED,
		process.env.POSTGRES_URL_NON_POOLING,
		process.env.NEON_DATABASE_URL
	];
	for (const val of directCandidates) {
		const trimmed = String(val || "").trim();
		if (/^postgres(ql)?:\/\//i.test(trimmed)) return trimmed;
	}
	for (const [key, val] of Object.entries(process.env)) if (/(^|_)(DATABASE_URL|POSTGRES_URL|POSTGRES_PRISMA_URL)$/i.test(key)) {
		const trimmed = String(val || "").trim();
		if (/^postgres(ql)?:\/\//i.test(trimmed)) return trimmed;
	}
	return "";
}
var POSTGRES_CONNECTION_STRING = resolvePostgresConnectionString();
var IS_POSTGRES = /^postgres(ql)?:\/\//i.test(POSTGRES_CONNECTION_STRING);
var IS_VERCEL = process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
var sqliteDb = null;
var pgPool = null;
var storageMode = IS_POSTGRES ? "postgres" : IS_VERCEL && !process.env.TRIPSPLIT_DB_PATH ? "sqlite-ephemeral" : "sqlite-disk";
var pgTxStorage = new AsyncLocalStorage();
var sqliteTxStorage = new AsyncLocalStorage();
var sqliteTxChain = Promise.resolve();
var initPromise = null;
function getStorageMode() {
	return storageMode;
}
/**
* Converts SQLite-style `?` positional parameters to PostgreSQL `$1, $2, ...`
* while ignoring `?` characters inside single-quoted string literals.
*/
function convertSqlitePlaceholdersToPg(sql) {
	let out = "";
	let paramIndex = 0;
	let inSingleQuote = false;
	for (let i = 0; i < sql.length; i += 1) {
		const ch = sql[i];
		if (ch === "'") {
			out += ch;
			if (inSingleQuote && sql[i + 1] === "'") {
				out += "'";
				i += 1;
			} else inSingleQuote = !inSingleQuote;
			continue;
		}
		if (!inSingleQuote && ch === "?") {
			paramIndex += 1;
			out += `$${paramIndex}`;
			continue;
		}
		out += ch;
	}
	return out;
}
function normalizeSqlParams(params) {
	return params.map((p) => {
		if (p === void 0 || p === null) return null;
		if (typeof p === "boolean") return p ? 1 : 0;
		if (typeof p === "string" || typeof p === "number" || typeof p === "bigint" || p instanceof Uint8Array) return p;
		return String(p);
	});
}
function shouldUsePgSsl(connectionString) {
	try {
		const parsed = new URL(connectionString);
		const sslMode = (parsed.searchParams.get("sslmode") || "").toLowerCase();
		if (sslMode === "disable") return false;
		const host = parsed.hostname.toLowerCase();
		if (host === "localhost" || host === "127.0.0.1" || host === "::1") return sslMode === "require" || sslMode === "verify-full" ? { rejectUnauthorized: false } : false;
		return { rejectUnauthorized: false };
	} catch {
		return { rejectUnauthorized: false };
	}
}
async function initBackend() {
	if (IS_POSTGRES) {
		const pgMod = await import("pg");
		const pgTypes = pgMod.types || pgMod.default?.types;
		if (pgTypes && typeof pgTypes.setTypeParser === "function") pgTypes.setTypeParser(20, (val) => Number(val));
		pgPool = new (pgMod.Pool || (pgMod.default?.Pool))({
			connectionString: POSTGRES_CONNECTION_STRING,
			ssl: shouldUsePgSsl(POSTGRES_CONNECTION_STRING),
			max: IS_VERCEL ? 5 : 10,
			idleTimeoutMillis: 2e4,
			connectionTimeoutMillis: 8e3
		});
		storageMode = "postgres";
		await createPostgresSchema(pgPool);
	} else {
		const { DatabaseSync } = await import("node:sqlite");
		const defaultDir = IS_VERCEL ? "/tmp" : path.resolve(process.cwd(), "data");
		const dbPath = process.env.TRIPSPLIT_DB_PATH ? path.resolve(process.env.TRIPSPLIT_DB_PATH) : path.join(defaultDir, "tripsplit.db");
		const dbDir = path.dirname(dbPath);
		if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
		sqliteDb = new DatabaseSync(dbPath);
		storageMode = IS_VERCEL && !process.env.TRIPSPLIT_DB_PATH ? "sqlite-ephemeral" : "sqlite-disk";
		createSqliteSchema(sqliteDb);
	}
	await seedDemoTripIfEmpty();
	await ensureDemoContactsBackfilled();
}
function ensureDbReady() {
	if (!initPromise) initPromise = initBackend().catch((err) => {
		initPromise = null;
		throw err;
	});
	return initPromise;
}
function createSqliteSchema(db) {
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
	const memberCols = db.prepare(`PRAGMA table_info(members)`).all();
	const memberColNames = new Set(memberCols.map((c) => c.name));
	if (!memberColNames.has("email")) db.exec(`ALTER TABLE members ADD COLUMN email TEXT NOT NULL DEFAULT ''`);
	if (!memberColNames.has("phone")) db.exec(`ALTER TABLE members ADD COLUMN phone TEXT NOT NULL DEFAULT ''`);
	if (!memberColNames.has("contact_note")) db.exec(`ALTER TABLE members ADD COLUMN contact_note TEXT NOT NULL DEFAULT ''`);
	if (!memberColNames.has("upi_id")) db.exec(`ALTER TABLE members ADD COLUMN upi_id TEXT NOT NULL DEFAULT ''`);
	if (!memberColNames.has("upi_qr")) db.exec(`ALTER TABLE members ADD COLUMN upi_qr TEXT NOT NULL DEFAULT ''`);
	const expenseCols = db.prepare(`PRAGMA table_info(expenses)`).all();
	const expenseColNames = new Set(expenseCols.map((c) => c.name));
	if (!expenseColNames.has("client_request_id")) db.exec(`ALTER TABLE expenses ADD COLUMN client_request_id TEXT`);
	if (!expenseColNames.has("description")) db.exec(`ALTER TABLE expenses ADD COLUMN description TEXT NOT NULL DEFAULT ''`);
	db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_trip_client_req ON expenses(trip_id, client_request_id) WHERE client_request_id IS NOT NULL`);
	const notificationCols = db.prepare(`PRAGMA table_info(trip_notifications)`).all();
	if (!new Set(notificationCols.map((c) => c.name)).has("sender_member_id")) db.exec(`ALTER TABLE trip_notifications ADD COLUMN sender_member_id TEXT NOT NULL DEFAULT ''`);
}
async function createPostgresSchema(pool) {
	for (const stmt of [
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
		`ALTER TABLE trip_notifications ADD COLUMN IF NOT EXISTS sender_member_id TEXT NOT NULL DEFAULT ''`
	]) await pool.query(stmt);
}
async function dbQueryOne(sql, params = []) {
	const safeParams = normalizeSqlParams(params);
	if (IS_POSTGRES) {
		const client = pgTxStorage.getStore() || pgPool;
		if (!client) throw new Error("PostgreSQL database is not initialized.");
		const pgSql = convertSqlitePlaceholdersToPg(sql);
		return (await client.query(pgSql, safeParams)).rows[0] ?? void 0;
	}
	if (!sqliteDb) throw new Error("SQLite database is not initialized.");
	return sqliteDb.prepare(sql).get(...safeParams);
}
async function dbQueryAll(sql, params = []) {
	const safeParams = normalizeSqlParams(params);
	if (IS_POSTGRES) {
		const client = pgTxStorage.getStore() || pgPool;
		if (!client) throw new Error("PostgreSQL database is not initialized.");
		const pgSql = convertSqlitePlaceholdersToPg(sql);
		return (await client.query(pgSql, safeParams)).rows;
	}
	if (!sqliteDb) throw new Error("SQLite database is not initialized.");
	return sqliteDb.prepare(sql).all(...safeParams);
}
async function dbExecute(sql, params = []) {
	const safeParams = normalizeSqlParams(params);
	if (IS_POSTGRES) {
		const client = pgTxStorage.getStore() || pgPool;
		if (!client) throw new Error("PostgreSQL database is not initialized.");
		const pgSql = convertSqlitePlaceholdersToPg(sql);
		await client.query(pgSql, safeParams);
		return;
	}
	if (!sqliteDb) throw new Error("SQLite database is not initialized.");
	sqliteDb.prepare(sql).run(...safeParams);
}
async function runInTransaction(fn) {
	if (IS_POSTGRES) {
		if (pgTxStorage.getStore()) return fn();
		if (!pgPool) throw new Error("PostgreSQL pool is not initialized.");
		const client = await pgPool.connect();
		try {
			await client.query("BEGIN");
			const result = await pgTxStorage.run(client, fn);
			await client.query("COMMIT");
			return result;
		} catch (err) {
			try {
				await client.query("ROLLBACK");
			} catch {}
			throw err;
		} finally {
			client.release();
		}
	}
	if (sqliteTxStorage.getStore()) return fn();
	let releaseQueue;
	const previous = sqliteTxChain;
	sqliteTxChain = new Promise((resolve) => {
		releaseQueue = resolve;
	});
	await previous;
	try {
		if (!sqliteDb) throw new Error("SQLite database is not initialized.");
		sqliteDb.exec("BEGIN IMMEDIATE");
		try {
			const result = await sqliteTxStorage.run(true, fn);
			sqliteDb.exec("COMMIT");
			return result;
		} catch (err) {
			try {
				sqliteDb.exec("ROLLBACK");
			} catch {}
			throw err;
		}
	} finally {
		releaseQueue();
	}
}
function newId(prefix) {
	return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}
function normalizeDestinationKey(raw) {
	return String(raw || "").trim().toLowerCase().replace(/\s+/g, " ");
}
async function getCachedDestinationImage(destination) {
	const key = normalizeDestinationKey(destination);
	if (!key) return null;
	const row = await dbQueryOne(`SELECT destination_key, destination_label, image_url, alt_text, source, attribution, fetched_at
     FROM destination_image_cache WHERE destination_key = ?`, [key]);
	if (!row) return null;
	return {
		destinationKey: String(row.destination_key),
		destinationLabel: String(row.destination_label),
		imageUrl: String(row.image_url),
		altText: String(row.alt_text),
		source: String(row.source),
		attribution: String(row.attribution),
		fetchedAt: String(row.fetched_at)
	};
}
async function setCachedDestinationImage(entry) {
	const key = normalizeDestinationKey(entry.destination);
	if (!key) return;
	await dbExecute(`INSERT INTO destination_image_cache (destination_key, destination_label, image_url, alt_text, source, attribution, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(destination_key) DO UPDATE SET
       destination_label = excluded.destination_label,
       image_url = excluded.image_url,
       alt_text = excluded.alt_text,
       source = excluded.source,
       attribution = excluded.attribution,
       fetched_at = excluded.fetched_at`, [
		key,
		entry.destination.trim(),
		entry.imageUrl,
		entry.altText,
		entry.source,
		entry.attribution,
		(/* @__PURE__ */ new Date()).toISOString()
	]);
}
async function getCachedStopGuide(cacheKey) {
	const row = await dbQueryOne(`SELECT payload_json, fetched_at FROM stop_guide_cache WHERE cache_key = ?`, [cacheKey]);
	if (!row) return null;
	return {
		payloadJson: String(row.payload_json),
		fetchedAt: String(row.fetched_at)
	};
}
async function setCachedStopGuide(cacheKey, payloadJson) {
	await dbExecute(`INSERT INTO stop_guide_cache (cache_key, payload_json, fetched_at)
     VALUES (?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       payload_json = excluded.payload_json,
       fetched_at = excluded.fetched_at`, [
		cacheKey,
		payloadJson,
		(/* @__PURE__ */ new Date()).toISOString()
	]);
}
async function logAudit(tripId, actorName, action, details) {
	await dbExecute(`INSERT INTO audit_log (id, trip_id, actor_name, action, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`, [
		newId("aud"),
		tripId,
		actorName,
		action,
		details,
		(/* @__PURE__ */ new Date()).toISOString()
	]);
}
async function getTripByIdOrCode(idOrCode) {
	const cleaned = String(idOrCode || "").trim();
	if (!cleaned) return null;
	const row = await dbQueryOne(`SELECT id, join_code, name, origin, destination, start_date, end_date, currency, status, version, created_at, closed_at
     FROM trips WHERE id = ? OR UPPER(join_code) = UPPER(?)`, [cleaned, cleaned]);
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
		status: String(row.status),
		version: Number(row.version),
		createdAt: String(row.created_at),
		closedAt: row.closed_at ? String(row.closed_at) : null
	};
}
async function getFullTripData(idOrCode) {
	const trip = await getTripByIdOrCode(idOrCode);
	if (!trip) return null;
	const [memberRows, stopRows, expenseRows, splitRowsAll, auditRows, settlementRows, messageRows, pollRows] = await Promise.all([
		dbQueryAll(`SELECT id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note
         FROM members WHERE trip_id = ? ORDER BY joined_at ASC, id ASC`, [trip.id]),
		dbQueryAll(`SELECT id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next
         FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]),
		dbQueryAll(`SELECT id, trip_id, title, description, amount_minor, category, expense_date, is_fixed_advance, paid_by_member_id, split_type, included_override_ids, created_by_member_id, created_at, updated_at
         FROM expenses WHERE trip_id = ? ORDER BY expense_date ASC, created_at ASC`, [trip.id]),
		dbQueryAll(`SELECT es.expense_id, es.member_id, es.amount_minor
         FROM expense_splits es
         JOIN expenses e ON e.id = es.expense_id
         WHERE e.trip_id = ?
         ORDER BY es.member_id ASC`, [trip.id]),
		dbQueryAll(`SELECT id, trip_id, actor_name, action, details, created_at
         FROM audit_log WHERE trip_id = ? ORDER BY created_at DESC LIMIT 40`, [trip.id]),
		dbQueryAll(`SELECT id, trip_id, from_member_id, to_member_id, amount_minor, marked_paid_at
         FROM settlement_records WHERE trip_id = ? ORDER BY marked_paid_at DESC`, [trip.id]),
		dbQueryAll(`SELECT id, trip_id, sender_member_id, recipient_member_id, body, created_at
         FROM trip_messages WHERE trip_id = ? ORDER BY created_at DESC LIMIT 60`, [trip.id]),
		dbQueryAll(`SELECT id, trip_id, question, stop_name, allow_multiple, status, created_by_member_id, created_at
         FROM trip_polls WHERE trip_id = ? ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC`, [trip.id])
	]);
	const members = memberRows.map((r) => ({
		id: String(r.id),
		tripId: String(r.trip_id),
		name: String(r.name),
		role: String(r.role),
		status: String(r.status),
		joinedAt: String(r.joined_at),
		leftAt: r.left_at ? String(r.left_at) : null,
		email: String(r.email || ""),
		phone: String(r.phone || ""),
		upiId: String(r.upi_id || ""),
		upiQr: String(r.upi_qr || ""),
		contactNote: String(r.contact_note || "")
	}));
	const stops = stopRows.map((r) => ({
		id: String(r.id),
		tripId: String(r.trip_id),
		position: Number(r.position),
		name: String(r.name),
		stopType: String(r.stop_type),
		arrivalAt: r.arrival_at ? String(r.arrival_at) : null,
		departureAt: r.departure_at ? String(r.departure_at) : null,
		durationLabel: String(r.duration_label || ""),
		notes: String(r.notes || ""),
		travelModeToNext: r.travel_mode_to_next ? String(r.travel_mode_to_next) : null
	}));
	const splitsByExpenseId = /* @__PURE__ */ new Map();
	for (const s of splitRowsAll) {
		const expId = String(s.expense_id);
		const list = splitsByExpenseId.get(expId) || [];
		list.push({
			memberId: String(s.member_id),
			amountMinor: Number(s.amount_minor)
		});
		splitsByExpenseId.set(expId, list);
	}
	const expenses = expenseRows.map((r) => {
		const expId = String(r.id);
		let overrideIds = [];
		try {
			overrideIds = JSON.parse(String(r.included_override_ids || "[]"));
		} catch {
			overrideIds = [];
		}
		return {
			id: expId,
			tripId: String(r.trip_id),
			title: String(r.title),
			description: String(r.description || ""),
			amountMinor: Number(r.amount_minor),
			category: String(r.category),
			expenseDate: String(r.expense_date),
			isFixedAdvance: Boolean(Number(r.is_fixed_advance)),
			paidByMemberId: String(r.paid_by_member_id),
			splitType: String(r.split_type),
			includedOverrideIds: Array.isArray(overrideIds) ? overrideIds : [],
			splits: splitsByExpenseId.get(expId) || [],
			createdByMemberId: String(r.created_by_member_id),
			createdAt: String(r.created_at),
			updatedAt: String(r.updated_at)
		};
	});
	const auditLog = auditRows.map((r) => ({
		id: String(r.id),
		tripId: String(r.trip_id),
		actorName: String(r.actor_name),
		action: String(r.action),
		details: String(r.details),
		createdAt: String(r.created_at)
	}));
	const settlementRecords = settlementRows.map((r) => ({
		id: String(r.id),
		tripId: String(r.trip_id),
		fromMemberId: String(r.from_member_id),
		toMemberId: String(r.to_member_id),
		amountMinor: Number(r.amount_minor),
		markedPaidAt: String(r.marked_paid_at)
	}));
	const memberNameById = new Map(members.map((m) => [m.id, m.name]));
	const messages = messageRows.map((r) => {
		const senderId = String(r.sender_member_id);
		const recipientId = r.recipient_member_id ? String(r.recipient_member_id) : null;
		return {
			id: String(r.id),
			tripId: String(r.trip_id),
			senderMemberId: senderId,
			senderName: memberNameById.get(senderId) || "Trip Member",
			recipientMemberId: recipientId,
			recipientName: recipientId ? memberNameById.get(recipientId) || "Trip Member" : null,
			body: String(r.body),
			createdAt: String(r.created_at)
		};
	});
	const [allOptionRows, allVoteRows] = pollRows.length > 0 ? await Promise.all([dbQueryAll(`SELECT po.id, po.poll_id, po.position, po.label
             FROM trip_poll_options po
             JOIN trip_polls p ON p.id = po.poll_id
             WHERE p.trip_id = ?
             ORDER BY po.position ASC`, [trip.id]), dbQueryAll(`SELECT pv.poll_id, pv.option_id, pv.member_id
             FROM trip_poll_votes pv
             JOIN trip_polls p ON p.id = pv.poll_id
             WHERE p.trip_id = ?
             ORDER BY pv.created_at ASC`, [trip.id])]) : [[], []];
	const votersByOption = /* @__PURE__ */ new Map();
	for (const v of allVoteRows) {
		const list = votersByOption.get(v.option_id) || [];
		list.push(v.member_id);
		votersByOption.set(v.option_id, list);
	}
	const optionsByPoll = /* @__PURE__ */ new Map();
	for (const opt of allOptionRows) {
		const pollId = String(opt.poll_id);
		const optId = String(opt.id);
		const list = optionsByPoll.get(pollId) || [];
		list.push({
			id: optId,
			pollId,
			position: Number(opt.position),
			label: String(opt.label),
			voterMemberIds: votersByOption.get(optId) || []
		});
		optionsByPoll.set(pollId, list);
	}
	return {
		trip,
		members,
		stops,
		expenses,
		auditLog,
		settlementRecords,
		messages,
		polls: pollRows.map((pr) => {
			const pollId = String(pr.id);
			const createdById = String(pr.created_by_member_id);
			return {
				id: pollId,
				tripId: String(pr.trip_id),
				question: String(pr.question),
				stopName: String(pr.stop_name || ""),
				allowMultiple: Boolean(Number(pr.allow_multiple)),
				status: String(pr.status) === "closed" ? "closed" : "open",
				createdByMemberId: createdById,
				createdByName: memberNameById.get(createdById) || "Trip Member",
				createdAt: String(pr.created_at),
				options: optionsByPoll.get(pollId) || []
			};
		}),
		notifications: []
	};
}
async function getNotificationsForMember(tripId, memberId) {
	return (await dbQueryAll(`SELECT n.id, n.trip_id, t.name AS trip_name, t.join_code AS trip_join_code,
            n.recipient_member_id, n.sender_member_id, n.sender_name,
            n.amount_minor, n.currency, n.message, n.is_read, n.created_at
     FROM trip_notifications n
     JOIN trips t ON t.id = n.trip_id
     WHERE n.trip_id = ? AND n.recipient_member_id = ?
     ORDER BY n.created_at DESC`, [tripId, memberId])).map((r) => ({
		id: String(r.id),
		tripId: String(r.trip_id),
		tripName: String(r.trip_name || ""),
		tripJoinCode: String(r.trip_join_code || ""),
		recipientMemberId: String(r.recipient_member_id),
		senderMemberId: String(r.sender_member_id || ""),
		senderName: String(r.sender_name),
		amountMinor: Number(r.amount_minor),
		currency: String(r.currency),
		message: String(r.message),
		isRead: Boolean(Number(r.is_read)),
		createdAt: String(r.created_at)
	}));
}
async function listTripSummaries() {
	const rows = await dbQueryAll(`SELECT t.id, t.join_code, t.name, t.origin, t.destination, t.start_date, t.end_date, t.currency, t.status,
            (SELECT COUNT(*) FROM members m WHERE m.trip_id = t.id) AS member_count,
            (SELECT COUNT(*) FROM stops s WHERE s.trip_id = t.id) AS stop_count,
            (SELECT COALESCE(SUM(e.amount_minor), 0) FROM expenses e WHERE e.trip_id = t.id) AS total_minor
     FROM trips t
     ORDER BY CASE WHEN t.join_code = 'RAJ-2026' THEN 0 ELSE 1 END, t.created_at DESC`);
	return Promise.all(rows.map(async (r) => {
		const tripId = String(r.id);
		const [full, cachedImage] = await Promise.all([getFullTripData(tripId), getCachedDestinationImage(String(r.destination))]);
		let pendingTransferCount = 0;
		let totalTransferCount = 0;
		let pendingTransferMinor = 0;
		if (full) {
			const analytics = computeTripAnalytics(full.members, full.expenses, full.trip.startDate, full.trip.endDate);
			totalTransferCount = analytics.simplifiedSettlements.length;
			for (const tr of analytics.simplifiedSettlements) if (!full.settlementRecords.some((sr) => sr.fromMemberId === tr.fromMemberId && sr.toMemberId === tr.toMemberId && sr.amountMinor === tr.amountMinor)) {
				pendingTransferCount += 1;
				pendingTransferMinor += tr.amountMinor;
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
			status: String(r.status),
			memberCount: Number(r.member_count),
			memberNames: full ? full.members.map((m) => m.name) : [],
			stopCount: Number(r.stop_count),
			totalMinor: Number(r.total_minor),
			pendingTransferCount,
			totalTransferCount,
			pendingTransferMinor,
			...cachedImage && cachedImage.imageUrl ? {
				coverImageUrl: cachedImage.imageUrl,
				coverImageAlt: cachedImage.altText,
				coverImageAttribution: cachedImage.attribution
			} : {}
		};
	}));
}
async function normalizeStopPositions(tripId) {
	const rows = await dbQueryAll(`SELECT id, travel_mode_to_next FROM stops WHERE trip_id = ? ORDER BY position ASC, id ASC`, [tripId]);
	for (let idx = 0; idx < rows.length; idx += 1) {
		const row = rows[idx];
		const isFirst = idx === 0;
		const isLast = idx === rows.length - 1;
		const stopType = isFirst ? "origin" : isLast ? "destination" : "intermediate";
		const mode = isLast ? null : row.travel_mode_to_next || "car_cab";
		await dbExecute(`UPDATE stops SET position = ?, stop_type = ?, travel_mode_to_next = ? WHERE id = ?`, [
			idx,
			stopType,
			mode,
			row.id
		]);
	}
}
async function seedDemoTripIfEmpty() {
	const existing = await dbQueryOne(`SELECT COUNT(*) AS cnt FROM trips`);
	if (Number(existing?.cnt || 0) > 0) return;
	await runInTransaction(async () => {
		const insideCheck = await dbQueryOne(`SELECT COUNT(*) AS cnt FROM trips`);
		if (Number(insideCheck?.cnt || 0) > 0) return;
		const tripId = "trip_raj_demo";
		await dbExecute(`INSERT INTO trips (id, join_code, name, origin, destination, start_date, end_date, currency, status, version, created_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, NULL)`, [
			tripId,
			"RAJ-2026",
			"Rajasthan Trip",
			"Delhi",
			"Udaipur",
			"2026-12-01",
			"2026-12-06",
			"INR",
			"2026-12-01T08:00:00.000Z"
		]);
		const amanId = "mem_aman";
		const riyaId = "mem_riya";
		const karanId = "mem_karan";
		const nehaId = "mem_neha";
		const insertMemberSql = `INSERT INTO members (id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note)
      VALUES (?, ?, ?, ?, 'active', ?, NULL, ?, ?, ?, '', ?)`;
		await dbExecute(insertMemberSql, [
			amanId,
			tripId,
			"Aman",
			"admin",
			"2026-12-01T08:00",
			"aman@rajtrip.example",
			"+91 98200 00101",
			"aman@upi.example",
			"Trip coordinator"
		]);
		await dbExecute(insertMemberSql, [
			riyaId,
			tripId,
			"Riya",
			"member",
			"2026-12-01T08:15",
			"riya@rajtrip.example",
			"+91 98200 00102",
			"",
			"Prefers email or group board for receipts"
		]);
		await dbExecute(insertMemberSql, [
			karanId,
			tripId,
			"Karan",
			"member",
			"2026-12-01T08:30",
			"karan@rajtrip.example",
			"+91 98200 00103",
			"karan@upi.example",
			"Handles cab coordination"
		]);
		await dbExecute(insertMemberSql, [
			nehaId,
			tripId,
			"Neha",
			"member",
			"2026-12-04T09:00",
			"neha@rajtrip.example",
			"+91 98200 00104",
			"",
			"Joined at Pushkar on Day 4 morning"
		]);
		const insertStopSql = `INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
		await dbExecute(insertStopSql, [
			"stp_delhi",
			tripId,
			0,
			"Delhi",
			"origin",
			null,
			"2026-12-01T06:30",
			"Departure Hub",
			"Morning Shatabdi Express from New Delhi Railway Station.",
			"train"
		]);
		await dbExecute(insertStopSql, [
			"stp_jaipur",
			tripId,
			1,
			"Jaipur",
			"intermediate",
			"2026-12-01T11:30",
			"2026-12-03T09:00",
			"2 nights",
			"Amber Fort, Hawa Mahal, and Johari Bazaar heritage stay.",
			"car_cab"
		]);
		await dbExecute(insertStopSql, [
			"stp_ajmer",
			tripId,
			2,
			"Ajmer",
			"intermediate",
			"2026-12-03T11:30",
			"2026-12-03T15:30",
			"4 hours",
			"Inserted mid-trip on Day 3 between Jaipur and Pushkar.",
			"car_cab"
		]);
		await dbExecute(insertStopSql, [
			"stp_pushkar",
			tripId,
			3,
			"Pushkar",
			"intermediate",
			"2026-12-03T16:15",
			"2026-12-05T08:30",
			"2 nights",
			"Pushkar Lake ghats; Neha joins on Day 4 morning.",
			"bus"
		]);
		await dbExecute(insertStopSql, [
			"stp_udaipur",
			tripId,
			4,
			"Udaipur",
			"destination",
			"2026-12-05T15:00",
			"2026-12-06T19:00",
			"1 night",
			"Lake Pichola boat ride and City Palace before return.",
			null
		]);
		const seedExp = async (id, title, amountMinor, category, expenseDate, isFixedAdvance, paidByMemberId, participantIds) => {
			await dbExecute(`INSERT INTO expenses (id, trip_id, title, amount_minor, category, expense_date, is_fixed_advance, paid_by_member_id, split_type, included_override_ids, created_by_member_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
				id,
				tripId,
				title,
				amountMinor,
				category,
				expenseDate,
				isFixedAdvance ? 1 : 0,
				paidByMemberId,
				"equal",
				"[]",
				paidByMemberId,
				expenseDate,
				expenseDate
			]);
			const splits = computeEqualSplits(amountMinor, participantIds);
			for (const sp of splits) await dbExecute(`INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`, [
				newId("spl"),
				id,
				sp.memberId,
				sp.amountMinor
			]);
		};
		await seedExp("exp_hotel", "Jaipur Hotel Booking (Pre-booked)", 9e5, "stay", "2026-12-01T12:00", true, amanId, [
			amanId,
			riyaId,
			karanId
		]);
		await seedExp("exp_dinner", "Jaipur Heritage Dinner", 24e4, "food", "2026-12-02T20:30", false, riyaId, [
			amanId,
			riyaId,
			karanId
		]);
		await seedExp("exp_ajmer", "Ajmer Stopover Lunch & Snacks", 1e5, "food", "2026-12-03T13:30", false, karanId, [
			amanId,
			riyaId,
			karanId
		]);
		await seedExp("exp_scooter", "Pushkar Scooter Rental", 12e4, "transport", "2026-12-04T11:00", false, karanId, [
			amanId,
			riyaId,
			karanId,
			nehaId
		]);
		await seedExp("exp_udaipur", "Lake Pichola Boat & City Palace", 2e5, "activities", "2026-12-05T16:30", false, amanId, [
			amanId,
			riyaId,
			karanId,
			nehaId
		]);
		await logAudit(tripId, "Aman", "Trip created", "Created Rajasthan Trip (Delhi to Udaipur, INR)");
		await logAudit(tripId, "Aman", "Stop inserted", "Added Ajmer between Jaipur and Pushkar");
		await logAudit(tripId, "Neha", "Member joined", "Joined ongoing trip on Day 4 (2026-12-04 09:00)");
		await logAudit(tripId, "Karan", "Expense added", "Pushkar Scooter Rental split among 4 active members");
		const insertMessageSql = `INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`;
		await dbExecute(insertMessageSql, [
			"msg_demo_1",
			tripId,
			amanId,
			null,
			"Morning everyone! Shatabdi departs 06:30 sharp from New Delhi station. Reach Coach C4 by 06:10.",
			"2026-12-01T05:50:00.000Z"
		]);
		await dbExecute(insertMessageSql, [
			"msg_demo_2",
			tripId,
			riyaId,
			amanId,
			"Added the Jaipur heritage dinner receipt. Let us settle once Udaipur boating is logged.",
			"2026-12-04T19:15:00.000Z"
		]);
		await seedDemoPollsForTrip(tripId);
	});
}
async function seedDemoPollsForTrip(tripId) {
	const existingPolls = await dbQueryOne(`SELECT COUNT(*) AS cnt FROM trip_polls WHERE trip_id = ?`, [tripId]);
	if (Number(existingPolls?.cnt || 0) > 0) return;
	const memberRows = await dbQueryAll(`SELECT id FROM members WHERE trip_id = ?`, [tripId]);
	const memberIds = new Set(memberRows.map((r) => r.id));
	if (!memberIds.has("mem_aman")) return;
	const insertPollSql = `INSERT INTO trip_polls (id, trip_id, question, stop_name, allow_multiple, status, created_by_member_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`;
	const insertOptionSql = `INSERT INTO trip_poll_options (id, poll_id, position, label) VALUES (?, ?, ?, ?)`;
	const insertVoteSql = `INSERT INTO trip_poll_votes (id, poll_id, option_id, member_id, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(option_id, member_id) DO NOTHING`;
	const poll1Id = "poll_demo_sunset";
	await dbExecute(insertPollSql, [
		poll1Id,
		tripId,
		"Which sunset activity should we book in Jaipur & Pushkar?",
		"Jaipur",
		0,
		"mem_aman",
		"2026-12-02T14:30:00.000Z"
	]);
	await dbExecute(insertOptionSql, [
		"popt_nahargarh",
		poll1Id,
		0,
		"Nahargarh Fort Sunset & Rooftop Chai"
	]);
	await dbExecute(insertOptionSql, [
		"popt_balloon",
		poll1Id,
		1,
		"Hot Air Balloon Ride over Amber"
	]);
	await dbExecute(insertOptionSql, [
		"popt_camel",
		poll1Id,
		2,
		"Pushkar Camel Safari & Desert Camp"
	]);
	await dbExecute(insertOptionSql, [
		"popt_chokhi",
		poll1Id,
		3,
		"Chokhi Dhani Folk Dinner & Village Walk"
	]);
	const castIfMember = async (id, pollId, optionId, memberId, at) => {
		if (memberIds.has(memberId)) await dbExecute(insertVoteSql, [
			id,
			pollId,
			optionId,
			memberId,
			at
		]);
	};
	await castIfMember("pvot_1", poll1Id, "popt_nahargarh", "mem_aman", "2026-12-02T14:35:00.000Z");
	await castIfMember("pvot_2", poll1Id, "popt_nahargarh", "mem_riya", "2026-12-02T14:42:00.000Z");
	await castIfMember("pvot_3", poll1Id, "popt_balloon", "mem_karan", "2026-12-02T15:05:00.000Z");
	await castIfMember("pvot_4", poll1Id, "popt_camel", "mem_neha", "2026-12-04T09:20:00.000Z");
	const poll2Id = "poll_demo_udaipur";
	await dbExecute(insertPollSql, [
		poll2Id,
		tripId,
		"Which Udaipur activities do you want to join on Day 5? (Pick all that interest you)",
		"Udaipur",
		1,
		"mem_riya",
		"2026-12-04T18:10:00.000Z"
	]);
	await dbExecute(insertOptionSql, [
		"popt_pichola",
		poll2Id,
		0,
		"Lake Pichola Sunset Boat Cruise"
	]);
	await dbExecute(insertOptionSql, [
		"popt_bagore",
		poll2Id,
		1,
		"Bagore Ki Haveli Evening Folk Dance"
	]);
	await dbExecute(insertOptionSql, [
		"popt_monsoon",
		poll2Id,
		2,
		"Monsoon Palace (Sajjangarh) Hilltop Cab"
	]);
	await dbExecute(insertOptionSql, [
		"popt_cafes",
		poll2Id,
		3,
		"Old City Rooftop Dinner & Cafe Hop"
	]);
	await castIfMember("pvot_5", poll2Id, "popt_pichola", "mem_aman", "2026-12-04T18:15:00.000Z");
	await castIfMember("pvot_6", poll2Id, "popt_pichola", "mem_riya", "2026-12-04T18:16:00.000Z");
	await castIfMember("pvot_7", poll2Id, "popt_pichola", "mem_neha", "2026-12-04T18:25:00.000Z");
	await castIfMember("pvot_8", poll2Id, "popt_bagore", "mem_riya", "2026-12-04T18:17:00.000Z");
	await castIfMember("pvot_9", poll2Id, "popt_bagore", "mem_karan", "2026-12-04T18:30:00.000Z");
	await castIfMember("pvot_10", poll2Id, "popt_monsoon", "mem_karan", "2026-12-04T18:31:00.000Z");
	await castIfMember("pvot_11", poll2Id, "popt_cafes", "mem_aman", "2026-12-04T18:40:00.000Z");
}
async function ensureDemoContactsBackfilled() {
	if (!await dbQueryOne(`SELECT id FROM trips WHERE id = 'trip_raj_demo'`)) return;
	for (const c of [
		{
			id: "mem_aman",
			email: "aman@rajtrip.example",
			phone: "+91 98200 00101",
			upiId: "aman@upi.example",
			note: "Trip coordinator"
		},
		{
			id: "mem_riya",
			email: "riya@rajtrip.example",
			phone: "+91 98200 00102",
			upiId: "",
			note: "Prefers email or group board for receipts"
		},
		{
			id: "mem_karan",
			email: "karan@rajtrip.example",
			phone: "+91 98200 00103",
			upiId: "karan@upi.example",
			note: "Handles cab coordination"
		},
		{
			id: "mem_neha",
			email: "neha@rajtrip.example",
			phone: "+91 98200 00104",
			upiId: "",
			note: "Joined at Pushkar on Day 4 morning"
		}
	]) {
		await dbExecute(`UPDATE members SET email = ?, phone = ?, upi_id = ?, contact_note = ? WHERE id = ? AND trip_id = 'trip_raj_demo' AND email = ''`, [
			c.email,
			c.phone,
			c.upiId,
			c.note,
			c.id
		]);
		if (c.upiId) await dbExecute(`UPDATE members SET upi_id = ?, contact_note = ? WHERE id = ? AND trip_id = 'trip_raj_demo' AND upi_id = ''`, [
			c.upiId,
			c.note,
			c.id
		]);
	}
	const msgCnt = await dbQueryOne(`SELECT COUNT(*) AS cnt FROM trip_messages WHERE trip_id = 'trip_raj_demo'`);
	if (Number(msgCnt?.cnt || 0) === 0) {
		await dbExecute(`INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`, [
			"msg_demo_1",
			"trip_raj_demo",
			"mem_aman",
			null,
			"Morning everyone! Shatabdi departs 06:30 sharp from New Delhi station. Reach Coach C4 by 06:10.",
			"2026-12-01T05:50:00.000Z"
		]);
		await dbExecute(`INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`, [
			"msg_demo_2",
			"trip_raj_demo",
			"mem_riya",
			"mem_aman",
			"Added the Jaipur heritage dinner receipt. Let us settle once Udaipur boating is logged.",
			"2026-12-04T19:15:00.000Z"
		]);
	}
	await runInTransaction(async () => {
		await seedDemoPollsForTrip("trip_raj_demo");
	});
}
// server/travelIntelligence.ts
var WIKI_USER_AGENT = "TripSplit/1.0 (https://tripsplit.app; mailto:support@tripsplit.app)";
var IMAGE_CACHE_TTL_MS = 12096e5;
var FALLBACK_CACHE_TTL_MS = 72e5;
var GUIDE_CACHE_TTL_MS = 6048e5;
var inFlightImages = /* @__PURE__ */ new Map();
var GuideGenerationError = class extends Error {
	constructor(message, status = 503) {
		super(message);
		this.status = status;
	}
};
async function safeFetchJson(url, timeoutMs = 6500) {
	try {
		const res = await fetch(url, {
			headers: {
				"User-Agent": WIKI_USER_AGENT,
				Accept: "application/json"
			},
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!res.ok) return null;
		if (!(res.headers.get("content-type") || "").includes("json")) return null;
		return await res.json();
	} catch {
		return null;
	}
}
function isCleanPhotoUrl(url, title = "") {
	if (!url || !url.startsWith("https://")) return false;
	if (!/\.(jpe?g|webp)(\?|$)/i.test(url)) return false;
	const hay = `${url} ${title}`.toLowerCase();
	return !/(svg|map_of|in_indonesia|locator|flag_of|coat_of_arms|emblem|diagram|collage|montage|blank|bombing|memorial|funeral|accident|war_of|mugshot|pagebanner|wikivoyage_banner)/.test(hay);
}
function buildSearchCandidates(raw) {
	const cleaned = String(raw || "").trim();
	if (!cleaned) return [];
	const primaryToken = cleaned.split(/[,(|/]/)[0]?.trim() || cleaned;
	return Array.from(new Set([cleaned, primaryToken].filter(Boolean)));
}
async function lookupWikivoyageImage(query) {
	const exactJson = await safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=query&format=json&redirects=1&titles=${encodeURIComponent(query)}&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`);
	const exactPages = Object.values(exactJson?.query?.pages || {});
	for (const p of exactPages) {
		const src = String(p.thumbnail?.source || "");
		const pageImg = String(p.pageimage || "");
		if (isCleanPhotoUrl(src, `${p.title || ""} ${pageImg}`)) return {
			imageUrl: src,
			title: String(p.title || query)
		};
	}
	const searchJson = await safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=4&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`);
	const searchPages = Object.values(searchJson?.query?.pages || {}).sort((a, b) => Number(a.index || 99) - Number(b.index || 99));
	for (const p of searchPages) {
		const src = String(p.thumbnail?.source || "");
		const pageImg = String(p.pageimage || "");
		if (isCleanPhotoUrl(src, `${p.title || ""} ${pageImg}`)) return {
			imageUrl: src,
			title: String(p.title || query)
		};
	}
	return null;
}
async function lookupWikipediaImage(query, preferTourism = true) {
	const exactJson = await safeFetchJson(`https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&titles=${encodeURIComponent(query)}&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`);
	const exactPages = Object.values(exactJson?.query?.pages || {});
	for (const p of exactPages) {
		const src = String(p.thumbnail?.source || "");
		const pageImg = String(p.pageimage || "");
		if (isCleanPhotoUrl(src, `${p.title || ""} ${pageImg}`)) return {
			imageUrl: src,
			title: String(p.title || query)
		};
	}
	const searchTerm = preferTourism ? `${query} landmark OR tourism` : query;
	const searchJson = await safeFetchJson(`https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(searchTerm)}&gsrlimit=4&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`);
	const searchPages = Object.values(searchJson?.query?.pages || {}).sort((a, b) => Number(a.index || 99) - Number(b.index || 99));
	for (const p of searchPages) {
		const src = String(p.thumbnail?.source || "");
		const pageImg = String(p.pageimage || "");
		if (isCleanPhotoUrl(src, `${p.title || ""} ${pageImg}`)) return {
			imageUrl: src,
			title: String(p.title || query)
		};
	}
	return null;
}
async function lookupCommonsImage(query, width = 1200) {
	const json = await safeFetchJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(`${query} filetype:bitmap`)}&gsrlimit=5&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=${width}`);
	const files = Object.values(json?.query?.pages || {}).sort((a, b) => Number(a.index || 99) - Number(b.index || 99));
	for (const f of files) {
		const info = f.imageinfo?.[0];
		const thumb = String(info?.thumburl || info?.url || "");
		const mime = String(info?.mime || "");
		const title = String(f.title || query);
		if (/^image\/(jpeg|webp)$/i.test(mime) && isCleanPhotoUrl(thumb, title)) return {
			imageUrl: thumb,
			title,
			attribution: `Wikimedia Commons (${String(info?.extmetadata?.LicenseShortName?.value || "Wikimedia Commons").replace(/<[^>]+>/g, "")})`
		};
	}
	return null;
}
async function resolveDestinationImage(rawDestination, options = {}) {
	const destination = String(rawDestination || "").trim();
	if (!destination) return {
		destination: "",
		imageUrl: "",
		altText: "Travel destination scenery",
		attribution: "",
		source: "fallback",
		cached: false
	};
	const cached = await getCachedDestinationImage(destination);
	if (cached) {
		const ageMs = Date.now() - Date.parse(cached.fetchedAt);
		const ttl = cached.source === "fallback" ? FALLBACK_CACHE_TTL_MS : IMAGE_CACHE_TTL_MS;
		if (Number.isFinite(ageMs) && ageMs < ttl) return {
			destination: cached.destinationLabel,
			imageUrl: cached.imageUrl,
			altText: cached.altText,
			attribution: cached.attribution,
			source: cached.source || "fallback",
			cached: true
		};
	}
	if (options.allowNetwork === false || process.env.TRIPSPLIT_OFFLINE_TESTS === "1") return {
		destination,
		imageUrl: "",
		altText: `${destination} travel vista`,
		attribution: "",
		source: "fallback",
		cached: false
	};
	const inflightKey = destination.toLowerCase();
	const existingPromise = inFlightImages.get(inflightKey);
	if (existingPromise) return existingPromise;
	const task = (async () => {
		const candidates = buildSearchCandidates(destination);
		for (const q of candidates) {
			const voy = await lookupWikivoyageImage(q);
			if (voy) {
				const entry = {
					destination,
					imageUrl: voy.imageUrl,
					altText: `${destination} — ${voy.title}`,
					attribution: "Wikivoyage / Wikimedia Commons",
					source: "wikivoyage",
					cached: false
				};
				await setCachedDestinationImage(entry);
				return entry;
			}
			const wp = await lookupWikipediaImage(q, true);
			if (wp) {
				const entry = {
					destination,
					imageUrl: wp.imageUrl,
					altText: `${destination} — ${wp.title}`,
					attribution: "Wikipedia / Wikimedia Commons",
					source: "wikipedia",
					cached: false
				};
				await setCachedDestinationImage(entry);
				return entry;
			}
			const cm = await lookupCommonsImage(`${q} scenic landmark`, 1200);
			if (cm) {
				const entry = {
					destination,
					imageUrl: cm.imageUrl,
					altText: `${destination} photograph`,
					attribution: cm.attribution,
					source: "commons",
					cached: false
				};
				await setCachedDestinationImage(entry);
				return entry;
			}
		}
		const fallback = {
			destination,
			imageUrl: "",
			altText: `${destination} travel destination`,
			attribution: "",
			source: "fallback",
			cached: false
		};
		await setCachedDestinationImage(fallback);
		return fallback;
	})();
	inFlightImages.set(inflightKey, task);
	try {
		return await task;
	} finally {
		inFlightImages.delete(inflightKey);
	}
}
var CURATED_DESTINATION_GUIDES = {
	jaipur: {
		estimatedTravelTime: "4.5 to 5.5 hours by train from Delhi",
		overview: "Pink City heritage hub • Historic Rajput forts & astronomical observatory • Vibrant Old City bazaars & traditional street food",
		travelTips: [
			"Start Amber Fort and Hawa Mahal before 08:30 AM to beat midday crowds and get warm morning light.",
			"Combine Johari Bazaar and Bapu Bazaar on foot in the late afternoon; carry small UPI/cash for kachori stalls.",
			"Nahargarh Fort road offers dramatic sunset views over the illuminated walled city."
		],
		categories: {
			attractions: [
				{
					name: "Amber Fort (Amer Palace)",
					description: "Hilltop red-sandstone fortress overlooking Maota Lake.",
					points: [
						"Famous for Sheesh Mahal (Mirror Palace) and royal courtyards",
						"Sweeping views over Maota Lake and rugged Aravalli hills",
						"Composite ticket available covering Nahargarh and Jantar Mantar"
					],
					bestTimeOrHours: "08:00 AM – 05:30 PM (arrive early morning)",
					travelTip: "Book a composite ticket if also visiting Nahargarh and Jantar Mantar.",
					locationNote: "Amer, ~11 km north of Jaipur center"
				},
				{
					name: "Hawa Mahal",
					description: "Five-storey pink sandstone facade in the heart of the Old City.",
					points: [
						"953 honeycomb jharokha windows built for cool mountain breeze",
						"Iconic sunrise photo angle from Sireh Deori Bazaar across the street",
						"Rooftop cafes directly opposite offer full facade panoramas"
					],
					bestTimeOrHours: "09:00 AM – 05:00 PM (sunrise photo across the street)",
					travelTip: "Enter from the rear courtyard off Sireh Deori Bazaar; grab rooftop chai opposite the facade.",
					locationNote: "Badi Choupad, Pink City"
				},
				{
					name: "Jantar Mantar & City Palace",
					description: "UNESCO World Heritage royal observatory and active palace museum.",
					points: [
						"Houses the world’s largest stone sundial (Samrat Yantra)",
						"Mubarak Mahal royal textiles and ceremonial armor collections",
						"Audio guide recommended to understand the geometric astronomy instruments"
					],
					bestTimeOrHours: "09:00 AM – 05:00 PM",
					travelTip: "Hire an audio guide or certified guide at Jantar Mantar to understand how the Samrat Yantra works.",
					locationNote: "Jaleb Chowk, Old City"
				}
			],
			hiddenGems: [{
				name: "Panna Meena Ka Kund",
				description: "Geometric 16th-century stepwell tucked quietly behind Amber.",
				points: [
					"Symmetrical crisscrossed yellow stone stairways and gazebos",
					"Quiet morning photo stop free from heavy tourist buses",
					"Located just 1 km behind Amber town"
				],
				bestTimeOrHours: "Early morning 07:00 – 09:30 AM",
				travelTip: "Combine right after Amber Fort; photography from the upper terrace is free.",
				locationNote: "Near Amber Fort, Amer"
			}, {
				name: "Galta Ji (Monkey Temple)",
				description: "Hillside sandstone temple complex inside a rocky mountain gorge.",
				points: [
					"Natural mountain springs feeding sacred tiered stone kunds",
					"Panoramic sunset viewpoint overlooking the eastern Jaipur valley",
					"Keep snacks and loose sunglasses zipped inside your bag"
				],
				bestTimeOrHours: "Late afternoon 04:00 – 06:00 PM",
				travelTip: "Keep food and loose sunglasses packed in your bag near the resident macaques.",
				locationNote: "Khania-Balaji, eastern hills"
			}],
			sightseeing: [{
				name: "Nahargarh Fort & Padao Sunset Deck",
				description: "Aravalli ridge fort commanding 180-degree panoramas across Jaipur.",
				points: [
					"Dramatic sunset viewpoint looking over Jaipur’s pink grid",
					"Padao open-air deck and rooftop battlements",
					"Arrange return cab beforehand as dusk ride availability drops"
				],
				bestTimeOrHours: "05:00 PM – 07:00 PM for sunset",
				travelTip: "Arrange a return cab beforehand, as rideshare availability drops at the top after dusk.",
				locationNote: "Aravalli Hills ridge"
			}, {
				name: "Jal Mahal Lakefront Promenade",
				description: "18th-century palace appearing to float in Man Sagar Lake.",
				points: [
					"Four submerged storeys with the top pavilion visible above water",
					"Scenic lakeside promenade stroll along the Amer highway",
					"Beautifully illuminated after sunset"
				],
				bestTimeOrHours: "Sunrise or dusk (exterior view only)",
				travelTip: "Stop briefly on the way between Amer and the Pink City.",
				locationNote: "Amer Road"
			}],
			restaurants: [
				{
					name: "Laxmi Misthan Bhandar (LMB)",
					description: "Historic Johari Bazaar vegetarian dining landmark since 1954.",
					points: [
						"Royal Rajasthani vegetarian thalis served with traditional hospitality",
						"Fresh malai ghewar and mawa kachori sweet counter",
						"Centrally located in the Old City jewelry bazaar"
					],
					bestTimeOrHours: "08:00 AM – 10:30 PM",
					travelTip: "Pick up boxed dry-fruit ghewar at the sweet counter or sit inside for the royal thali.",
					locationNote: "Johari Bazaar"
				},
				{
					name: "Rawat Mishthan Bhandar",
					description: "Jaipur favorite for freshly fried, piping-hot savories.",
					points: [
						"Famous across Rajasthan for crisp, spiced Pyaz Kachori",
						"Generous onion-fennel filling in flaky deep-fried pastry",
						"Quick morning takeaway stop convenient to the railway station"
					],
					bestTimeOrHours: "07:00 AM – 09:30 PM (best fresh in morning)",
					travelTip: "Visit the Station Road branch early for hot kachoris straight from the kadhai.",
					locationNote: "Sindhi Camp / Station Road"
				},
				{
					name: "Lassiwala (Shop 312, MI Road)",
					description: "Legendary morning lassi stall operating on MI Road.",
					points: [
						"Thick, slow-churned sweet and salted curd lassi",
						"Served in traditional disposable earthenware kulhads",
						"Look specifically for Shop 312; often sells out by early afternoon"
					],
					bestTimeOrHours: "07:00 AM – 04:00 PM (often sells out early)",
					travelTip: "Look specifically for Shop No. 312 (Kishanlal Govind Narain Agarwal) on MI Road.",
					locationNote: "MI Road"
				}
			],
			localDishes: [
				{
					name: "Dal Baati Churma",
					description: "Rajasthan signature three-part culinary comfort meal.",
					points: [
						"Baked whole-wheat baati spheres crushed in pure desi ghee",
						"Served with slow-simmered panchmel lentils and sweet crumbled churma",
						"Accompanied by fiery red garlic chutney and sliced raw onions"
					],
					bestTimeOrHours: "Lunch or traditional dinner",
					travelTip: "Order a single thali to share if you also want space for street snacks."
				},
				{
					name: "Pyaz Kachori",
					description: "Flaky deep-fried pastry with caramelized onion-fennel filling.",
					points: [
						"Crisp golden crust seasoned with crushed coriander and spices",
						"Served hot with sweet tamarind and spicy mint chutneys",
						"The standard morning breakfast snack throughout Jaipur"
					],
					bestTimeOrHours: "Morning breakfast 08:00 – 11:00 AM",
					travelTip: "Eat fresh and hot on-site rather than packing for later."
				},
				{
					name: "Malai Ghewar",
					description: "Honeycomb pastry soaked in saffron syrup and cream.",
					points: [
						"Crisp porous disc prepared from ghee and refined flour",
						"Topped with thick malai rabri and crushed pistachios",
						"Traditional desert specialty best enjoyed fresh"
					],
					bestTimeOrHours: "Midday or evening sweet stop",
					travelTip: "Ask for plain ghewar if packing for travel; malai ghewar is best eaten the same day."
				}
			]
		}
	},
	udaipur: {
		estimatedTravelTime: "5.5 to 6.5 hours by road from Pushkar",
		overview: "Lakeside heritage city • Marble palaces & serene sunset ghats on Lake Pichola • Authentic Mewari cuisine & hillside viewpoints",
		travelTips: [
			"Walk the narrow lanes around Lal Ghat and Gangaur Ghat in the evening when lakeside havelis light up.",
			"Pre-book sunset boat rides on Lake Pichola during winter peak months.",
			"Most Old City lanes are tight for large SUVs; rely on walking or auto-rickshaws inside the walled area."
		],
		categories: {
			attractions: [
				{
					name: "City Palace Complex",
					description: "Sprawling 400-year-old Mewar royal palace overlooking Lake Pichola.",
					points: [
						"Mor Chowk peacock mosaics and mirrored royal courtyards",
						"Overlooks Lake Pichola with Lake Palace view",
						"Enter via Badi Pol early to beat tour groups"
					],
					bestTimeOrHours: "09:30 AM – 05:30 PM",
					travelTip: "Enter via Badi Pol in the morning before tour buses arrive.",
					locationNote: "Old City, east bank of Lake Pichola"
				},
				{
					name: "Jagdish Temple",
					description: "17th-century Indo-Aryan carved marble temple near the palace.",
					points: [
						"Detailed stone carvings of dancers, elephants, and deities",
						"Rises 79 feet above Old City bazaar steps",
						"Evening aarti bells create a captivating atmosphere"
					],
					bestTimeOrHours: "Morning aarti ~05:30 AM or evening ~07:00 PM",
					travelTip: "Pause on the steps outside at dusk to hear evening bells echo down the market.",
					locationNote: "Jagdish Chowk"
				},
				{
					name: "Saheliyon Ki Bari",
					description: "Historic royal courtyard garden with marble fountains.",
					points: [
						"Gravity-fed fountains fed directly from Fateh Sagar Lake",
						"Lotus pools, marble pavilions, and shaded flower avenues",
						"Relaxed 45-minute stop easily paired with lakeside walks"
					],
					bestTimeOrHours: "09:00 AM – 07:00 PM",
					travelTip: "Easy 45-minute stop paired with Fateh Sagar Lake nearby.",
					locationNote: "Panchwati, north of Fateh Sagar"
				}
			],
			hiddenGems: [{
				name: "Bahubali Hills (Badi Lake)",
				description: "Hillside viewpoint above quiet Lake Badi away from city bustle.",
				points: [
					"Gentle 15-minute rocky hike to panoramic lake summit",
					"Calm waters and surrounding Aravalli hill views",
					"Best visited at sunrise for gentle light and quiet trails"
				],
				bestTimeOrHours: "Sunrise 06:15 – 08:00 AM or sunset",
				travelTip: "Wear sturdy shoes for the rocky hilltop path and carry drinking water.",
				locationNote: "Badi Village, ~12 km from Old City"
			}, {
				name: "Bagore Ki Haveli Evening Dharohar Dance",
				description: "18th-century waterfront mansion hosting authentic folk arts.",
				points: [
					"Live Rajasthani folk music, puppetry, and brass pot balance dance",
					"Held in open-air courtyards beside Gangaur Ghat",
					"Tickets sell out quickly; queue at the counter by 06:00 PM"
				],
				bestTimeOrHours: "Show daily 07:00 – 08:00 PM (tickets sell out)",
				travelTip: "Queue by 06:00 PM at the ticket counter for courtyard seating.",
				locationNote: "Gangaur Ghat"
			}],
			sightseeing: [{
				name: "Lake Pichola & Ambrai Ghat",
				description: "Iconic waterfront view looking across to Taj Lake Palace.",
				points: [
					"Golden-hour reflections of the illuminated City Palace facade",
					"Footbridge crossing from Gangaur Ghat makes for a scenic walk",
					"Waterfront steps perfect for calm evening breezes"
				],
				bestTimeOrHours: "05:30 PM – 07:30 PM",
				travelTip: "Cross Daiji footbridge from Gangaur Ghat at golden hour for postcard reflections.",
				locationNote: "Ambapole / Hanumanghat"
			}, {
				name: "Karni Mata Ropeway / Sajjangarh Monsoon Palace",
				description: "Hilltop viewpoints offering 360-degree views across Udaipur lakes.",
				points: [
					"Bird’s-eye views over Lake Pichola, Fateh Sagar, and Aravalli ranges",
					"Sunset view from the hilltop Monsoon Palace ramparts",
					"Quick cable car ride from Dudh Talai park"
				],
				bestTimeOrHours: "04:30 PM – 06:30 PM",
				travelTip: "Check ropeway wait times on weekends or take a cab up to Sajjangarh.",
				locationNote: "Dudh Talai / Bansdara Peak"
			}],
			restaurants: [
				{
					name: "Ambrai Restaurant",
					description: "Open-air lakeside dining deck directly facing City Palace.",
					points: [
						"Water-level tables looking straight at the illuminated palace facade",
						"Traditional Mewari curries and tandoori specialties",
						"Advance reservations essential for lakeside tables"
					],
					bestTimeOrHours: "Lunch & Dinner (reserve waterfront tables ahead)",
					travelTip: "Book a sunset dinner slot a day in advance for lake-edge seating.",
					locationNote: "Amet Haveli, Chandpole"
				},
				{
					name: "Natraj Dining Hall & Restaurant",
					description: "Long-running local spot serving unlimited homestyle thalis.",
					points: [
						"Unlimited authentic Gujarati and Rajasthani vegetarian thalis",
						"Fast-paced, friendly service near the railway station",
						"Arrive early for lunch or dinner to avoid waiting lines"
					],
					bestTimeOrHours: "11:30 AM – 03:30 PM & 07:00 PM – 10:30 PM",
					travelTip: "Arrive slightly before 01:00 PM or 08:00 PM to skip the queue.",
					locationNote: "Bapu Bazaar / Station Road"
				},
				{
					name: "Jheel’s Ginger Coffee Bar & Bakery",
					description: "Lakefront cafe at Gangaur Ghat with water views.",
					points: [
						"Rooftop and waterfront seating right above the lake",
						"Freshly brewed espresso, pastries, and wood-fired pizza",
						"Peaceful early morning coffee spot before city streets awaken"
					],
					bestTimeOrHours: "07:30 AM – 10:30 PM",
					travelTip: "Great calm spot for morning coffee right after a walk along Gangaur Ghat.",
					locationNote: "Gangaur Ghat Marg"
				}
			],
			localDishes: [
				{
					name: "Gatte Ki Sabzi & Mewari Thali",
					description: "Steamed gram-flour dumplings in spiced yogurt curry.",
					points: [
						"Tender gram-flour cylinders simmered in tangy spiced gravy",
						"Served with bajra or whole-wheat rotis and garlic chutney",
						"Pinnacle of traditional Mewari vegetarian home cooking"
					],
					bestTimeOrHours: "Lunch or dinner",
					travelTip: "Pair with garlic chutney (lahsun ki chutney) for authentic Mewari heat."
				},
				{
					name: "Mirchi Bada & Kadhi Kachori",
					description: "Crisp fried snacks sold at Old City street stalls.",
					points: [
						"Mild green chillies stuffed with spiced potato and gram flour batter",
						"Flaky dal kachoris drenched in hot turmeric yogurt kadhi",
						"Best eaten hot from kadhai at Chetak Circle street stalls"
					],
					bestTimeOrHours: "Morning or 04:00 PM tea snack",
					travelTip: "Found fresh at street stalls around Chetak Circle and Hathi Pol."
				},
				{
					name: "Kulhad Coffee at Fateh Sagar",
					description: "Lakeside evening coffee served in earthen clay cups.",
					points: [
						"Frothy hot coffee served in terracotta cups along the promenade",
						"Best paired with spicy pav bhaji from Mumbaiya Bazaar stalls",
						"Popular local sunset and post-dinner gathering spot"
					],
					bestTimeOrHours: "05:30 PM – 09:00 PM",
					travelTip: "Pair with butter pav bhaji along Mumbaiya Bazaar by the lake."
				}
			]
		}
	},
	rishikesh: {
		estimatedTravelTime: "5.5 to 6.5 hours by highway from Delhi",
		overview: "Nestled where the emerald Ganga leaves the Himalayan foothills, Rishikesh pairs riverfront ghats, evening Ganga Aarti, suspension bridges, and riverside cafes.",
		travelTips: [
			"Most cafes in Tapovan and Laxman Jhula are completely vegetarian and alcohol-free; carry comfortable walking shoes.",
			"Attend Triveni Ghat or Parmarth Niketan Ganga Aarti by 05:15 PM in winter to get riverside steps.",
			"Confirm whether Laxman Jhula pedestrian bridge or nearby Ram Jhula / Janaki Setu is open during riverfront works."
		],
		categories: {
			attractions: [
				{
					name: "Triveni Ghat & Ganga Aarti",
					description: "Sacred confluence ghat hosting dusk lamp-lighting, Vedic chanting, and floating diyas along the Ganga.",
					bestTimeOrHours: "Aarti around 05:30 PM – 06:30 PM (seasonal)",
					travelTip: "Arrive 30 minutes early and keep footwear neatly at the ghat stalls.",
					locationNote: "Mayakund, central Rishikesh"
				},
				{
					name: "Chaurasi Kutia (Beatles Ashram)",
					description: "Forest-ringed 1968 meditation ashram inside Rajaji Reserve featuring stone igloo domes, murals, and quiet jungle paths.",
					bestTimeOrHours: "09:00 AM – 04:00 PM",
					travelTip: "Bring water and walk from Swargashram along the quiet eastern bank.",
					locationNote: "Swargashram, east bank"
				},
				{
					name: "Parmarth Niketan Ashram",
					description: "Serene riverfront ashram complex renowned for peaceful gardens and its sunset Ganga Aarti led by chanting students.",
					bestTimeOrHours: "Daytime visits; evening Aarti ~05:30 – 06:30 PM",
					travelTip: "Walk across Ram Jhula or Janaki Setu to reach Swargashram on foot.",
					locationNote: "Swargashram"
				}
			],
			hiddenGems: [{
				name: "Neer Garh Waterfall",
				description: "Multi-tiered forest waterfall with cool turquoise plunge pools a short trek up from Badrinath Highway.",
				bestTimeOrHours: "08:00 AM – 04:00 PM",
				travelTip: "Hike up to the second higher tier for quieter pools and fewer crowds.",
				locationNote: "5 km north of Laxman Jhula"
			}, {
				name: "Vashishta Gufa (Cave)",
				description: "Peaceful ancient riverside meditation cave tucked below pine cliffs with pristine white-sand riverbanks.",
				bestTimeOrHours: "07:00 AM – 06:00 PM",
				travelTip: "Located ~22 km upstream toward Devprayag; combine with a scenic river drive.",
				locationNote: "Gular Dogi, Badrinath Road"
			}],
			sightseeing: [{
				name: "Ram Jhula & Janaki Setu River Walk",
				description: "Iconic pedestrian suspension bridges spanning the turquoise Ganga with panoramic Himalayan foothill views.",
				bestTimeOrHours: "Sunrise 06:30 AM or golden hour 04:30 PM",
				travelTip: "Janaki Setu gives wide unobstructed views of both the river and nearby bridges.",
				locationNote: "Muni Ki Reti / Swargashram"
			}, {
				name: "Kunjapuri Devi Temple Sunrise Ridge",
				description: "High mountain ridge at 1,676 m overlooking Garhwal snow peaks on one side and the winding Ganga valley below.",
				bestTimeOrHours: "05:30 AM – 07:30 AM sunrise",
				travelTip: "Bring a warm windproof jacket even in warmer months—morning winds are brisk.",
				locationNote: "25 km uphill from Tapovan"
			}],
			restaurants: [
				{
					name: "Chotiwala Restaurant",
					description: "Iconic Swargashram riverside eatery operating since 1958, famed for North Indian thalis, poori bhaji, and classic lassi.",
					bestTimeOrHours: "08:00 AM – 10:00 PM",
					travelTip: "Great hearty lunch stop right after walking across Ram Jhula.",
					locationNote: "Swargashram"
				},
				{
					name: "Little Buddha Cafe",
					description: "Treehouse-style wooden deck perched over the Ganga serving wood-fired bowls, masala chai, and banana pancakes.",
					bestTimeOrHours: "08:00 AM – 10:00 PM",
					travelTip: "Grab a rail-side floor cushion overlooking the river bends.",
					locationNote: "Laxman Jhula"
				},
				{
					name: "Ganga Beach Cafe / Freedom Cafe",
					description: "Relaxed open-air cliffside cafes known for fresh smoothies, Israeli platters, and calm sunset river views.",
					bestTimeOrHours: "08:30 AM – 10:00 PM",
					travelTip: "Ideal morning breakfast spot before rafting or waterfall hikes.",
					locationNote: "Laxman Jhula riverfront"
				}
			],
			localDishes: [
				{
					name: "Aloo Puri & Garhwali Thali",
					description: "Crisp puffy wheat puris with spiced potato curry, or regional mountain lentils (gahat/kafuli) with mandua roti.",
					bestTimeOrHours: "Morning breakfast or lunch",
					travelTip: "Ask local dhabas in Muni Ki Reti for Garhwali regional specials."
				},
				{
					name: "Ayurvedic Ginger Lemon Honey Tea",
					description: "Steaming mountain herbal infusion served in nearly every ghat-side cafe after early morning walks.",
					bestTimeOrHours: "Morning or after river rafting",
					travelTip: "Pairs wonderfully with hot vegetable momos."
				},
				{
					name: "Saffron Kulhad Lassi & Jalebi",
					description: "Thick sweet yogurt lassi paired with crisp hot jalebi near Triveni Ghat and Ram Jhula.",
					bestTimeOrHours: "Morning or post-Aarti evening",
					travelTip: "Great quick energy snack while exploring the ghats on foot."
				}
			]
		}
	},
	manali: {
		estimatedTravelTime: "6.5 to 8 hours by scenic highway from Chandigarh",
		overview: "Set in the upper Kullu Valley along the rushing Beas River, Manali pairs cedar forests, ancient timber temples, snow-capped mountain passes, and Old Manali cafes.",
		travelTips: [
			"Stay or walk in Old Manali for cedar-lined lanes and mountain cafes while keeping Mall Road accessible by auto.",
			"Check Atal Tunnel & Rohtang permit advisories a day prior if heading to Sissu or Solang in winter snow.",
			"Layer up after 04:30 PM as valley temperatures drop swiftly once the sun dips behind the peaks."
		],
		categories: {
			attractions: [
				{
					name: "Hadimba Devi Temple",
					description: "1553 pagoda-style cedarwood temple set quietly inside towering Dhungri deodar forest.",
					bestTimeOrHours: "08:00 AM – 06:00 PM",
					travelTip: "Visit before 09:00 AM for peaceful forest light before group buses arrive.",
					locationNote: "Dhungri Forest, Manali"
				},
				{
					name: "Solang Valley & Atal Tunnel Scenic Drive",
					description: "Broad alpine meadow framed by glaciers offering cable-car views and seamless access through Atal Tunnel into Lahaul.",
					bestTimeOrHours: "08:30 AM – 04:00 PM",
					travelTip: "Leave Manali by 07:30 AM to beat Solang highway congestion.",
					locationNote: "14 km north of Manali"
				},
				{
					name: "Manu Temple (Old Manali)",
					description: "Ancient stone-and-timber shrine at the top of Old Manali village overlooking terraced apple orchards.",
					bestTimeOrHours: "06:00 AM – 05:00 PM",
					travelTip: "Walk up through Old Manali’s narrow village paths rather than driving.",
					locationNote: "Old Manali upper village"
				}
			],
			hiddenGems: [{
				name: "Jogini Waterfall Trail",
				description: "Scenic 45-minute village and pine-forest trail starting behind Vashisht Temple leading to cascading mountain falls.",
				bestTimeOrHours: "08:00 AM – 03:30 PM",
				travelTip: "Wear grippy sneakers; parts of the stone path stay damp from mist.",
				locationNote: "Vashisht Village (~4 km from Mall Road)"
			}, {
				name: "Naggar Castle & Roerich Art Gallery",
				description: "15th-century Himalayan wood-and-stone castle across the valley with sweeping views over Kullu apple orchards.",
				bestTimeOrHours: "09:00 AM – 05:00 PM",
				travelTip: "Combine with Jana Waterfall along the quiet left-bank road.",
				locationNote: "Naggar, ~21 km south of Manali"
			}],
			sightseeing: [{
				name: "Sissu Lake & Waterfall (via Atal Tunnel)",
				description: "Stark Lahaul valley glacial amphitheater just beyond the 9 km Atal Tunnel with dramatic cliffs and waterfalls.",
				bestTimeOrHours: "09:00 AM – 03:30 PM",
				travelTip: "Always carry an extra fleece—Lahaul winds are noticeably colder than Manali.",
				locationNote: "Lahaul Valley (~38 km from Manali)"
			}, {
				name: "Vashisht Hot Springs & Valley Overlook",
				description: "Natural sulfur thermal springs inside a historic stone temple courtyard looking out over Beas valley peaks.",
				bestTimeOrHours: "Morning 07:00 – 11:00 AM",
				travelTip: "Great relaxing soak after returning from Solang or Jogini trek.",
				locationNote: "Vashisht"
			}],
			restaurants: [
				{
					name: "Johnson’s Cafe",
					description: "Manali classic known for fresh grilled Himalayan river trout, cedar garden seating, and warm fireplace nights.",
					bestTimeOrHours: "09:00 AM – 11:00 PM",
					travelTip: "Order the local Kullu baked trout with herb butter.",
					locationNote: "Circuit House Road"
				},
				{
					name: "Cafe 1947",
					description: "Iconic riverside stone-and-wood cafe by the Manalsu stream famous for wood-fired pizza and live acoustic nights.",
					bestTimeOrHours: "12:00 PM – 11:00 PM",
					travelTip: "Ask for outdoor tables right beside the boulder-strewn stream.",
					locationNote: "Old Manali bridge"
				},
				{
					name: "The Lazy Dog Lounge",
					description: "Lively riverside deck along the Manalsu River serving Himachali platters, momos, and mountain comfort food.",
					bestTimeOrHours: "11:00 AM – 11:30 PM",
					travelTip: "Great late-afternoon lunch spot in Old Manali.",
					locationNote: "Manu Temple Road, Old Manali"
				}
			],
			localDishes: [
				{
					name: "Himachali Siddu with Desi Ghee",
					description: "Steamed fermented wheat buns stuffed with spiced walnuts, poppy seeds, or lentils, served hot with walnut chutney and ghee.",
					bestTimeOrHours: "Lunch or evening street snack",
					travelTip: "Try freshly steamed siddu at Vashisht stalls or local dhabas."
				},
				{
					name: "Kullu Pan-Seared Himalayan Trout",
					description: "Fresh cold-water rainbow trout caught locally in Kullu streams, pan-seared simply with garlic, butter, and mountain herbs.",
					bestTimeOrHours: "Lunch or dinner",
					travelTip: "Best enjoyed fresh in Circuit House Road or Naggar kitchens."
				},
				{
					name: "Tibetan Thukpa & Steamed Momos",
					description: "Steaming hand-pulled noodle soup and thin-wrapped dumplings served with fiery red chilli garlic sauce.",
					bestTimeOrHours: "Chilly evenings",
					travelTip: "Walk Mall Road’s Tibetan food lanes after sunset."
				}
			]
		}
	},
	goa: {
		estimatedTravelTime: "1.5 hours by flight or scenic overnight Konkan train",
		overview: "India’s coastal paradise blends palm-fringed Arabian Sea coves, Portuguese-era Latin quarters in Fontainhas, spice plantations, and Goan seafood shacks.",
		travelTips: [
			"Split your itinerary intentionally: North Goa (Chapora, Assagao, Anjuna) for cafes/forts and South Goa (Palolem, Agonda, Cabo de Rama) for calm beaches.",
			"Rent scooters or pre-booked cabs cleanly via licensed vendors since rideshare apps do not operate uniformly across Goa.",
			"Beach shacks typically stay active October through May; heritage cafes in Panaji and Assagao run year-round."
		],
		categories: {
			attractions: [
				{
					name: "Fontainhas Latin Quarter & Panaji Heritage Walk",
					description: "Pastel ochre-and-indigo Portuguese townhouses with tiled roofs, old bakeries, and quiet cobblestone lanes.",
					bestTimeOrHours: "08:00 AM – 11:00 AM or 04:30 PM – 06:30 PM",
					travelTip: "Please walk quietly through residential lanes and respect homeowner privacy when taking photos.",
					locationNote: "Panaji (Panjim)"
				},
				{
					name: "Basilica of Bom Jesus & Old Goa",
					description: "UNESCO World Heritage 16th-century laterite church complex housing ornate baroque altars and expansive lawns.",
					bestTimeOrHours: "09:00 AM – 06:30 PM (Sunday morning mass hours differ)",
					travelTip: "Cross the road to Se Cathedral right afterward to complete the Old Goa circuit.",
					locationNote: "Old Goa (~10 km east of Panaji)"
				},
				{
					name: "Aguada Fort & Lighthouse",
					description: "17th-century coastal Portuguese sea fort guarding the Mandovi estuary where river meets the Arabian Sea.",
					bestTimeOrHours: "09:30 AM – 06:00 PM",
					travelTip: "Visit Lower Aguada (Sinquerim side) for unobstructed ocean waves against the ramparts.",
					locationNote: "Candolim / Sinquerim, North Goa"
				}
			],
			hiddenGems: [{
				name: "Cabo de Rama Fort & Pebble Cove",
				description: "Quiet cliffside fort ruins overlooking a dramatic palm-lined South Goa bay far from commercial beach strips.",
				bestTimeOrHours: "04:00 PM – 06:30 PM",
				travelTip: "Drive slightly south afterward to Cola or Agonda for quiet coastal dinner.",
				locationNote: "Canacona, South Goa"
			}, {
				name: "Divar Island Backwater Ferry",
				description: "Short free car-and-foot ferry crossing from Old Goa into sleepy emerald paddy fields, old chapels, and riverside roads.",
				bestTimeOrHours: "Morning 08:00 AM – 11:30 AM",
				travelTip: "Catch the Ribandar or Old Goa ferry for a peaceful 1-hour scooter loop.",
				locationNote: "Mandovi River, near Old Goa"
			}],
			sightseeing: [{
				name: "Chapora Fort Sunset Cliff",
				description: "Red laterite hilltop fort overlooking Vagator Beach’s crescent cove and sweeping Arabian Sea horizon.",
				bestTimeOrHours: "05:00 PM – 06:45 PM",
				travelTip: "Walk up 15 minutes from the parking lane in grippy sandals.",
				locationNote: "Vagator, North Goa"
			}, {
				name: "Palolem & Agonda Coastal Bays",
				description: "Golden crescent beaches framed by lush coconut palms, calm swimming tides, and wooden sunset cabanas.",
				bestTimeOrHours: "Sunrise kayaking or sunset walks",
				travelTip: "Early morning kayak rides at Palolem often spot calm dolphins offshore.",
				locationNote: "Canacona, South Goa"
			}],
			restaurants: [
				{
					name: "Vinayak Family Restaurant",
					description: "Beloved Assagao courtyard spot serving crisp rava-fried fish thalis, crab xacuti, and authentic Goan home cooking.",
					bestTimeOrHours: "12:00 PM – 03:30 PM & 07:00 PM – 10:30 PM",
					travelTip: "Lunch thalis get busy around 01:30 PM—arrive right at 12:30 PM.",
					locationNote: "Assagao, North Goa"
				},
				{
					name: "Ritz Classic (Panaji)",
					description: "Longstanding Panaji institution famous for generous Goan fish curry thalis, Chonak rava fry, and sol kadi.",
					bestTimeOrHours: "11:30 AM – 03:30 PM & 07:00 PM – 10:30 PM",
					travelTip: "Ask for kingfish or pomfret thali with chilled kokum sol kadi.",
					locationNote: "Panaji"
				},
				{
					name: "Confeitaria 31 de Janeiro",
					description: "Old-world Fontainhas wood-oven bakery running since 1930, famed for warm Goan poi, bebinca, and coconut tarts.",
					bestTimeOrHours: "07:30 AM – 07:30 PM",
					travelTip: "Pick up fresh morning bread rolls and plum cake before walking Fontainhas.",
					locationNote: "Fontainhas, Panaji"
				}
			],
			localDishes: [
				{
					name: "Goan Fish Curry & Rice (Xitt Kodi)",
					description: "Velvety coconut, tamarind, and Kashmiri chilli curry simmered with fresh catch and served with parboiled red Goan rice.",
					bestTimeOrHours: "Afternoon Goan Thali lunch",
					travelTip: "Finish with tangy pink kokum-coconut Sol Kadi to cool the palate."
				},
				{
					name: "Ros Omelette & Fresh Poi",
					description: "Spiced masala omelette drenched in aromatic coconut xacuti gravy and mopped up with soft hollow Goan poi bread.",
					bestTimeOrHours: "Evening street snack 06:00 – 10:00 PM",
					travelTip: "Best found at evening street carts in Panaji, Mapusa, and Margao."
				},
				{
					name: "Bebinca & Serradura",
					description: "Seven-layered spiced coconut milk pudding caramelized gently over coconut-shell embers, or chilled sawdust cream pudding.",
					bestTimeOrHours: "Dessert after lunch or bakery stop",
					travelTip: "Buy sealed traditional bebinca from heritage Panaji bakeries."
				}
			]
		}
	},
	delhi: {
		estimatedTravelTime: "Origin Departure Hub",
		overview: "A layered capital of Mughal sandstone gardens, tree-lined Lutyens avenues, indie art alleys, and legendary Old Delhi street kitchens.",
		travelTips: [
			"Use the Delhi Metro (Yellow/Violet lines) to skip cross-city traffic between Old Delhi, Connaught Place, and Qutub Minar.",
			"Wear easy slip-on shoes when visiting Gurudwara Bangla Sahib or Jama Masjid.",
			"Pair Humayun’s Tomb with adjoining Sunder Nursery for a relaxed half-day heritage walk."
		],
		categories: {
			attractions: [
				{
					name: "Humayun’s Tomb",
					description: "16th-century Persian-inspired Charbagh garden mausoleum that served as architectural inspiration for the Taj Mahal.",
					bestTimeOrHours: "06:00 AM – 06:00 PM (golden hour best)",
					travelTip: "Walk straight across into Sunder Nursery right next door afterward.",
					locationNote: "Nizamuddin East"
				},
				{
					name: "Qutub Minar Complex",
					description: "72.5-meter fluted red sandstone minaret surrounded by carved Indo-Islamic arches and the rust-resistant Iron Pillar.",
					bestTimeOrHours: "07:00 AM – 09:00 PM (illuminated after dusk)",
					travelTip: "Take the Yellow Line Metro to Qutab Minar station.",
					locationNote: "Mehrauli"
				},
				{
					name: "Red Fort & Jama Masjid Corridor",
					description: "Monumental Mughal citadel and grand sandstone mosque anchoring the energetic lanes of Shahjahanabad.",
					bestTimeOrHours: "09:30 AM – 04:30 PM (Red Fort closed Mondays)",
					travelTip: "Ride a cycle rickshaw through Chandni Chowk between Red Fort and Khari Baoli.",
					locationNote: "Old Delhi"
				}
			],
			hiddenGems: [{
				name: "Lodhi Art District & Lodhi Garden",
				description: "India’s first open-air street art district featuring towering murals beside 15th-century Sayyid and Lodi tombs.",
				bestTimeOrHours: "Morning 07:00 – 10:30 AM or late afternoon",
				travelTip: "Walk Khanna Market to Jor Bagh Metro through the painted blocks.",
				locationNote: "Lodhi Colony"
			}, {
				name: "Agrasen Ki Baoli",
				description: "Quiet 14th-century 108-step red stone stepwell tucked unexpectedly behind modern Connaught Place towers.",
				bestTimeOrHours: "09:00 AM – 05:30 PM",
				travelTip: "Free entry; best visited on a weekday morning.",
				locationNote: "Hailey Road, near Connaught Place"
			}],
			sightseeing: [{
				name: "Sunder Nursery Heritage Park",
				description: "90-acre botanical oasis dotted with Mughal pavilions, lotus ponds, and weekend organic markets.",
				bestTimeOrHours: "07:00 AM – 07:00 PM",
				travelTip: "Grab coffee on the park lawn terrace overlooking the tombs.",
				locationNote: "Nizamuddin West"
			}, {
				name: "Kartavya Path & India Gate",
				description: "Tree-lined ceremonial boulevard stretching from Rashtrapati Bhavan to the illuminated sandstone war memorial.",
				bestTimeOrHours: "Evening 06:00 – 09:30 PM",
				travelTip: "Cool evening stroll spot once daytime heat settles.",
				locationNote: "Central Vista"
			}],
			restaurants: [
				{
					name: "Karim’s (Old Delhi)",
					description: "Historic 1913 Mughal-recipe kitchen in Gali Kababian near Jama Masjid famous for slow-cooked mutton burra and tandoori roti.",
					bestTimeOrHours: "09:00 AM – 12:00 AM",
					travelTip: "Arrive slightly off-peak (around 03:30 PM or early dinner) for faster table turnover.",
					locationNote: "Gali Kababian, Jama Masjid"
				},
				{
					name: "Sita Ram Diwan Chand",
					description: "Paharganj icon beloved across Delhi for pillowy paneer-stuffed Chole Bhature with spiced pickled green chillies.",
					bestTimeOrHours: "08:00 AM – 05:30 PM",
					travelTip: "Go before 11:00 AM for freshly fried bhaturas.",
					locationNote: "Paharganj"
				},
				{
					name: "Andhra Bhavan Canteen",
					description: "No-frills state bhavan mess near India Gate renowned for unlimited traditional Andhra vegetarian thalis and Sunday biryani.",
					bestTimeOrHours: "12:00 PM – 03:00 PM & 07:30 PM – 10:00 PM",
					travelTip: "Expect a lively local lunch crowd; service is remarkably brisk.",
					locationNote: "Ashoka Road"
				}
			],
			localDishes: [
				{
					name: "Chole Bhature",
					description: "Dark tea-spiced chickpea curry paired with puffed golden leavened flatbread and tangy amla pickle.",
					bestTimeOrHours: "Morning brunch 08:30 – 11:30 AM",
					travelTip: "Wash down with salted jeera lassi."
				},
				{
					name: "Old Delhi Bedmi Puri & Aloo Sabzi",
					description: "Crisp urad-dal spiced whole wheat puris served with bubbling hing-flavored potato curry and carrot pickle.",
					bestTimeOrHours: "Early morning 07:30 – 10:30 AM",
					travelTip: "Best paired with hot nagori halwa at Chawri Bazar corners."
				},
				{
					name: "Daulat Ki Chaat (Winter Special)",
					description: "Airy saffron-infused milk foam whipped overnight in winter dew and topped with pistachio and khoya.",
					bestTimeOrHours: "Winter mornings (Nov – Feb)",
					travelTip: "Look for brass-bowl vendors in Kinari Bazaar and Dariba Kalan."
				}
			]
		}
	},
	ajmer: {
		estimatedTravelTime: "2 to 2.5 hours by road from Jaipur",
		overview: "Set in a bowl of Aravalli hills around Ana Sagar Lake, Ajmer pairs centuries-old Sufi heritage, marble lakeside pavilions, and lively bazaar snacks.",
		travelTips: [
			"Dress modestly and cover your head when entering the Dargah Sharif courtyard; leave phones/cameras secure if crowded.",
			"Ana Sagar’s Baradari marble pavilions are calmest near sunset.",
			"Ajmer is just 35–40 minutes over Nag Pahar hills from Pushkar—ideal as a half-day stopover."
		],
		categories: {
			attractions: [
				{
					name: "Ajmer Sharif Dargah",
					description: "Revered 13th-century Sufi shrine of Khwaja Moinuddin Chishti featuring marble courtyards, silver doors, and qawwali evenings.",
					bestTimeOrHours: "05:00 AM – 09:00 PM (avoid peak Friday noon rush)",
					travelTip: "Use official shoe-keeping counters outside Nizam Gate.",
					locationNote: "Dargah Bazaar"
				},
				{
					name: "Adhai Din Ka Jhonpra",
					description: "Striking 12th-century Indo-Islamic sandstone arcade blending intricately carved pillars and towering arched screens.",
					bestTimeOrHours: "07:00 AM – 07:00 PM",
					travelTip: "Quiet morning architectural gem a 10-minute walk past Dargah Bazaar.",
					locationNote: "Lakhan Kothri"
				},
				{
					name: "Nareli Jain Temple",
					description: "Ornate white-and-pink marble Digambar Jain temple set peacefully among hills on Ajmer’s outskirts.",
					bestTimeOrHours: "06:30 AM – 07:30 PM",
					travelTip: "Great peaceful stop on the highway side toward Jaipur.",
					locationNote: "Nareli, 7 km east"
				}
			],
			hiddenGems: [{
				name: "Taragarh Hill Fort",
				description: "Steep winding hilltop fortress ruins above Ajmer offering sweeping panoramic views over the lake and city.",
				bestTimeOrHours: "Morning 07:30 – 10:30 AM",
				travelTip: "Take a local cab up the steep hill road rather than walking in heat.",
				locationNote: "Taragarh Hill"
			}, {
				name: "Soniji Ki Nasiyan (Red Temple)",
				description: "19th-century temple museum housing an intricate two-storey gold-plated wooden diorama of the Jain cosmos.",
				bestTimeOrHours: "08:30 AM – 04:30 PM",
				travelTip: "Modest entry fee for the Golden Hall gallery.",
				locationNote: "Prithviraj Marg"
			}],
			sightseeing: [{
				name: "Ana Sagar Lake & Baradari Pavilions",
				description: "12th-century artificial lake ringed by Mughal white marble pavilions built by Shah Jahan.",
				bestTimeOrHours: "05:00 PM – 07:00 PM sunset",
				travelTip: "Stroll the Chopati promenade along the water edge.",
				locationNote: "Ana Sagar Circular Road"
			}],
			restaurants: [{
				name: "Mango Masala",
				description: "Clean, reliable local vegetarian restaurant popular with families for North Indian curries, thalis, and chaat.",
				bestTimeOrHours: "11:00 AM – 11:00 PM",
				travelTip: "Easy sit-down lunch stop before heading over the hills to Pushkar.",
				locationNote: "Civil Lines"
			}, {
				name: "Shankar Chaat & Kadhi Kachori Stalls",
				description: "Naya Bazaar morning favorite serving crispy dal kachori ladled with hot spiced besan kadhi.",
				bestTimeOrHours: "07:30 AM – 02:00 PM",
				travelTip: "Try Ajmer’s signature kadhi kachori while walking Naya Bazaar.",
				locationNote: "Naya Bazaar / Station Road"
			}],
			localDishes: [{
				name: "Ajmer Kadhi Kachori",
				description: "Ajmer’s beloved street breakfast: crunchy moong-dal kachori drowned in hot, tangy turmeric-gram flour kadhi.",
				bestTimeOrHours: "07:30 AM – 11:00 AM",
				travelTip: "Ask for extra green chutney on top."
			}, {
				name: "Sohan Halwa",
				description: "Caramelized wheat, ghee, and saffron brittle studded with almonds and pistachios sold around Dargah Bazaar.",
				bestTimeOrHours: "Available all day",
				travelTip: "Packs well for long road trips in sealed tins."
			}]
		}
	},
	pushkar: {
		estimatedTravelTime: "35 to 45 minutes across Nag Pahar from Ajmer",
		overview: "Cradled around a sacred lake and 52 stone bathing ghats, Pushkar mixes peaceful temple bells, sunset hilltop ropeways, desert camel trails, and rooftop bakeries.",
		travelTips: [
			"Pushkar is strictly vegetarian and alcohol-free around the town and lake.",
			"Remove shoes and avoid photography directly at bathing rituals on sacred ghats.",
			"Catch the Savitri Mata ropeway 45 minutes before sunset for panoramic desert-and-lake vistas."
		],
		categories: {
			attractions: [{
				name: "Pushkar Lake & 52 Bathing Ghats",
				description: "Sacred oval lake ringed by whitewashed marble ghats where twilight lamps and chants reflect across calm water.",
				bestTimeOrHours: "Sunrise 06:15 AM or evening aarti 06:00 PM",
				travelTip: "Gau Ghat and Varaha Ghat are spacious and peaceful for evening reflection.",
				locationNote: "Central Pushkar"
			}, {
				name: "Jagatpita Brahma Mandir",
				description: "Rare 14th-century red-spired temple dedicated to Lord Brahma sitting just steps from the lakeside bazaar.",
				bestTimeOrHours: "06:00 AM – 08:30 PM",
				travelTip: "Lockers are available right outside for bags and phones.",
				locationNote: "Brahma Temple Road"
			}],
			hiddenGems: [{
				name: "Rangji Temple (Old & New)",
				description: "Striking South Indian Dravidian-style gopuram tower blended seamlessly with Rajput sandstone courtyards.",
				bestTimeOrHours: "06:00 AM – 07:00 PM",
				travelTip: "Notice the dramatic contrast between its Dravidian entrance and Rajasthan streets.",
				locationNote: "Sadar Bazaar"
			}, {
				name: "Old Pushkar Lake Dunes Walk",
				description: "Quiet golden sand dunes west of town offering peaceful sunset walks without fairground bustle.",
				bestTimeOrHours: "04:30 PM – 06:30 PM",
				travelTip: "Ideal 20-minute sunset stroll past the rose farms.",
				locationNote: "Western outskirts, Pushkar"
			}],
			sightseeing: [{
				name: "Savitri Mata Temple Hill & Ropeway",
				description: "Ratnagiri hill summit temple reachable by a quick 6-minute cable car with 360-degree views of Pushkar Lake and sand dunes.",
				bestTimeOrHours: "06:30 AM – 07:30 PM (best at sunset)",
				travelTip: "Buy round-trip ropeway tickets early if visiting on weekends.",
				locationNote: "Ratnagiri Hill"
			}],
			restaurants: [
				{
					name: "Sarweshwar Halwai (Malpua Lane)",
					description: "Traditional sweet shop famed for hot crisp rabri malpua fried fresh in ghee near the bazaar.",
					bestTimeOrHours: "08:00 AM – 09:00 PM",
					travelTip: "Ask for malpua topped warm with thick cardamom rabri.",
					locationNote: "Main Market / Halwai Gali"
				},
				{
					name: "Sunset Cafe (Jaipur Ghat)",
					description: "Breezy ghat-side terrace right above the water serving masala chai, falafel bowls, and panoramic dusk views.",
					bestTimeOrHours: "08:00 AM – 10:30 PM",
					travelTip: "Arrive by 05:30 PM for front-row sunset seats above Jaipur Ghat.",
					locationNote: "Jaipur Ghat"
				},
				{
					name: "Laughing Buddha Cafe",
					description: "Popular rooftop garden cafe offering wood-fired pizzas, hummus platters, and fresh rose-infused drinks.",
					bestTimeOrHours: "08:30 AM – 11:00 PM",
					travelTip: "Great relaxed dinner spot after evening ghat walks.",
					locationNote: "Panch Kund Road"
				}
			],
			localDishes: [{
				name: "Rabri Malpua",
				description: "Crisp, syrup-soaked wheat pancakes layered generously with rich saffron-pistachio reduced milk.",
				bestTimeOrHours: "Afternoon or evening treat",
				travelTip: "Pushkar’s most iconic sweet specialty—split one portion between two."
			}, {
				name: "Dal Baati & Rose Gulkand Lassi",
				description: "Wholesome baked wheat baati paired with fragrant rose-petal preserve lassi made from local Pushkar roses.",
				bestTimeOrHours: "Lunchtime",
				travelTip: "Look for fresh Damask rose gulkand shops in Sadar Bazaar."
			}]
		}
	}
};
var WIKIVOYAGE_SECTIONS_CACHE = /* @__PURE__ */ new Map();
function stripWikiMarkup(raw) {
	return String(raw || "").replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, "$1").replace(/'''?/g, "").replace(/<ref[^>]*>.*?<\/ref>/gs, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}
function parseTemplateParam(block, key) {
	const re = new RegExp(`\\|\\s*${key}\\s*=\\s*([^|\\n}]*)`, "i");
	const m = block.match(re);
	return m ? stripWikiMarkup(m[1]) : "";
}
function extractTopLevelTemplates(wikitext) {
	const blocks = [];
	let depth = 0;
	let start = -1;
	for (let i = 0; i < wikitext.length - 1; i++) if (wikitext[i] === "{" && wikitext[i + 1] === "{") {
		if (depth === 0) start = i;
		depth++;
		i++;
	} else if (wikitext[i] === "}" && wikitext[i + 1] === "}") {
		if (depth > 0) {
			depth--;
			if (depth === 0 && start !== -1) {
				blocks.push(wikitext.slice(start, i + 2));
				start = -1;
			}
		}
		i++;
	}
	return blocks;
}
function parseWikivoyageListings(wikitext, kindRegex, fallbackTitlePrefix) {
	const results = [];
	const blocks = extractTopLevelTemplates(wikitext);
	for (const block of blocks) {
		if (!kindRegex.test(block.slice(0, 28))) continue;
		const name = parseTemplateParam(block, "name");
		const content = parseTemplateParam(block, "content");
		if (!name || !content && !parseTemplateParam(block, "address")) continue;
		results.push({
			name,
			alt: parseTemplateParam(block, "alt"),
			address: parseTemplateParam(block, "address") || parseTemplateParam(block, "directions"),
			hours: parseTemplateParam(block, "hours"),
			price: parseTemplateParam(block, "price"),
			image: parseTemplateParam(block, "image"),
			content: content || `${name} listed on Wikivoyage travel guide.`
		});
	}
	if (results.length > 0) return results;
	const truncateClean = (txt, maxLen = 220) => {
		const t = txt.trim();
		if (t.length <= maxLen) return t;
		const sliced = t.slice(0, maxLen - 1);
		const lastSpace = sliced.lastIndexOf(" ");
		return `${(lastSpace > 80 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
	};
	const lines = wikitext.split("\n");
	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		if (!trimmed.startsWith("*")) continue;
		const boldOrLinkMatch = trimmed.replace(/^\*+\s*/, "").match(/^(?:'''([^']{2,70})'''|\[\[(?:[^|\]]*\|)?([^\]]{2,70})\]\])\s*(?:[-–—:,]\s*)?(.*)$/);
		if (boldOrLinkMatch) {
			const name = stripWikiMarkup(boldOrLinkMatch[1] || boldOrLinkMatch[2] || "");
			const desc = stripWikiMarkup(boldOrLinkMatch[3] || "");
			if (name.length >= 3 && !/^(file|image|category):/i.test(name)) results.push({
				name,
				alt: "",
				address: "",
				hours: "",
				price: "",
				image: "",
				content: desc.length >= 6 ? truncateClean(desc, 220) : `${name} (${fallbackTitlePrefix})`
			});
		}
	}
	if (results.length > 0) return results;
	const cleanProse = stripWikiMarkup(wikitext.replace(/^==+[^=]+==+/gm, "").replace(/\[\[(File|Image):[^\]]+\]\]/gi, "").replace(/\{\{[^}]*\}\}/g, ""));
	if (cleanProse.length >= 45) {
		const sentences = cleanProse.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 25);
		if (sentences.length > 0) {
			let summary = "";
			for (const s of sentences) {
				const candidate = summary ? `${summary} ${s}` : s;
				if (candidate.length <= 230) summary = candidate;
				else break;
			}
			if (!summary) summary = truncateClean(sentences[0], 220);
			results.push({
				name: fallbackTitlePrefix,
				alt: "",
				address: "",
				hours: "",
				price: "",
				image: "",
				content: summary
			});
		}
	}
	return results;
}
function buildPlaceTitleCandidates(raw) {
	const clean = raw.trim();
	if (!clean) return [];
	const primary = clean.split(/[,(|/]/)[0]?.trim() || clean;
	const stripped = primary.replace(/\b(beach|valley|hill station|fort|city|town|district|railway station|station|airport|bus stand|market|junction|sector\s*\d+)\b/gi, "").replace(/^(old|new|north|south|east|west|upper|lower|central|downtown)\s+/i, "").replace(/\s+/g, " ").trim();
	const out = [];
	for (const c of [
		clean,
		primary,
		stripped
	]) if (c && c.length >= 2 && !out.some((x) => x.toLowerCase() === c.toLowerCase())) out.push(c);
	return out;
}
async function parseWikivoyagePage(pageTitle, displayStopName, prevStopName, travelMode) {
	const secRes = await safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}&prop=sections|displaytitle&redirects=1&format=json`, 6e3);
	const sections = secRes?.parse?.sections || [];
	const resolvedTitle = stripWikiMarkup(String(secRes?.parse?.title || pageTitle));
	if (!sections.length) return null;
	const findSectionIndex = (pattern) => sections.find((s) => pattern.test(stripWikiMarkup(s.line).trim()))?.index;
	const seeIdx = findSectionIndex(/^(see|sights|attractions|landmarks|places to visit)$/i) || findSectionIndex(/^(other destinations|cities|districts|regions)$/i);
	const doIdx = findSectionIndex(/^(do|activities|experiences)$/i);
	const eatIdx = findSectionIndex(/^(eat|food|dining|restaurants|local food)$/i);
	const drinkIdx = findSectionIndex(/^(drink|cafes|coffee|nightlife|bars)$/i);
	const understandIdx = findSectionIndex(/^(understand|overview)$/i);
	if (!seeIdx && !doIdx && !eatIdx && !drinkIdx) return null;
	const sectionFetches = await Promise.all([
		seeIdx ? safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(resolvedTitle)}&prop=wikitext&section=${seeIdx}&format=json`, 6e3) : Promise.resolve(null),
		doIdx ? safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(resolvedTitle)}&prop=wikitext&section=${doIdx}&format=json`, 6e3) : Promise.resolve(null),
		eatIdx ? safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(resolvedTitle)}&prop=wikitext&section=${eatIdx}&format=json`, 6e3) : Promise.resolve(null),
		drinkIdx ? safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(resolvedTitle)}&prop=wikitext&section=${drinkIdx}&format=json`, 6e3) : Promise.resolve(null),
		understandIdx ? safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(resolvedTitle)}&prop=wikitext&section=${understandIdx}&format=json`, 6e3) : Promise.resolve(null)
	]);
	const seeRaw = String(sectionFetches[0]?.parse?.wikitext?.["*"] || "");
	const doRaw = String(sectionFetches[1]?.parse?.wikitext?.["*"] || "");
	const eatRaw = String(sectionFetches[2]?.parse?.wikitext?.["*"] || "");
	const drinkRaw = String(sectionFetches[3]?.parse?.wikitext?.["*"] || "");
	const understandRaw = String(sectionFetches[4]?.parse?.wikitext?.["*"] || "");
	const seeItems = parseWikivoyageListings(seeRaw, /^\{\{\s*(see|listing)/i, `${resolvedTitle} Landmarks & Sightseeing`);
	const doItems = parseWikivoyageListings(doRaw, /^\{\{\s*(do|listing)/i, `${resolvedTitle} Experiences & Trails`);
	const eatItems = parseWikivoyageListings(eatRaw, /^\{\{\s*(eat|drink|listing)/i, `${resolvedTitle} Local Dining`);
	const drinkItems = parseWikivoyageListings(drinkRaw, /^\{\{\s*(drink|eat|listing)/i, `${resolvedTitle} Cafes & Drinks`);
	const mergedFoodItems = [...eatItems];
	for (const item of drinkItems) {
		if (mergedFoodItems.length >= 4) break;
		if (!mergedFoodItems.some((e) => e.name.toLowerCase() === item.name.toLowerCase())) mergedFoodItems.push(item);
	}
	if (seeItems.length === 0 && mergedFoodItems.length === 0 && doItems.length === 0) return null;
	const toItem = (entry) => {
		const cleanContent = entry.content.slice(0, 220);
		return {
			name: entry.alt ? `${entry.name} (${entry.alt})` : entry.name,
			description: cleanContent,
			points: splitToBulletPoints(cleanContent),
			...entry.hours ? { bestTimeOrHours: entry.hours } : {},
			...entry.price ? { travelTip: `Entry / price note: ${entry.price}` } : {},
			...entry.address ? { locationNote: entry.address } : {}
		};
	};
	const attractions = seeItems.slice(0, 3).map(toItem);
	const hiddenGems = (seeItems.slice(3, 5).length > 0 ? seeItems.slice(3, 5) : doItems.slice(0, 2)).map(toItem);
	const sightseeing = (doItems.slice(0, 3).length > 0 ? doItems.slice(0, 3) : seeItems.slice(1, 3)).map(toItem);
	const restaurants = mergedFoodItems.slice(0, 4).map(toItem);
	const overviewLine = stripWikiMarkup(understandRaw.replace(/^==[^=]+==/m, "").split("\n").find((l) => l.trim().length > 40 && !l.startsWith("[")) || "").slice(0, 240) || `Verified travel highlights and local dining spots for ${resolvedTitle}.`;
	const wikivoyageUrl = `https://en.wikivoyage.org/wiki/${encodeURIComponent(resolvedTitle.replace(/\s+/g, "_"))}`;
	return {
		stopName: displayStopName,
		estimatedTravelTime: prevStopName ? `Arriving from ${prevStopName} via ${(travelMode || "road").replace("_", " ")}` : `Destination guide for ${resolvedTitle}`,
		overview: overviewLine,
		placesToVisit: [...attractions.map((a) => a.name), ...hiddenGems.map((h) => h.name)].slice(0, 5),
		localFood: restaurants.map((r) => r.name).slice(0, 4),
		categories: {
			attractions,
			hiddenGems,
			sightseeing,
			restaurants,
			localDishes: []
		},
		travelTips: ["Confirm seasonal opening hours locally before visiting temples, parks, or viewpoints.", "Check local transit or walking routes around central neighborhoods during busy hours."],
		groundingSources: [{
			title: `Wikivoyage: ${resolvedTitle}`,
			uri: wikivoyageUrl
		}],
		generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		source: "wikivoyage"
	};
}
async function fetchWikivoyageGuide(placeName, prevStopName, travelMode) {
	if (process.env.TRIPSPLIT_OFFLINE_TESTS === "1") return null;
	const cleanPlace = placeName.trim();
	const cacheHit = WIKIVOYAGE_SECTIONS_CACHE.get(cleanPlace.toLowerCase());
	if (cacheHit) return cacheHit;
	const triedTitles = /* @__PURE__ */ new Set();
	const tryParse = async (title) => {
		const key = title.trim().toLowerCase();
		if (!key || triedTitles.has(key)) return null;
		triedTitles.add(key);
		return parseWikivoyagePage(title.trim(), cleanPlace, prevStopName, travelMode);
	};
	for (const candidate of buildPlaceTitleCandidates(cleanPlace)) {
		const direct = await tryParse(candidate);
		if (direct) {
			WIKIVOYAGE_SECTIONS_CACHE.set(cleanPlace.toLowerCase(), direct);
			return direct;
		}
	}
	const searchHits = (await safeFetchJson(`https://en.wikivoyage.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanPlace)}&srlimit=3&format=json`, 6e3))?.query?.search || [];
	for (const hit of searchHits) {
		const title = String(hit?.title || "").trim();
		if (!title || /\b(phrasebook|itinerary|travel topic|disambiguation)\b/i.test(title)) continue;
		const found = await tryParse(title);
		if (found) {
			WIKIVOYAGE_SECTIONS_CACHE.set(cleanPlace.toLowerCase(), found);
			return found;
		}
	}
	const wpHits = (await safeFetchJson(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanPlace)}&srlimit=2&format=json`, 5e3))?.query?.search || [];
	for (const hit of wpHits) {
		const rawTitle = String(hit?.title || "").trim();
		const cleanTitle = rawTitle.split(/[,(]/)[0]?.trim() || rawTitle;
		if (!cleanTitle) continue;
		const found = await tryParse(cleanTitle);
		if (found) {
			WIKIVOYAGE_SECTIONS_CACHE.set(cleanPlace.toLowerCase(), found);
			return found;
		}
	}
	return null;
}
var NON_TOURIST_WP_PATTERN = /\b(constituency|election|lok sabha|vidhan sabha|assembly|tehsil|taluka|district|subdivision|block|municipality|municipal|cantonment|police|court|school|college|university|hospital|airport|railway station|bus stand|highway|expressway|nh\s*\d+|film|movie|album|song|episode|murder|attack|massacre|riot|earthquake|flood|population|census|demographics)\b/i;
async function fetchWikipediaGeoGuide(placeName, prevStopName, travelMode) {
	if (process.env.TRIPSPLIT_OFFLINE_TESTS === "1") return null;
	const cleanPlace = placeName.trim();
	const wpRes = await safeFetchJson(`https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(cleanPlace)}&gsrlimit=4&prop=coordinates|extracts|info&exintro=1&explaintext=1&exsentences=2&inprop=url`, 6e3);
	const geoPage = Object.values(wpRes?.query?.pages || {}).sort((a, b) => Number(a.index || 99) - Number(b.index || 99)).find((p) => p.coordinates?.[0]);
	let lat = geoPage?.coordinates?.[0]?.lat ?? null;
	let lon = geoPage?.coordinates?.[0]?.lon ?? null;
	let resolvedTitle = String(geoPage?.title || cleanPlace).trim();
	let pageUrl = String(geoPage?.fullurl || "").trim();
	let overview = String(geoPage?.extract || "").trim().slice(0, 220);
	if (lat === null || lon === null) {
		const nomRes = await safeFetchJson(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(cleanPlace)}&format=json&limit=2&addressdetails=1`, 5e3);
		const first = Array.isArray(nomRes) ? nomRes[0] : null;
		if (first && first.lat && first.lon) {
			lat = Number(first.lat);
			lon = Number(first.lon);
			resolvedTitle = String(first.name || cleanPlace).trim();
			overview = String(first.display_name || `Verified destination highlights around ${cleanPlace}`).slice(0, 220);
		}
	}
	if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
	const filteredLandmarks = ((await safeFetchJson(`https://en.wikipedia.org/w/api.php?action=query&format=json&list=geosearch&gscoord=${lat}|${lon}&gsradius=10000&gslimit=16`, 6e3))?.query?.geosearch || []).filter((h) => {
		const t = String(h.title || "").trim();
		if (!t || t.toLowerCase() === resolvedTitle.toLowerCase()) return false;
		return !NON_TOURIST_WP_PATTERN.test(t);
	}).slice(0, 8);
	if (filteredLandmarks.length === 0) return null;
	const toLandmarkItem = (hit) => {
		const title = String(hit.title || "").trim();
		const km = typeof hit.dist === "number" ? (hit.dist / 1e3).toFixed(1) : null;
		const locationNote = km ? `${km} km away` : resolvedTitle;
		return {
			name: title,
			description: `Nearby landmark around ${resolvedTitle}`,
			points: [`Located near ${resolvedTitle}`],
			locationNote
		};
	};
	const attractions = filteredLandmarks.slice(0, 3).map(toLandmarkItem);
	const hiddenGems = filteredLandmarks.slice(3, 6).map(toLandmarkItem);
	const sightseeing = filteredLandmarks.slice(6, 8).map(toLandmarkItem);
	const sources = [];
	if (pageUrl.startsWith("https://")) sources.push({
		title: `Wikipedia: ${resolvedTitle}`,
		uri: pageUrl
	});
	else sources.push({
		title: `Wikipedia: ${resolvedTitle}`,
		uri: `https://en.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/\s+/g, "_"))}`
	});
	return {
		stopName: cleanPlace,
		estimatedTravelTime: prevStopName ? `Arriving from ${prevStopName} via ${(travelMode || "road").replace("_", " ")}` : `Nearby places around ${resolvedTitle}`,
		overview: overview || `Verified landmarks and points of interest near ${resolvedTitle}.`,
		placesToVisit: [...attractions.map((a) => a.name), ...hiddenGems.map((h) => h.name)].slice(0, 5),
		localFood: [],
		categories: {
			attractions,
			hiddenGems,
			sightseeing,
			restaurants: [],
			localDishes: []
		},
		travelTips: ["Confirm local opening hours and seasonal road access before setting out.", "Ask local stays or cafes near the main market for fresh regional specialties."],
		groundingSources: sources,
		generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		source: "wikivoyage"
	};
}
function splitToBulletPoints(text) {
	if (!text) return [];
	const parts = text.replace(/^[•\-\*]\s*/gm, "").split(/(?<=[.!?])\s+|;\s*|\n+/).map((s) => s.trim().replace(/^[•\-\*]\s*/, "")).filter((s) => s.length > 4);
	return parts.length > 0 ? parts.slice(0, 3) : [text.trim()];
}
var GUIDE_RESPONSE_SCHEMA = {
	type: Type.OBJECT,
	properties: {
		estimatedTravelTime: { type: Type.STRING },
		overview: { type: Type.STRING },
		attractions: {
			type: Type.ARRAY,
			items: {
				type: Type.OBJECT,
				properties: {
					name: { type: Type.STRING },
					description: { type: Type.STRING },
					points: {
						type: Type.ARRAY,
						items: { type: Type.STRING }
					},
					bestTimeOrHours: { type: Type.STRING },
					travelTip: { type: Type.STRING },
					locationNote: { type: Type.STRING }
				},
				required: ["name", "description"]
			}
		},
		hiddenGems: {
			type: Type.ARRAY,
			items: {
				type: Type.OBJECT,
				properties: {
					name: { type: Type.STRING },
					description: { type: Type.STRING },
					points: {
						type: Type.ARRAY,
						items: { type: Type.STRING }
					},
					bestTimeOrHours: { type: Type.STRING },
					travelTip: { type: Type.STRING },
					locationNote: { type: Type.STRING }
				},
				required: ["name", "description"]
			}
		},
		sightseeing: {
			type: Type.ARRAY,
			items: {
				type: Type.OBJECT,
				properties: {
					name: { type: Type.STRING },
					description: { type: Type.STRING },
					points: {
						type: Type.ARRAY,
						items: { type: Type.STRING }
					},
					bestTimeOrHours: { type: Type.STRING },
					travelTip: { type: Type.STRING },
					locationNote: { type: Type.STRING }
				},
				required: ["name", "description"]
			}
		},
		restaurants: {
			type: Type.ARRAY,
			items: {
				type: Type.OBJECT,
				properties: {
					name: { type: Type.STRING },
					description: { type: Type.STRING },
					points: {
						type: Type.ARRAY,
						items: { type: Type.STRING }
					},
					bestTimeOrHours: { type: Type.STRING },
					travelTip: { type: Type.STRING },
					locationNote: { type: Type.STRING }
				},
				required: ["name", "description"]
			}
		},
		localDishes: {
			type: Type.ARRAY,
			items: {
				type: Type.OBJECT,
				properties: {
					name: { type: Type.STRING },
					description: { type: Type.STRING },
					points: {
						type: Type.ARRAY,
						items: { type: Type.STRING }
					},
					bestTimeOrHours: { type: Type.STRING },
					travelTip: { type: Type.STRING }
				},
				required: ["name", "description"]
			}
		},
		travelTips: {
			type: Type.ARRAY,
			items: { type: Type.STRING }
		}
	},
	required: [
		"estimatedTravelTime",
		"overview",
		"attractions",
		"hiddenGems",
		"sightseeing",
		"restaurants",
		"localDishes",
		"travelTips"
	]
};
function sanitizeItems(raw, max = 4) {
	if (!Array.isArray(raw)) return [];
	return raw.filter((x) => x && typeof x === "object" && typeof x.name === "string").slice(0, max).map((x) => {
		const name = String(x.name || "").trim().slice(0, 100);
		const desc = String(x.description || "").trim().slice(0, 120) || name;
		return {
			name,
			description: desc,
			points: Array.isArray(x.points) && x.points.length > 0 ? x.points.map((p) => String(p).trim()).filter(Boolean).slice(0, 2) : splitToBulletPoints(desc).slice(0, 1),
			...x.bestTimeOrHours ? { bestTimeOrHours: String(x.bestTimeOrHours).trim().slice(0, 60) } : {},
			...x.travelTip ? { travelTip: String(x.travelTip).trim().slice(0, 100) } : {},
			...x.locationNote ? { locationNote: String(x.locationNote).trim().slice(0, 60) } : {}
		};
	}).filter((item) => item.name.length > 0);
}
function parseJsonFromGeminiText(rawText) {
	const cleaned = rawText.trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
	if (!cleaned) return {};
	try {
		return JSON.parse(cleaned);
	} catch {
		const start = cleaned.indexOf("{");
		const end = cleaned.lastIndexOf("}");
		if (start !== -1 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
		throw new Error("INVALID_GEMINI_JSON");
	}
}
async function enrichCategoriesWithPhotos(categories, _destinationName, _allowNetwork) {
	return categories;
}
async function generateStopGuide(params) {
	const stopName = params.stopName.trim();
	const tripDestination = params.tripDestination.trim();
	const prevStopName = params.prevStopName?.trim() || "";
	const cacheKey = `${stopName.toLowerCase()}::${tripDestination.toLowerCase()}::${prevStopName.toLowerCase()}`;
	if (!params.forceRefresh) {
		const cachedRow = await getCachedStopGuide(cacheKey);
		if (cachedRow) {
			const ageMs = Date.now() - Date.parse(cachedRow.fetchedAt);
			if (Number.isFinite(ageMs) && ageMs < GUIDE_CACHE_TTL_MS) try {
				return {
					...JSON.parse(cachedRow.payloadJson),
					cached: true
				};
			} catch {}
		}
	}
	const apiKey = process.env.GEMINI_API_KEY;
	const hasRealKey = Boolean(apiKey && apiKey !== "MY_GEMINI_API_KEY" && apiKey.trim().length > 10);
	let aiFailureReason = null;
	if (hasRealKey && process.env.TRIPSPLIT_OFFLINE_TESTS !== "1") {
		const ai = new GoogleGenAI({ apiKey });
		const prompt = `You are a concise local travel curator. ${prevStopName ? `The group is traveling to "${stopName}" from "${prevStopName}" via ${(params.travelModeToNext || "road").replace("_", " ")} on the trip "${params.tripName}" (final destination: "${tripDestination}").` : `This is the departure or main stop "${stopName}" for the trip "${params.tripName}" heading to "${tripDestination}".`}

Use Google Search to verify real places and restaurants specifically in "${stopName}". Never invent fictional places or restaurants.

IMPORTANT STYLE RULE: Do NOT elaborate about attractions or food items. Keep every entry ultra-minimal and point-wise (just the real name and a brief 2-4 word location or label; no sentences or paragraphs).

Return ONLY a valid JSON object (plain text without markdown commentary, emojis, or em dashes) with these exact keys:
- estimatedTravelTime: brief transit time note (string)
- overview: 3-6 word summary of "${stopName}" (string)
- attractions: array of 3 objects { name, description, locationNote }
- hiddenGems: array of 2-3 objects { name, description, locationNote }
- sightseeing: array of 2-3 objects { name, description, locationNote }
- restaurants: array of 3 objects { name, description, locationNote }
- localDishes: array of 3 objects { name, description }
- travelTips: array of 2-3 short 1-line strings.`;
		const withTimeout = (promise, timeoutMs) => {
			let timer;
			return Promise.race([promise.finally(() => {
				if (timer) clearTimeout(timer);
			}), new Promise((_, reject) => {
				timer = setTimeout(() => reject(/* @__PURE__ */ new Error("GEMINI_TIMEOUT")), timeoutMs);
			})]);
		};
		const geminiModel = (process.env.GEMINI_MODEL || "gemini-2.5-flash").trim() || "gemini-2.5-flash";
		try {
			let response = null;
			let parsed = {};
			try {
				response = await withTimeout(ai.models.generateContent({
					model: geminiModel,
					contents: prompt,
					config: { tools: [{ googleSearch: {} }] }
				}), 15e3);
				parsed = parseJsonFromGeminiText(response.text || "{}");
			} catch {
				response = null;
				parsed = {};
			}
			const hasParsedContent = Array.isArray(parsed.attractions) || Array.isArray(parsed.restaurants) || Array.isArray(parsed.localDishes);
			if (!response || !hasParsedContent) {
				response = await withTimeout(ai.models.generateContent({
					model: geminiModel,
					contents: prompt,
					config: {
						responseMimeType: "application/json",
						responseSchema: GUIDE_RESPONSE_SCHEMA
					}
				}), 15e3);
				parsed = parseJsonFromGeminiText(response.text || "{}");
			}
			const categories = {
				attractions: sanitizeItems(parsed.attractions, 4),
				hiddenGems: sanitizeItems(parsed.hiddenGems, 3),
				sightseeing: sanitizeItems(parsed.sightseeing, 3),
				restaurants: sanitizeItems(parsed.restaurants, 4),
				localDishes: sanitizeItems(parsed.localDishes, 4)
			};
			const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
			const seenUris = /* @__PURE__ */ new Set();
			const groundingSources = [];
			for (const ch of rawChunks) {
				const uri = String(ch?.web?.uri || "").trim();
				const title = String(ch?.web?.title || uri).trim();
				if ((uri.startsWith("https://") || uri.startsWith("http://")) && !seenUris.has(uri)) {
					seenUris.add(uri);
					groundingSources.push({
						title: title.slice(0, 90),
						uri
					});
				}
			}
			await enrichCategoriesWithPhotos(categories, stopName, true);
			const placesToVisit = [...categories.attractions.map((a) => a.name), ...categories.hiddenGems.map((h) => h.name)].slice(0, 5);
			const localFood = [...categories.localDishes.map((d) => d.name), ...categories.restaurants.map((r) => r.name)].slice(0, 5);
			const result = {
				stopName,
				destinationContext: tripDestination,
				estimatedTravelTime: String(parsed.estimatedTravelTime || "Check local transit schedule"),
				overview: String(parsed.overview || "").trim(),
				placesToVisit,
				localFood,
				categories,
				travelTips: Array.isArray(parsed.travelTips) ? parsed.travelTips.map((t) => String(t).trim()).filter(Boolean).slice(0, 4) : [],
				groundingSources: groundingSources.slice(0, 5),
				generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
				cached: false,
				source: groundingSources.length > 0 ? "gemini-grounded" : "gemini"
			};
			await setCachedStopGuide(cacheKey, JSON.stringify(result));
			return result;
		} catch (err) {
			const msg = String(err?.message || err || "");
			if (msg.includes("GEMINI_TIMEOUT") || msg.toLowerCase().includes("timeout") || msg.toLowerCase().includes("aborted")) aiFailureReason = "Live Gemini AI request timed out.";
			else if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) aiFailureReason = "Live Gemini AI quota is temporarily exhausted (429).";
			else if (msg.includes("503") || msg.includes("UNAVAILABLE")) aiFailureReason = "Live Gemini AI service is experiencing high demand (503).";
			else if (msg.includes("403") || msg.includes("401") || msg.includes("API_KEY")) aiFailureReason = "Live Gemini API key requires authorization.";
			else aiFailureReason = "Live Gemini AI is temporarily unavailable.";
		}
	}
	const primaryCity = buildSearchCandidates(stopName)[0]?.toLowerCase() || stopName.toLowerCase();
	const baseCity = (stopName.split(/[,(|/]/)[0] || stopName).trim().toLowerCase();
	const findCuratedMatch = (text) => {
		const norm = text.trim().toLowerCase();
		if (CURATED_DESTINATION_GUIDES[norm]) return CURATED_DESTINATION_GUIDES[norm];
		for (const key of Object.keys(CURATED_DESTINATION_GUIDES)) if (new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(norm)) return CURATED_DESTINATION_GUIDES[key];
	};
	const exactCurated = CURATED_DESTINATION_GUIDES[primaryCity] || CURATED_DESTINATION_GUIDES[baseCity];
	const tokenCurated = exactCurated || findCuratedMatch(stopName);
	const wikivoyage = await fetchWikivoyageGuide(stopName, prevStopName || null, params.travelModeToNext || null);
	const curated = exactCurated || (!wikivoyage ? tokenCurated : void 0);
	if (curated) {
		const mapCategoryItems = (items) => items.map((item) => ({
			...item,
			points: item.points ? [...item.points] : splitToBulletPoints(item.description)
		}));
		const clonedCategories = {
			attractions: mapCategoryItems(curated.categories.attractions),
			hiddenGems: mapCategoryItems(curated.categories.hiddenGems),
			sightseeing: mapCategoryItems(curated.categories.sightseeing),
			restaurants: mapCategoryItems(curated.categories.restaurants),
			localDishes: mapCategoryItems(curated.categories.localDishes)
		};
		await enrichCategoriesWithPhotos(clonedCategories, stopName, true);
		const sources = wikivoyage?.groundingSources || [];
		const fallbackResult = {
			stopName,
			destinationContext: tripDestination,
			estimatedTravelTime: curated.estimatedTravelTime || (prevStopName ? `Estimated transit from ${prevStopName} via ${(params.travelModeToNext || "road").replace("_", " ")}` : `Destination guide · ${stopName}`),
			overview: curated.overview,
			placesToVisit: [...clonedCategories.attractions.map((a) => a.name), ...clonedCategories.hiddenGems.map((h) => h.name)].slice(0, 5),
			localFood: [...clonedCategories.localDishes.map((d) => d.name), ...clonedCategories.restaurants.map((r) => r.name)].slice(0, 5),
			categories: clonedCategories,
			travelTips: curated.travelTips,
			groundingSources: sources,
			generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
			cached: false,
			source: "curated-fallback",
			note: aiFailureReason ? `${aiFailureReason} Showing verified regional travel reference instead.` : "Showing verified regional travel reference."
		};
		await setCachedStopGuide(cacheKey, JSON.stringify(fallbackResult));
		return fallbackResult;
	}
	if (wikivoyage) {
		const mapCategoryItems = (items) => items.map((item) => ({
			...item,
			points: item.points ? [...item.points] : splitToBulletPoints(item.description)
		}));
		const voyCategories = {
			attractions: mapCategoryItems(wikivoyage.categories?.attractions || []),
			hiddenGems: mapCategoryItems(wikivoyage.categories?.hiddenGems || []),
			sightseeing: mapCategoryItems(wikivoyage.categories?.sightseeing || []),
			restaurants: mapCategoryItems(wikivoyage.categories?.restaurants || []),
			localDishes: mapCategoryItems(wikivoyage.categories?.localDishes || [])
		};
		await enrichCategoriesWithPhotos(voyCategories, stopName, true);
		const voyResult = {
			...wikivoyage,
			categories: voyCategories,
			destinationContext: tripDestination,
			note: aiFailureReason ? `${aiFailureReason} Showing live Wikivoyage travel listings instead.` : "Showing live Wikivoyage travel listings."
		};
		await setCachedStopGuide(cacheKey, JSON.stringify(voyResult));
		return voyResult;
	}
	const wikiGeo = await fetchWikipediaGeoGuide(stopName, prevStopName || null, params.travelModeToNext || null);
	if (wikiGeo) {
		const geoResult = {
			...wikiGeo,
			destinationContext: tripDestination,
			note: aiFailureReason ? `${aiFailureReason} Showing nearby verified Wikipedia landmarks instead.` : "Showing nearby verified Wikipedia landmarks."
		};
		await setCachedStopGuide(cacheKey, JSON.stringify(geoResult));
		return geoResult;
	}
	throw new GuideGenerationError(aiFailureReason ? `${aiFailureReason} Could not find verified listings for "${stopName}". Try using the nearest city or town name.` : `Could not find verified places or food listings for "${stopName}". Try using the nearest city or town name.`, 503);
}
// src/shared/shareUrl.ts
function normalizeBaseOrigin(raw) {
	const trimmed = String(raw || "").trim();
	if (!trimmed || trimmed === "MY_APP_URL" || trimmed.includes("MY_APP_URL")) return null;
	const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : /^([a-zA-Z0-9.-]+|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/.*)?$/.test(trimmed) ? `${/^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/.test(trimmed) ? "http" : "https"}://${trimmed}` : trimmed;
	try {
		const parsed = new URL(withScheme);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		return parsed.origin;
	} catch {
		return null;
	}
}
function isLoopbackHostname(hostname) {
	const lower = hostname.toLowerCase();
	return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]" || lower === "0.0.0.0" || lower.endsWith(".localhost");
}
function toAiStudioSharedOrigin(origin) {
	try {
		const parsed = new URL(origin);
		if (parsed.hostname.startsWith("ais-dev-")) {
			parsed.hostname = `ais-pre-${parsed.hostname.slice(8)}`;
			return parsed.origin;
		}
		return null;
	} catch {
		return null;
	}
}
// server/app.ts
var app = express();
app.use(express.json({ limit: "1mb" }));
app.use("/api", (req, res, next) => {
	res.setHeader("Cache-Control", "no-store");
	if (req.path === "/health") {
		ensureDbReady().then(() => next()).catch(next);
		return;
	}
	ensureDbReady().then(() => next()).catch(next);
});
var PORT = Number(process.env.PORT) || 3e3;
var SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
function isServerlessRuntime() {
	return process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
}
function asyncHandler(fn) {
	return (req, res, next) => {
		Promise.resolve(fn(req, res, next)).catch(next);
	};
}
function parseSafePositiveMinor(raw, currency = "INR") {
	if (raw === null || raw === void 0 || raw === "") return null;
	const num = Number(raw);
	const maxMinor = getMaxAmountMinor(currency);
	if (!Number.isFinite(num) || !Number.isSafeInteger(num) || num <= 0 || num > maxMinor) return null;
	return num;
}
function signMemberToken(tripId, memberId) {
	const payload = {
		tripId,
		memberId,
		exp: Date.now() + 6048e5
	};
	const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
	return `${encoded}.${crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url")}`;
}
function verifyMemberToken(token) {
	if (!token) return null;
	const parts = token.split(".");
	if (parts.length !== 2) return null;
	const [encoded, sig] = parts;
	const expectedSig = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
	if (sig.length !== expectedSig.length) return null;
	if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
	try {
		const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
		if (decoded.exp < Date.now()) return null;
		return decoded;
	} catch {
		return null;
	}
}
async function getAuthenticatedActor(req, tripId) {
	const authHeader = req.headers.authorization;
	const verified = verifyMemberToken(authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : void 0);
	if (!verified || verified.tripId !== tripId) return null;
	return await dbQueryOne(`SELECT id, name, role FROM members WHERE id = ? AND trip_id = ?`, [verified.memberId, tripId]) || null;
}
var sseClients = /* @__PURE__ */ new Map();
var hubSseClients = /* @__PURE__ */ new Set();
function safeSseWrite(clients, res, chunk) {
	try {
		res.write(chunk);
	} catch {
		clients.delete(res);
	}
}
async function broadcastTripsDirectory() {
	if (hubSseClients.size === 0) return;
	const summaries = await listTripSummaries();
	const payload = JSON.stringify({ trips: summaries });
	for (const res of Array.from(hubSseClients)) safeSseWrite(hubSseClients, res, `event: trips_update\ndata: ${payload}\n\n`);
}
async function broadcastTripUpdate(tripId, eventType, actorName) {
	await broadcastTripsDirectory();
	const clients = sseClients.get(tripId);
	if (!clients || clients.size === 0) return;
	const fullData = await getFullTripData(tripId);
	if (!fullData) return;
	const payload = JSON.stringify({
		type: eventType,
		actorName,
		version: fullData.trip.version,
		data: fullData
	});
	for (const res of Array.from(clients)) safeSseWrite(clients, res, `event: trip_update\ndata: ${payload}\n\n`);
}
function broadcastNotificationPing(tripId, recipientMemberId) {
	const payload = JSON.stringify({
		tripId,
		recipientMemberId
	});
	const tripClients = sseClients.get(tripId);
	if (tripClients) for (const res of Array.from(tripClients)) safeSseWrite(tripClients, res, `event: notification_ping\ndata: ${payload}\n\n`);
	for (const res of Array.from(hubSseClients)) safeSseWrite(hubSseClients, res, `event: notification_ping\ndata: ${payload}\n\n`);
}
var VALID_TRAVEL_MODES = /* @__PURE__ */ new Set([
	"car_cab",
	"bus",
	"train",
	"flight",
	"bike",
	"walking"
]);
var VALID_CATEGORIES = /* @__PURE__ */ new Set([
	"stay",
	"food",
	"transport",
	"activities",
	"shopping",
	"other"
]);
function generateJoinCode(name) {
	return `${name.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 3).padEnd(3, "X")}-${crypto.randomInt(1e3, 9999)}`;
}
async function bumpTripVersion(tripId) {
	await dbExecute(`UPDATE trips SET version = version + 1 WHERE id = ?`, [tripId]);
}
function getLanOrigins(port) {
	if (process.env.K_SERVICE || isServerlessRuntime()) return [];
	const interfaces = os.networkInterfaces();
	const privateLan = [];
	const otherLan = [];
	for (const entries of Object.values(interfaces)) {
		if (!entries) continue;
		for (const info of entries) {
			if (info.family !== "IPv4" || info.internal || !info.address) continue;
			if (info.address.startsWith("169.254.")) continue;
			const candidate = `http://${info.address}:${port}`;
			if (info.address.startsWith("192.168.") || info.address.startsWith("10.") || /^172\.(1[6-9]|2\d|3[0-1])\./.test(info.address)) privateLan.push(candidate);
			else otherLan.push(candidate);
		}
	}
	return Array.from(/* @__PURE__ */ new Set([...privateLan, ...otherLan]));
}
function getRequestOrigin(req) {
	const rawProto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim().toLowerCase();
	const proto = rawProto === "https" || rawProto === "http" ? rawProto : "http";
	const rawHost = String(req.headers["x-forwarded-host"] || req.get("host") || "").split(",")[0].trim();
	if (!rawHost || !/^[a-zA-Z0-9.\-:[\]]+$/.test(rawHost)) return null;
	return normalizeBaseOrigin(`${proto}://${rawHost}`);
}
var sharedHealthCache = /* @__PURE__ */ new Map();
async function isAiStudioSharedLive(sharedOrigin) {
	if (process.env.TRIPSPLIT_NO_LISTEN === "1") return false;
	try {
		const parsed = new URL(sharedOrigin);
		if (parsed.protocol !== "https:" || !parsed.hostname.startsWith("ais-pre-") || !parsed.hostname.endsWith(".run.app")) return false;
	} catch {
		return false;
	}
	const now = Date.now();
	const cached = sharedHealthCache.get(sharedOrigin);
	if (cached && now - cached.checkedAt < 25e3) return cached.live;
	try {
		const res = await fetch(`${sharedOrigin}/api/health`, {
			method: "GET",
			signal: AbortSignal.timeout(1200)
		});
		const json = res.ok ? await res.json().catch(() => null) : null;
		const live = Boolean(res.ok && json?.status === "ok");
		sharedHealthCache.set(sharedOrigin, {
			live,
			checkedAt: now
		});
		return live;
	} catch {
		sharedHealthCache.set(sharedOrigin, {
			live: false,
			checkedAt: now
		});
		return false;
	}
}
app.get("/api/health", (_req, res) => {
	res.json({
		status: "ok",
		storage: getStorageMode()
	});
});
app.get("/api/invite-config", asyncHandler(async (req, res) => {
	const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "";
	const vercelOrigin = vercelHost ? normalizeBaseOrigin(vercelHost.startsWith("http://") || vercelHost.startsWith("https://") ? vercelHost : `https://${vercelHost}`) : null;
	const envPublicOrigin = normalizeBaseOrigin(process.env.PUBLIC_URL || process.env.SHARED_APP_URL || "");
	const envAppOrigin = normalizeBaseOrigin(process.env.APP_URL || "") || vercelOrigin;
	const requestOrigin = getRequestOrigin(req);
	let effectivePort = PORT;
	if (requestOrigin) try {
		const parsedReq = new URL(requestOrigin);
		if (parsedReq.port) effectivePort = Number(parsedReq.port) || PORT;
	} catch {
		effectivePort = PORT;
	}
	const lanOrigins = getLanOrigins(effectivePort);
	const reqHost = requestOrigin ? new URL(requestOrigin).hostname : "";
	const appHost = envAppOrigin ? new URL(envAppOrigin).hostname : "";
	const pubHost = envPublicOrigin ? new URL(envPublicOrigin).hostname : "";
	const sharedAppOrigin = (requestOrigin ? toAiStudioSharedOrigin(requestOrigin) : null) || (envAppOrigin ? toAiStudioSharedOrigin(envAppOrigin) : null);
	let mode = "local";
	let isPubliclyAccessible = false;
	let recommendedOrigin = "";
	if (envPublicOrigin && !isLoopbackHostname(pubHost) && !pubHost.startsWith("ais-dev-")) {
		mode = "public";
		isPubliclyAccessible = true;
		recommendedOrigin = envPublicOrigin;
	} else if (requestOrigin && !isLoopbackHostname(reqHost) && !reqHost.startsWith("ais-dev-")) {
		mode = reqHost.startsWith("ais-pre-") ? "aistudio-shared" : "public";
		isPubliclyAccessible = true;
		recommendedOrigin = requestOrigin;
	} else if (envAppOrigin && !isLoopbackHostname(appHost) && !appHost.startsWith("ais-dev-")) {
		mode = appHost.startsWith("ais-pre-") ? "aistudio-shared" : "public";
		isPubliclyAccessible = true;
		recommendedOrigin = envAppOrigin;
	} else if (sharedAppOrigin) {
		if (await isAiStudioSharedLive(sharedAppOrigin)) {
			mode = "aistudio-shared";
			isPubliclyAccessible = true;
			recommendedOrigin = sharedAppOrigin;
		} else {
			mode = "preview-unpublished";
			isPubliclyAccessible = false;
			recommendedOrigin = "";
		}
	} else if (lanOrigins.length > 0) {
		mode = "lan";
		isPubliclyAccessible = false;
		recommendedOrigin = lanOrigins[0];
	} else {
		const isLocal = isLoopbackHostname(reqHost || appHost || "localhost");
		mode = isLocal ? "local" : "public";
		isPubliclyAccessible = !isLocal && Boolean(requestOrigin || envAppOrigin);
		recommendedOrigin = isLocal ? "" : requestOrigin || envAppOrigin || "";
	}
	const payload = {
		mode,
		isPubliclyAccessible,
		recommendedOrigin,
		sharedAppOrigin,
		lanOrigins,
		requestOrigin
	};
	res.json(payload);
}));
app.get("/api/trips", asyncHandler(async (_req, res) => {
	const summaries = await listTripSummaries();
	res.json({ trips: summaries });
}));
app.get("/api/trips/stream", (req, res) => {
	if (isServerlessRuntime()) {
		res.status(204).end();
		return;
	}
	res.setHeader("Content-Type", "text/event-stream");
	res.setHeader("Cache-Control", "no-cache, no-transform");
	res.setHeader("Connection", "keep-alive");
	res.setHeader("X-Accel-Buffering", "no");
	res.flushHeaders();
	hubSseClients.add(res);
	safeSseWrite(hubSseClients, res, `retry: 2000\nevent: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
	const keepalive = setInterval(() => {
		safeSseWrite(hubSseClients, res, ": ping\n\n");
	}, 15e3);
	req.on("close", () => {
		clearInterval(keepalive);
		hubSseClients.delete(res);
	});
});
function sanitizeUpiId(raw) {
	const cleaned = String(raw ?? "").trim().slice(0, 100);
	if (!cleaned) return "";
	if (!/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/.test(cleaned)) return null;
	return cleaned;
}
function sanitizeUpiQr(raw) {
	const cleaned = String(raw ?? "").trim();
	if (!cleaned) return "";
	if (cleaned.length > 45e4 || !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(cleaned)) return null;
	return cleaned;
}
app.post("/api/trips", asyncHandler(async (req, res) => {
	const body = req.body || {};
	const name = String(body.name || "").trim();
	const origin = String(body.origin || "").trim();
	const destination = String(body.destination || "").trim();
	const startDate = String(body.startDate || "").trim();
	const endDate = String(body.endDate || "").trim();
	const currency = String(body.currency || "INR").trim().toUpperCase();
	const creatorName = String(body.creatorName || "").trim();
	const creatorEmail = String(body.creatorEmail || "").trim().slice(0, 120);
	const creatorPhone = String(body.creatorPhone || "").trim().slice(0, 40);
	const creatorUpiId = sanitizeUpiId(body.creatorUpiId);
	const creatorUpiQr = sanitizeUpiQr(body.creatorUpiQr);
	const creatorContactNote = String(body.creatorContactNote || "").trim().slice(0, 140);
	const initialTravelMode = VALID_TRAVEL_MODES.has(body.initialTravelMode) ? body.initialTravelMode : "train";
	if (creatorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(creatorEmail)) {
		res.status(400).json({ error: "Enter a valid email address or leave email blank." });
		return;
	}
	if (creatorPhone && !/^[0-9+\-().\s]{6,30}$/.test(creatorPhone)) {
		res.status(400).json({ error: "Enter a valid phone number or leave phone blank." });
		return;
	}
	if (creatorUpiId === null) {
		res.status(400).json({ error: "Enter a valid UPI ID (e.g. name@bank) or leave it blank." });
		return;
	}
	if (creatorUpiQr === null) {
		res.status(400).json({ error: "UPI QR must be a valid PNG, JPEG, or WebP image under 300 KB." });
		return;
	}
	if (!name || !origin || !destination || !startDate || !endDate || !creatorName) {
		res.status(400).json({ error: "All trip fields and creator name are required." });
		return;
	}
	if (!isValidCalendarDate(startDate) || !isValidCalendarDate(endDate)) {
		res.status(400).json({ error: "Start and end dates must be real calendar dates in YYYY-MM-DD format." });
		return;
	}
	if (!isValidCurrencyCode(currency)) {
		res.status(400).json({ error: "Currency must be a valid 3-letter ISO currency code (e.g. INR, USD, EUR)." });
		return;
	}
	if (endDate < startDate) {
		res.status(400).json({ error: "End date cannot be earlier than start date." });
		return;
	}
	let joinCode = generateJoinCode(name);
	while (await getTripByIdOrCode(joinCode)) joinCode = generateJoinCode(name);
	const tripId = newId("trip");
	const adminId = newId("mem");
	const joinedAt = `${startDate}T08:00`;
	await runInTransaction(async () => {
		await dbExecute(`INSERT INTO trips (id, join_code, name, origin, destination, start_date, end_date, currency, status, version, created_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, NULL)`, [
			tripId,
			joinCode,
			name,
			origin,
			destination,
			startDate,
			endDate,
			currency,
			(/* @__PURE__ */ new Date()).toISOString()
		]);
		await dbExecute(`INSERT INTO members (id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note)
         VALUES (?, ?, ?, 'admin', 'active', ?, NULL, ?, ?, ?, ?, ?)`, [
			adminId,
			tripId,
			creatorName,
			joinedAt,
			creatorEmail,
			creatorPhone,
			creatorUpiId,
			creatorUpiQr,
			creatorContactNote
		]);
		await dbExecute(`INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
         VALUES (?, ?, 0, ?, 'origin', NULL, ?, 'Departure', '', ?)`, [
			newId("stp"),
			tripId,
			origin,
			`${startDate}T08:00`,
			initialTravelMode
		]);
		await dbExecute(`INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
         VALUES (?, ?, 1, ?, 'destination', ?, ?, 'Arrival', '', NULL)`, [
			newId("stp"),
			tripId,
			destination,
			`${endDate}T12:00`,
			`${endDate}T18:00`
		]);
		await logAudit(tripId, creatorName, "Trip created", `Created ${name} (${origin} to ${destination})`);
	});
	const data = await getFullTripData(tripId);
	const token = signMemberToken(tripId, adminId);
	if (process.env.TRIPSPLIT_NO_LISTEN !== "1" && !isServerlessRuntime()) resolveDestinationImage(destination).catch(() => void 0);
	await broadcastTripsDirectory();
	res.status(201).json({
		data,
		memberId: adminId,
		token
	});
}));
app.get("/api/trips/:idOrCode/version", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	res.json({ version: trip.version });
}));
app.get("/api/trips/:idOrCode", asyncHandler(async (req, res) => {
	const data = await getFullTripData(req.params.idOrCode);
	if (!data) {
		const storage = getStorageMode();
		res.status(404).json({ error: storage === "sqlite-ephemeral" ? "Trip not found on this serverless instance. Connect a PostgreSQL DATABASE_URL in Vercel Storage so created trips persist across shared invite links." : "Trip not found. Check the join code and try again." });
		return;
	}
	res.json({ data });
}));
app.get("/api/trips/:idOrCode/stream", asyncHandler(async (req, res) => {
	if (isServerlessRuntime()) {
		res.status(204).end();
		return;
	}
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	res.setHeader("Content-Type", "text/event-stream");
	res.setHeader("Cache-Control", "no-cache, no-transform");
	res.setHeader("Connection", "keep-alive");
	res.setHeader("X-Accel-Buffering", "no");
	res.flushHeaders();
	if (!sseClients.has(trip.id)) sseClients.set(trip.id, /* @__PURE__ */ new Set());
	const set = sseClients.get(trip.id);
	set.add(res);
	safeSseWrite(set, res, `retry: 2000\nevent: connected\ndata: ${JSON.stringify({
		tripId: trip.id,
		version: trip.version
	})}\n\n`);
	const keepalive = setInterval(() => {
		safeSseWrite(set, res, ": ping\n\n");
	}, 15e3);
	req.on("close", () => {
		clearInterval(keepalive);
		set.delete(res);
	});
}));
app.post("/api/trips/:idOrCode/session", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const member = await dbQueryOne(`SELECT id, name, role FROM members WHERE id = ? AND trip_id = ?`, [String(req.body?.memberId || "").trim(), trip.id]);
	if (!member) {
		res.status(404).json({ error: "Member not found in this trip." });
		return;
	}
	const token = signMemberToken(trip.id, member.id);
	res.json({
		memberId: member.id,
		token
	});
}));
app.post("/api/trips/:idOrCode/join", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "No trip matches that join code." });
		return;
	}
	const name = String(req.body?.name || "").trim();
	if (!name) {
		res.status(400).json({ error: "Please enter your name to join the trip." });
		return;
	}
	const email = String(req.body?.email || "").trim().slice(0, 120);
	const existingByName = await dbQueryOne(`SELECT id, name, role, status, joined_at FROM members WHERE trip_id = ? AND LOWER(name) = LOWER(?)`, [trip.id, name]);
	if (existingByName) {
		res.status(409).json({
			duplicate: true,
			existingMember: {
				id: existingByName.id,
				name: existingByName.name,
				role: existingByName.role,
				status: existingByName.status
			},
			error: `A traveler named "${existingByName.name}" is already registered in this trip. Continue as ${existingByName.name} or use a distinct name.`
		});
		return;
	}
	if (email) {
		const existingByEmail = await dbQueryOne(`SELECT id, name, role, status FROM members WHERE trip_id = ? AND email != '' AND LOWER(email) = LOWER(?)`, [trip.id, email]);
		if (existingByEmail) {
			res.status(409).json({
				duplicate: true,
				existingMember: {
					id: existingByEmail.id,
					name: existingByEmail.name,
					role: existingByEmail.role,
					status: existingByEmail.status
				},
				error: `That email is already registered under "${existingByEmail.name}". Continue as ${existingByEmail.name} instead of creating a duplicate.`
			});
			return;
		}
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "This trip is closed and no longer accepting new members." });
		return;
	}
	const joinedAtRaw = String(req.body?.joinedAt || "").trim();
	const nowLocal = (/* @__PURE__ */ new Date()).toISOString().slice(0, 16);
	if (joinedAtRaw && !isValidDateTimeInput(joinedAtRaw)) {
		res.status(400).json({ error: "Invalid join date/time. Enter a real calendar date and 24-hour time." });
		return;
	}
	const joinedAt = joinedAtRaw ? normalizeDateTimeInput(joinedAtRaw, "09:00") || nowLocal : nowLocal;
	const phone = String(req.body?.phone || "").trim().slice(0, 40);
	const upiId = sanitizeUpiId(req.body?.upiId);
	const upiQr = sanitizeUpiQr(req.body?.upiQr);
	const contactNote = String(req.body?.contactNote || "").trim().slice(0, 140);
	if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		res.status(400).json({ error: "Enter a valid email address or leave email blank." });
		return;
	}
	if (phone && !/^[0-9+\-().\s]{6,30}$/.test(phone)) {
		res.status(400).json({ error: "Enter a valid phone number or leave phone blank." });
		return;
	}
	if (upiId === null) {
		res.status(400).json({ error: "Enter a valid UPI ID (e.g. name@bank) or leave it blank." });
		return;
	}
	if (upiQr === null) {
		res.status(400).json({ error: "UPI QR must be a valid PNG, JPEG, or WebP image under 300 KB." });
		return;
	}
	const memberId = newId("mem");
	await runInTransaction(async () => {
		await dbExecute(`INSERT INTO members (id, trip_id, name, role, status, joined_at, left_at, email, phone, upi_id, upi_qr, contact_note)
         VALUES (?, ?, ?, 'member', 'active', ?, NULL, ?, ?, ?, ?, ?)`, [
			memberId,
			trip.id,
			name,
			joinedAt,
			email,
			phone,
			upiId,
			upiQr,
			contactNote
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, name, "Member joined", `${name} joined on ${joinedAt.replace("T", " ")}`);
	});
	const data = await getFullTripData(trip.id);
	const token = signMemberToken(trip.id, memberId);
	await broadcastTripUpdate(trip.id, "member_joined", name);
	res.status(201).json({
		data,
		memberId,
		token,
		reconnected: false
	});
}));
app.patch("/api/trips/:idOrCode/members/:memberId", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to update member status." });
		return;
	}
	const target = await dbQueryOne(`SELECT id, name, role, status, joined_at, left_at FROM members WHERE id = ? AND trip_id = ?`, [req.params.memberId, trip.id]);
	if (!target) {
		res.status(404).json({ error: "Member not found." });
		return;
	}
	if (typeof req.body?.expectedVersion === "number" && req.body.expectedVersion !== trip.version) {
		res.status(409).json({
			error: "Trip member list was updated by another user. Synced latest state.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const nextStatus = req.body?.status;
	const nextRole = req.body?.role;
	const leftAtRaw = req.body?.leftAt;
	const joinedAtRaw = req.body?.joinedAt;
	const recalculateLaterExpenses = req.body?.recalculateLaterExpenses !== false;
	if (nextRole && actor.role !== "admin") {
		res.status(403).json({ error: "Only a Trip Admin can change member roles." });
		return;
	}
	if (actor.role !== "admin" && actor.id !== String(target.id)) {
		res.status(403).json({ error: "You can only mark yourself as left/inactive unless you are a Trip Admin." });
		return;
	}
	if (nextStatus && nextStatus !== "active" && nextStatus !== "left") {
		res.status(400).json({ error: "Invalid member status specified." });
		return;
	}
	if (nextRole && nextRole !== "admin" && nextRole !== "member") {
		res.status(400).json({ error: "Invalid role specified." });
		return;
	}
	if (joinedAtRaw !== void 0 && joinedAtRaw !== "" && !isValidDateTimeInput(joinedAtRaw)) {
		res.status(400).json({ error: "Invalid join date/time. Enter a real calendar date and 24-hour time." });
		return;
	}
	if (leftAtRaw !== void 0 && leftAtRaw !== "" && !isValidDateTimeInput(leftAtRaw)) {
		res.status(400).json({ error: "Invalid leave date/time. Enter a real calendar date and 24-hour time." });
		return;
	}
	if (trip.status === "closed" && (nextStatus || leftAtRaw || joinedAtRaw)) {
		res.status(400).json({ error: "Trip is closed. Reopen the trip to modify active/left dates." });
		return;
	}
	if (nextRole === "member" && target.role === "admin") {
		const adminCount = await dbQueryOne(`SELECT COUNT(*) AS cnt FROM members WHERE trip_id = ? AND role = 'admin'`, [trip.id]);
		if (Number(adminCount?.cnt || 0) <= 1) {
			res.status(400).json({ error: "A trip must retain at least one Trip Admin." });
			return;
		}
	}
	const candidateJoinedAt = joinedAtRaw && isValidDateTimeInput(joinedAtRaw) ? normalizeDateTimeInput(joinedAtRaw, "09:00") || String(target.joined_at) : String(target.joined_at);
	const candidateLeftAt = nextStatus === "active" ? null : nextStatus === "left" || req.body?.status === void 0 && String(target.status) === "left" && leftAtRaw ? leftAtRaw && isValidDateTimeInput(leftAtRaw) ? normalizeDateTimeInput(leftAtRaw, "18:00") || (/* @__PURE__ */ new Date()).toISOString().slice(0, 16) : (/* @__PURE__ */ new Date()).toISOString().slice(0, 16) : target.left_at ? String(target.left_at) : null;
	if (candidateLeftAt && parseDateToMs(candidateLeftAt) < parseDateToMs(candidateJoinedAt)) {
		res.status(400).json({ error: "Leave date and time cannot be earlier than join date and time." });
		return;
	}
	let adjustedExpensesCount = 0;
	let skippedCustomCount = 0;
	let finalStatus = String(target.status);
	let finalLeftAt = target.left_at ? String(target.left_at) : null;
	await runInTransaction(async () => {
		const targetId = String(target.id);
		const updatedRole = nextRole || String(target.role);
		const updatedStatus = nextStatus || (candidateLeftAt && nextStatus === void 0 && leftAtRaw ? "left" : String(target.status));
		const updatedLeftAt = candidateLeftAt;
		const updatedJoinedAt = candidateJoinedAt;
		await dbExecute(`UPDATE members SET role = ?, status = ?, joined_at = ?, left_at = ? WHERE id = ?`, [
			updatedRole,
			updatedStatus,
			updatedJoinedAt,
			updatedLeftAt,
			targetId
		]);
		if (updatedStatus === "left" && updatedLeftAt && recalculateLaterExpenses) {
			const expenseRows = await dbQueryAll(`SELECT id, amount_minor, expense_date, is_fixed_advance, split_type, included_override_ids
           FROM expenses WHERE trip_id = ?`, [trip.id]);
			const nowIso = (/* @__PURE__ */ new Date()).toISOString();
			const updatedMemberSnapshot = {
				id: targetId,
				tripId: trip.id,
				name: String(target.name),
				role: updatedRole,
				status: "left",
				joinedAt: updatedJoinedAt,
				leftAt: updatedLeftAt,
				email: "",
				phone: "",
				upiId: "",
				upiQr: "",
				contactNote: ""
			};
			for (const exp of expenseRows) {
				const win = getMemberWindowStatus(updatedMemberSnapshot, exp.expense_date);
				if (!(!win.eligible && Boolean(win.reason?.startsWith("Left")))) continue;
				let overrides = [];
				try {
					const parsed = JSON.parse(exp.included_override_ids || "[]");
					if (Array.isArray(parsed)) overrides = parsed.map(String);
				} catch {
					overrides = [];
				}
				if (overrides.includes(targetId)) continue;
				const splitRows = await dbQueryAll(`SELECT member_id FROM expense_splits WHERE expense_id = ?`, [exp.id]);
				if (!splitRows.some((s) => s.member_id === targetId)) continue;
				const isFixed = Boolean(Number(exp.is_fixed_advance));
				if (isFixed || exp.split_type !== "equal") {
					if (!isFixed) skippedCustomCount += 1;
					continue;
				}
				const remainingIds = splitRows.map((s) => s.member_id).filter((id) => id !== targetId);
				if (remainingIds.length === 0) {
					skippedCustomCount += 1;
					continue;
				}
				const newSplits = computeEqualSplits(Number(exp.amount_minor), remainingIds);
				await dbExecute(`DELETE FROM expense_splits WHERE expense_id = ?`, [exp.id]);
				for (const sp of newSplits) await dbExecute(`INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`, [
					newId("spl"),
					exp.id,
					sp.memberId,
					sp.amountMinor
				]);
				await dbExecute(`UPDATE expenses SET updated_at = ? WHERE id = ?`, [nowIso, exp.id]);
				adjustedExpensesCount += 1;
			}
		}
		finalStatus = updatedStatus;
		finalLeftAt = updatedLeftAt;
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Member updated", `${target.name}: role=${updatedRole}, status=${updatedStatus}${updatedLeftAt ? ` (left ${updatedLeftAt.replace("T", " ")})` : ""}${adjustedExpensesCount > 0 ? `; excluded from ${adjustedExpensesCount} later expense(s)` : ""}`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "member_updated", actor.name);
	let notice;
	if (finalStatus === "left" && finalLeftAt) {
		notice = `${target.name} marked left/inactive from ${finalLeftAt.replace("T", " ")}.`;
		if (adjustedExpensesCount > 0) notice += ` Removed from ${adjustedExpensesCount} later equal expense(s) and updated balances.`;
		if (skippedCustomCount > 0) notice += ` ${skippedCustomCount} exact-split or sole-payer later expense(s) kept as entered.`;
	} else if (nextStatus === "active") notice = `${target.name} is marked active again for upcoming expenses.`;
	res.json({
		data,
		notice
	});
}));
app.patch("/api/trips/:idOrCode/members/:memberId/contact", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to update contact details." });
		return;
	}
	const target = await dbQueryOne(`SELECT id, name FROM members WHERE id = ? AND trip_id = ?`, [req.params.memberId, trip.id]);
	if (!target) {
		res.status(404).json({ error: "Member not found." });
		return;
	}
	if (actor.id !== target.id && actor.role !== "admin") {
		res.status(403).json({ error: "You can only edit your own contact info unless you are a Trip Admin." });
		return;
	}
	const email = String(req.body?.email ?? "").trim().slice(0, 120);
	const phone = String(req.body?.phone ?? "").trim().slice(0, 40);
	const upiId = sanitizeUpiId(req.body?.upiId);
	const upiQr = sanitizeUpiQr(req.body?.upiQr);
	const contactNote = String(req.body?.contactNote ?? "").trim().slice(0, 140);
	if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		res.status(400).json({ error: "Enter a valid email address or leave it blank." });
		return;
	}
	if (phone && !/^[0-9+\-().\s]{6,30}$/.test(phone)) {
		res.status(400).json({ error: "Enter a valid phone number (6 to 30 digits/symbols) or leave blank." });
		return;
	}
	if (upiId === null) {
		res.status(400).json({ error: "Enter a valid UPI ID (e.g. name@bank) or leave it blank." });
		return;
	}
	if (upiQr === null) {
		res.status(400).json({ error: "UPI QR must be a valid PNG, JPEG, or WebP image under 300 KB." });
		return;
	}
	await runInTransaction(async () => {
		await dbExecute(`UPDATE members SET email = ?, phone = ?, upi_id = ?, upi_qr = ?, contact_note = ? WHERE id = ? AND trip_id = ?`, [
			email,
			phone,
			upiId,
			upiQr,
			contactNote,
			target.id,
			trip.id
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Contact updated", `Updated contact info for ${target.name}`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "member_contact_updated", actor.name);
	res.json({ data });
}));
app.post("/api/trips/:idOrCode/messages", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to message group members." });
		return;
	}
	const messageBody = String(req.body?.body || "").trim();
	if (!messageBody) {
		res.status(400).json({ error: "Message text cannot be empty." });
		return;
	}
	if (messageBody.length > 500) {
		res.status(400).json({ error: "Keep messages concise (under 500 characters)." });
		return;
	}
	const recipientIdRaw = req.body?.recipientMemberId ? String(req.body.recipientMemberId).trim() : null;
	let recipientName = null;
	if (recipientIdRaw) {
		const recipient = await dbQueryOne(`SELECT id, name FROM members WHERE id = ? AND trip_id = ?`, [recipientIdRaw, trip.id]);
		if (!recipient) {
			res.status(404).json({ error: "Selected recipient is not part of this trip." });
			return;
		}
		recipientName = recipient.name;
	}
	await runInTransaction(async () => {
		await dbExecute(`INSERT INTO trip_messages (id, trip_id, sender_member_id, recipient_member_id, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`, [
			newId("msg"),
			trip.id,
			actor.id,
			recipientIdRaw,
			messageBody,
			(/* @__PURE__ */ new Date()).toISOString()
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, recipientName ? "Direct message" : "Group note", recipientName ? `Sent note to ${recipientName}` : `Posted group note (${messageBody.slice(0, 60)}${messageBody.length > 60 ? "..." : ""})`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "message_posted", actor.name);
	res.status(201).json({ data });
}));
app.post("/api/trips/:idOrCode/polls", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to create a poll." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Trip is closed. Reopen the trip to create new polls." });
		return;
	}
	const question = String(req.body?.question || "").trim();
	const stopName = String(req.body?.stopName || "").trim().slice(0, 80);
	const allowMultiple = Boolean(req.body?.allowMultiple);
	const rawOptions = Array.isArray(req.body?.options) ? req.body.options : [];
	if (!question) {
		res.status(400).json({ error: "Poll question is required." });
		return;
	}
	if (question.length > 180) {
		res.status(400).json({ error: "Poll question must be 180 characters or fewer." });
		return;
	}
	const seenLabels = /* @__PURE__ */ new Set();
	const cleanOptions = [];
	for (const item of rawOptions) {
		const label = String(item || "").trim().slice(0, 100);
		if (!label) continue;
		const key = label.toLowerCase();
		if (seenLabels.has(key)) continue;
		seenLabels.add(key);
		cleanOptions.push(label);
	}
	if (cleanOptions.length < 2) {
		res.status(400).json({ error: "Add at least 2 distinct activity options for members to vote on." });
		return;
	}
	if (cleanOptions.length > 8) {
		res.status(400).json({ error: "Polls support up to 8 activity options." });
		return;
	}
	const pollId = newId("poll");
	const nowIso = (/* @__PURE__ */ new Date()).toISOString();
	await runInTransaction(async () => {
		await dbExecute(`INSERT INTO trip_polls (id, trip_id, question, stop_name, allow_multiple, status, created_by_member_id, created_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`, [
			pollId,
			trip.id,
			question,
			stopName,
			allowMultiple ? 1 : 0,
			actor.id,
			nowIso
		]);
		for (let idx = 0; idx < cleanOptions.length; idx += 1) await dbExecute(`INSERT INTO trip_poll_options (id, poll_id, position, label) VALUES (?, ?, ?, ?)`, [
			newId("popt"),
			pollId,
			idx,
			cleanOptions[idx]
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Poll created", `${question} (${cleanOptions.length} options${stopName ? `, ${stopName}` : ""})`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "poll_created", actor.name);
	res.status(201).json({
		data,
		pollId
	});
}));
app.post("/api/trips/:idOrCode/polls/:pollId/vote", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to vote on polls." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Trip is closed. Polls are locked." });
		return;
	}
	const poll = await dbQueryOne(`SELECT id, question, allow_multiple, status FROM trip_polls WHERE id = ? AND trip_id = ?`, [req.params.pollId, trip.id]);
	if (!poll) {
		res.status(404).json({ error: "Poll not found." });
		return;
	}
	if (poll.status === "closed") {
		res.status(400).json({ error: "This poll is closed. Reopen it to change votes." });
		return;
	}
	const optionId = String(req.body?.optionId || "").trim();
	if (!optionId) {
		res.status(400).json({ error: "Select an activity option to vote." });
		return;
	}
	const option = await dbQueryOne(`SELECT id, label FROM trip_poll_options WHERE id = ? AND poll_id = ?`, [optionId, poll.id]);
	if (!option) {
		res.status(404).json({ error: "Selected poll option was not found." });
		return;
	}
	const allowMultiple = Boolean(Number(poll.allow_multiple));
	await runInTransaction(async () => {
		const existingVote = await dbQueryOne(`SELECT id FROM trip_poll_votes WHERE poll_id = ? AND option_id = ? AND member_id = ?`, [
			poll.id,
			option.id,
			actor.id
		]);
		if (!allowMultiple) {
			await dbExecute(`DELETE FROM trip_poll_votes WHERE poll_id = ? AND member_id = ?`, [poll.id, actor.id]);
			if (!existingVote) await dbExecute(`INSERT INTO trip_poll_votes (id, poll_id, option_id, member_id, created_at) VALUES (?, ?, ?, ?, ?)`, [
				newId("pvot"),
				poll.id,
				option.id,
				actor.id,
				(/* @__PURE__ */ new Date()).toISOString()
			]);
		} else if (existingVote) await dbExecute(`DELETE FROM trip_poll_votes WHERE id = ?`, [existingVote.id]);
		else await dbExecute(`INSERT INTO trip_poll_votes (id, poll_id, option_id, member_id, created_at) VALUES (?, ?, ?, ?, ?)`, [
			newId("pvot"),
			poll.id,
			option.id,
			actor.id,
			(/* @__PURE__ */ new Date()).toISOString()
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, existingVote ? "Poll vote removed" : "Poll vote cast", `${option.label} — "${poll.question}"`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "poll_voted", actor.name);
	res.json({ data });
}));
app.patch("/api/trips/:idOrCode/polls/:pollId", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to update polls." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Trip is closed. Reopen the trip to update polls." });
		return;
	}
	const poll = await dbQueryOne(`SELECT id, question, status, created_by_member_id FROM trip_polls WHERE id = ? AND trip_id = ?`, [req.params.pollId, trip.id]);
	if (!poll) {
		res.status(404).json({ error: "Poll not found." });
		return;
	}
	if (actor.role !== "admin" && poll.created_by_member_id !== actor.id) {
		res.status(403).json({ error: "Only the poll creator or a Trip Admin can close or reopen this poll." });
		return;
	}
	const nextStatus = req.body?.status;
	if (nextStatus !== "open" && nextStatus !== "closed") {
		res.status(400).json({ error: "Poll status must be open or closed." });
		return;
	}
	await runInTransaction(async () => {
		await dbExecute(`UPDATE trip_polls SET status = ? WHERE id = ?`, [nextStatus, poll.id]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, nextStatus === "closed" ? "Poll closed" : "Poll reopened", poll.question);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "poll_updated", actor.name);
	res.json({ data });
}));
app.delete("/api/trips/:idOrCode/polls/:pollId", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to delete polls." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Trip is closed. Reopen the trip to delete polls." });
		return;
	}
	const poll = await dbQueryOne(`SELECT id, question, created_by_member_id FROM trip_polls WHERE id = ? AND trip_id = ?`, [req.params.pollId, trip.id]);
	if (!poll) {
		res.status(404).json({ error: "Poll not found." });
		return;
	}
	if (actor.role !== "admin" && poll.created_by_member_id !== actor.id) {
		res.status(403).json({ error: "Only the poll creator or a Trip Admin can delete this poll." });
		return;
	}
	await runInTransaction(async () => {
		await dbExecute(`DELETE FROM trip_polls WHERE id = ?`, [poll.id]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Poll deleted", poll.question);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "poll_deleted", actor.name);
	res.json({ data });
}));
app.patch("/api/trips/:idOrCode", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor || actor.role !== "admin") {
		res.status(403).json({ error: "Only a Trip Admin can modify trip settings or close the trip." });
		return;
	}
	if (typeof req.body?.expectedVersion === "number" && req.body.expectedVersion !== trip.version) {
		res.status(409).json({
			error: "Trip was updated by another member. Synced latest state.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const nextStatus = req.body?.status;
	const nextName = req.body?.name !== void 0 ? String(req.body.name).trim() : trip.name;
	const nextCurrency = req.body?.currency ? String(req.body.currency).trim().toUpperCase() : trip.currency;
	const nextStart = req.body?.startDate ? String(req.body.startDate).trim() : trip.startDate;
	const nextEnd = req.body?.endDate ? String(req.body.endDate).trim() : trip.endDate;
	if (nextStatus && nextStatus !== "active" && nextStatus !== "closed") {
		res.status(400).json({ error: "Trip status must be active or closed." });
		return;
	}
	if (!nextName) {
		res.status(400).json({ error: "Trip name cannot be empty." });
		return;
	}
	if (!isValidCurrencyCode(nextCurrency)) {
		res.status(400).json({ error: "Currency must be a valid 3-letter ISO currency code." });
		return;
	}
	if (!isValidCalendarDate(nextStart) || !isValidCalendarDate(nextEnd)) {
		res.status(400).json({ error: "Start and end dates must be real calendar dates in YYYY-MM-DD format." });
		return;
	}
	if (nextEnd < nextStart) {
		res.status(400).json({ error: "End date cannot be earlier than start date." });
		return;
	}
	await runInTransaction(async () => {
		const status = nextStatus || trip.status;
		const closedAt = status === "closed" ? trip.closedAt || (/* @__PURE__ */ new Date()).toISOString() : null;
		await dbExecute(`UPDATE trips SET name = ?, currency = ?, start_date = ?, end_date = ?, status = ?, closed_at = ?, version = version + 1 WHERE id = ?`, [
			nextName,
			nextCurrency,
			nextStart,
			nextEnd,
			status,
			closedAt,
			trip.id
		]);
		const action = nextStatus && nextStatus !== trip.status ? status === "closed" ? "Trip closed" : "Trip reopened" : "Trip updated";
		await logAudit(trip.id, actor.name, action, `${nextName} (${status})`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "trip_updated", actor.name);
	res.json({ data });
}));
app.post("/api/trips/:idOrCode/stops", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to edit the route." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Reopen the trip to modify route stops." });
		return;
	}
	const expectedVersion = req.body?.expectedVersion;
	if (typeof expectedVersion === "number" && expectedVersion !== trip.version) {
		res.status(409).json({
			error: "The route was modified concurrently by another member. Synced latest route.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const name = String(req.body?.name || "").trim();
	if (!name) {
		res.status(400).json({ error: "Stop name is required." });
		return;
	}
	const arrivalAtRaw = req.body?.arrivalAt ? String(req.body.arrivalAt).trim() : null;
	const departureAtRaw = req.body?.departureAt ? String(req.body.departureAt).trim() : null;
	if (arrivalAtRaw && !isValidDateTimeInput(arrivalAtRaw)) {
		res.status(400).json({ error: "Stop arrival must be a real calendar date and valid 24-hour time." });
		return;
	}
	if (departureAtRaw && !isValidDateTimeInput(departureAtRaw)) {
		res.status(400).json({ error: "Stop departure must be a real calendar date and valid 24-hour time." });
		return;
	}
	if (arrivalAtRaw && departureAtRaw && parseDateToMs(departureAtRaw) < parseDateToMs(arrivalAtRaw)) {
		res.status(400).json({ error: "Stop departure cannot be earlier than arrival." });
		return;
	}
	const arrivalAt = arrivalAtRaw ? normalizeDateTimeInput(arrivalAtRaw, "09:00") : null;
	const departureAt = departureAtRaw ? normalizeDateTimeInput(departureAtRaw, "18:00") : null;
	const durationLabel = String(req.body?.durationLabel || "").trim();
	const notes = String(req.body?.notes || "").trim();
	const travelModeToNext = VALID_TRAVEL_MODES.has(req.body?.travelModeToNext) ? req.body.travelModeToNext : "car_cab";
	const insertIndexRaw = req.body?.insertAtPosition;
	await runInTransaction(async () => {
		const existingStops = await dbQueryAll(`SELECT id, position FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]);
		const targetPos = typeof insertIndexRaw === "number" ? Math.max(0, Math.min(insertIndexRaw, existingStops.length)) : Math.max(0, existingStops.length - 1);
		for (let i = existingStops.length - 1; i >= targetPos; i -= 1) await dbExecute(`UPDATE stops SET position = position + 1 WHERE id = ?`, [existingStops[i].id]);
		const isAppendingAtEnd = targetPos === existingStops.length && existingStops.length > 0;
		if (isAppendingAtEnd && req.body?.travelModeToNext && VALID_TRAVEL_MODES.has(req.body.travelModeToNext)) await dbExecute(`UPDATE stops SET travel_mode_to_next = ? WHERE id = ?`, [travelModeToNext, existingStops[existingStops.length - 1].id]);
		await dbExecute(`INSERT INTO stops (id, trip_id, position, name, stop_type, arrival_at, departure_at, duration_label, notes, travel_mode_to_next)
         VALUES (?, ?, ?, ?, 'intermediate', ?, ?, ?, ?, ?)`, [
			newId("stp"),
			trip.id,
			targetPos,
			name,
			arrivalAt,
			departureAt,
			durationLabel,
			notes,
			isAppendingAtEnd ? null : travelModeToNext
		]);
		await normalizeStopPositions(trip.id);
		const ordered = await dbQueryAll(`SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]);
		if (ordered.length >= 2) await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
			ordered[0].name,
			ordered[ordered.length - 1].name,
			trip.id
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Stop added", `Added ${name} at position ${targetPos + 1}`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "stop_added", actor.name);
	res.status(201).json({ data });
}));
app.patch("/api/trips/:idOrCode/stops/:stopId", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to edit stops." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Reopen the trip to modify route stops." });
		return;
	}
	if (typeof req.body?.expectedVersion === "number" && req.body.expectedVersion !== trip.version) {
		res.status(409).json({
			error: "Another member updated the route at the same time. Synced latest route.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const stop = await dbQueryOne(`SELECT * FROM stops WHERE id = ? AND trip_id = ?`, [req.params.stopId, trip.id]);
	if (!stop) {
		res.status(404).json({
			error: "Stop was removed by another member. Synced latest route.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const nextName = req.body?.name !== void 0 ? String(req.body.name).trim() : String(stop.name);
	if (!nextName) {
		res.status(400).json({ error: "Stop name cannot be empty." });
		return;
	}
	const nextArrivalRaw = req.body?.arrivalAt !== void 0 ? req.body.arrivalAt ? String(req.body.arrivalAt).trim() : null : stop.arrival_at ? String(stop.arrival_at) : null;
	const nextDepartureRaw = req.body?.departureAt !== void 0 ? req.body.departureAt ? String(req.body.departureAt).trim() : null : stop.departure_at ? String(stop.departure_at) : null;
	if (nextArrivalRaw && !isValidDateTimeInput(nextArrivalRaw)) {
		res.status(400).json({ error: "Stop arrival must be a real calendar date and valid 24-hour time." });
		return;
	}
	if (nextDepartureRaw && !isValidDateTimeInput(nextDepartureRaw)) {
		res.status(400).json({ error: "Stop departure must be a real calendar date and valid 24-hour time." });
		return;
	}
	if (nextArrivalRaw && nextDepartureRaw && parseDateToMs(nextDepartureRaw) < parseDateToMs(nextArrivalRaw)) {
		res.status(400).json({ error: "Stop departure cannot be earlier than arrival." });
		return;
	}
	const nextArrival = nextArrivalRaw ? normalizeDateTimeInput(nextArrivalRaw, "09:00") : null;
	const nextDeparture = nextDepartureRaw ? normalizeDateTimeInput(nextDepartureRaw, "18:00") : null;
	const nextDuration = req.body?.durationLabel !== void 0 ? String(req.body.durationLabel).trim() : String(stop.duration_label || "");
	const nextNotes = req.body?.notes !== void 0 ? String(req.body.notes).trim() : String(stop.notes || "");
	let nextMode = stop.travel_mode_to_next ? String(stop.travel_mode_to_next) : null;
	if (req.body?.travelModeToNext !== void 0) {
		if (req.body.travelModeToNext === null) nextMode = null;
		else if (VALID_TRAVEL_MODES.has(req.body.travelModeToNext)) nextMode = req.body.travelModeToNext;
		else {
			res.status(400).json({ error: "Unsupported travel mode." });
			return;
		}
	}
	await runInTransaction(async () => {
		await dbExecute(`UPDATE stops SET name = ?, arrival_at = ?, departure_at = ?, duration_label = ?, notes = ?, travel_mode_to_next = ?
         WHERE id = ?`, [
			nextName,
			nextArrival,
			nextDeparture,
			nextDuration,
			nextNotes,
			nextMode,
			String(stop.id)
		]);
		await normalizeStopPositions(trip.id);
		const ordered = await dbQueryAll(`SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]);
		if (ordered.length >= 2) await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
			ordered[0].name,
			ordered[ordered.length - 1].name,
			trip.id
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Stop updated", req.body?.travelModeToNext ? `Updated ${nextName} leg mode to ${req.body.travelModeToNext}` : `Updated ${nextName} details`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "stop_updated", actor.name);
	res.json({ data });
}));
app.post("/api/trips/:idOrCode/stops/reorder", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to reorder stops." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Reopen the trip to reorder stops." });
		return;
	}
	if (typeof req.body?.expectedVersion === "number" && req.body.expectedVersion !== trip.version) {
		res.status(409).json({
			error: "Another member updated the route at the same time. Refreshed latest route order.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const orderedStopIds = Array.isArray(req.body?.orderedStopIds) ? req.body.orderedStopIds : [];
	const existing = await dbQueryAll(`SELECT id FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]);
	if (orderedStopIds.length !== existing.length || !existing.every((e) => orderedStopIds.includes(e.id))) {
		res.status(400).json({ error: "Stop list mismatch during reorder. Refreshed latest stops." });
		return;
	}
	await runInTransaction(async () => {
		for (let idx = 0; idx < orderedStopIds.length; idx += 1) await dbExecute(`UPDATE stops SET position = ? WHERE id = ? AND trip_id = ?`, [
			idx,
			orderedStopIds[idx],
			trip.id
		]);
		await normalizeStopPositions(trip.id);
		const ordered = await dbQueryAll(`SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]);
		if (ordered.length >= 2) await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
			ordered[0].name,
			ordered[ordered.length - 1].name,
			trip.id
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Route reordered", ordered.map((s) => s.name).join(" -> "));
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "route_reordered", actor.name);
	res.json({ data });
}));
app.delete("/api/trips/:idOrCode/stops/:stopId", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to remove stops." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Reopen the trip to modify route stops." });
		return;
	}
	if (typeof req.body?.expectedVersion === "number" && req.body.expectedVersion !== trip.version) {
		res.status(409).json({
			error: "Another member updated the route at the same time. Synced latest route.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const countRow = await dbQueryOne(`SELECT COUNT(*) AS cnt FROM stops WHERE trip_id = ?`, [trip.id]);
	if (Number(countRow?.cnt || 0) <= 2) {
		res.status(400).json({ error: "A route requires at least an origin and a destination stop." });
		return;
	}
	const target = await dbQueryOne(`SELECT id, name FROM stops WHERE id = ? AND trip_id = ?`, [req.params.stopId, trip.id]);
	if (!target) {
		res.status(404).json({
			error: "Stop was already removed by another member. Synced latest route.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	await runInTransaction(async () => {
		await dbExecute(`DELETE FROM stops WHERE id = ?`, [target.id]);
		await normalizeStopPositions(trip.id);
		const ordered = await dbQueryAll(`SELECT name FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]);
		if (ordered.length >= 2) await dbExecute(`UPDATE trips SET origin = ?, destination = ? WHERE id = ?`, [
			ordered[0].name,
			ordered[ordered.length - 1].name,
			trip.id
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Stop removed", `Removed ${target.name} from route`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "stop_removed", actor.name);
	res.json({ data });
}));
async function validateAndComputeSplits(params) {
	const { tripId, amountMinor, expenseDate, splitType, participantIds, exactSplits, overrideMemberIds, actorRole } = params;
	const fullTrip = await getFullTripData(tripId);
	if (!fullTrip) return {
		ok: false,
		error: "Trip not found.",
		status: 404
	};
	const currency = fullTrip.trip.currency;
	const maxMinor = getMaxAmountMinor(currency);
	const memberMap = new Map(fullTrip.members.map((m) => [m.id, m]));
	const exactMergedMap = /* @__PURE__ */ new Map();
	if (splitType === "exact") for (const row of exactSplits) {
		const mId = String(row?.memberId || "").trim();
		const rawVal = row?.amountMinor;
		if (rawVal !== void 0 && rawVal !== null && Number(rawVal) < 0) return {
			ok: false,
			error: "Exact split amounts cannot be negative.",
			status: 400
		};
		const val = parseSafePositiveMinor(rawVal, currency);
		if (!mId || val === null) {
			if (Number(rawVal) > maxMinor) return {
				ok: false,
				error: "Exact split amount exceeds maximum supported limit.",
				status: 400
			};
			continue;
		}
		const nextSum = (exactMergedMap.get(mId) || 0) + val;
		if (!Number.isSafeInteger(nextSum) || nextSum > maxMinor) return {
			ok: false,
			error: "Exact split amount exceeds maximum supported limit.",
			status: 400
		};
		exactMergedMap.set(mId, nextSum);
	}
	const selectedIds = splitType === "equal" ? Array.from(new Set(participantIds)) : Array.from(exactMergedMap.keys());
	if (selectedIds.length === 0) return {
		ok: false,
		error: splitType === "exact" ? "Enter positive exact amounts for at least one person." : "Select at least one person to split this expense.",
		status: 400
	};
	const verifiedOverrides = [];
	for (const mId of selectedIds) {
		const member = memberMap.get(mId);
		if (!member) return {
			ok: false,
			error: "One or more selected participants do not belong to this trip.",
			status: 400
		};
		const win = getMemberWindowStatus(member, expenseDate);
		if (!win.eligible) {
			if (!overrideMemberIds.includes(mId)) return {
				ok: false,
				error: `${member.name} is outside the active window for this date (${win.reason}). Only a Trip Admin can override inclusion.`,
				status: 400
			};
			if (actorRole !== "admin") return {
				ok: false,
				error: `Only a Trip Admin can include out-of-window member ${member.name} (${win.reason}).`,
				status: 403
			};
			verifiedOverrides.push(mId);
		}
	}
	if (splitType === "equal") return {
		ok: true,
		splits: computeEqualSplits(amountMinor, selectedIds),
		overrides: verifiedOverrides
	};
	const cleanedExact = Array.from(exactMergedMap.entries()).map(([memberId, minor]) => ({
		memberId,
		amountMinor: minor
	}));
	const sum = cleanedExact.reduce((acc, s) => acc + s.amountMinor, 0);
	if (sum !== amountMinor) return {
		ok: false,
		error: `Exact split amounts (${formatMinorAsDecimalString(sum, currency)}) must equal the total expense (${formatMinorAsDecimalString(amountMinor, currency)}).`,
		status: 400
	};
	return {
		ok: true,
		splits: cleanedExact,
		overrides: verifiedOverrides
	};
}
app.post("/api/trips/:idOrCode/expenses", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to record expenses." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Trip is closed. Reopen the trip to log additional expenses." });
		return;
	}
	const body = req.body || {};
	const title = String(body.title || "").trim();
	const description = String(body.description || "").trim().slice(0, 280);
	const amountMinor = parseSafePositiveMinor(body.amountMinor, trip.currency);
	const category = body.category;
	const expenseDate = normalizeDateTimeInput(String(body.expenseDate || "").trim(), "12:00");
	const isFixedAdvance = Boolean(body.isFixedAdvance);
	const paidByMemberId = String(body.paidByMemberId || "").trim();
	const splitType = body.splitType;
	const participantIds = Array.isArray(body.participantIds) ? body.participantIds.map(String) : [];
	const exactSplits = Array.isArray(body.exactSplits) ? body.exactSplits : [];
	const overrideMemberIds = Array.isArray(body.overrideMemberIds) ? body.overrideMemberIds.map(String) : [];
	const clientRequestId = typeof body.clientRequestId === "string" && body.clientRequestId.trim() ? body.clientRequestId.trim().slice(0, 80) : null;
	const allowDuplicate = Boolean(body.allowDuplicate);
	if (!title) {
		res.status(400).json({ error: "Expense title is required." });
		return;
	}
	if (amountMinor === null) {
		res.status(400).json({ error: "Expense amount must be a positive integer in minor units up to 1,000,000,000 major units." });
		return;
	}
	if (!VALID_CATEGORIES.has(category)) {
		res.status(400).json({ error: "Invalid expense category." });
		return;
	}
	if (!expenseDate) {
		res.status(400).json({ error: "Expense date must be a real calendar date and valid 24-hour time." });
		return;
	}
	if (splitType !== "equal" && splitType !== "exact") {
		res.status(400).json({ error: "Split type must be equal or exact." });
		return;
	}
	if (clientRequestId) {
		if (await dbQueryOne(`SELECT id FROM expenses WHERE trip_id = ? AND client_request_id = ?`, [trip.id, clientRequestId])) {
			res.status(200).json({
				data: await getFullTripData(trip.id),
				deduplicated: true
			});
			return;
		}
	}
	if (!await dbQueryOne(`SELECT id FROM members WHERE id = ? AND trip_id = ?`, [paidByMemberId, trip.id])) {
		res.status(400).json({ error: "Selected payer does not belong to this trip." });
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
		actorRole: actor.role
	});
	if (!validated.ok) {
		res.status(validated.status).json({
			error: validated.error,
			data: await getFullTripData(trip.id)
		});
		return;
	}
	if (!allowDuplicate) {
		const cutoffIso = (/* @__PURE__ */ new Date(Date.now() - 5e3)).toISOString();
		if (await dbQueryOne(`SELECT id FROM expenses
         WHERE trip_id = ? AND LOWER(title) = LOWER(?) AND amount_minor = ? AND category = ?
           AND expense_date = ? AND paid_by_member_id = ? AND split_type = ? AND created_at >= ?
         LIMIT 1`, [
			trip.id,
			title,
			amountMinor,
			category,
			expenseDate,
			paidByMemberId,
			splitType,
			cutoffIso
		])) {
			res.status(409).json({
				error: "Duplicate expense submission blocked. Wait a moment or adjust details before saving again.",
				data: await getFullTripData(trip.id)
			});
			return;
		}
	}
	const expenseId = newId("exp");
	const now = (/* @__PURE__ */ new Date()).toISOString();
	await runInTransaction(async () => {
		await dbExecute(`INSERT INTO expenses (id, trip_id, title, description, amount_minor, category, expense_date, is_fixed_advance, paid_by_member_id, split_type, included_override_ids, created_by_member_id, created_at, updated_at, client_request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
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
			clientRequestId
		]);
		for (const sp of validated.splits) await dbExecute(`INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`, [
			newId("spl"),
			expenseId,
			sp.memberId,
			sp.amountMinor
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Expense added", `${title} (${formatMinorAsDecimalString(amountMinor, trip.currency)} ${trip.currency}, ${validated.splits.length} split)`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "expense_added", actor.name);
	res.status(201).json({ data });
}));
app.patch("/api/trips/:idOrCode/expenses/:expenseId", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to edit expenses." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Trip is closed. Reopen the trip to modify expenses." });
		return;
	}
	const existing = await dbQueryOne(`SELECT * FROM expenses WHERE id = ? AND trip_id = ?`, [req.params.expenseId, trip.id]);
	if (!existing) {
		res.status(404).json({
			error: "This expense was deleted by another member. Synced latest ledger.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	if (req.body?.expectedUpdatedAt && req.body.expectedUpdatedAt !== String(existing.updated_at)) {
		res.status(409).json({
			error: "This expense was just modified by another member. Refreshed latest entry.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const body = req.body || {};
	const title = String(body.title ?? existing.title).trim();
	const description = String(body.description ?? existing.description ?? "").trim().slice(0, 280);
	const amountMinor = parseSafePositiveMinor(body.amountMinor ?? Number(existing.amount_minor), trip.currency);
	const category = body.category ?? existing.category;
	const expenseDate = normalizeDateTimeInput(String(body.expenseDate ?? existing.expense_date).trim(), "12:00");
	const isFixedAdvance = body.isFixedAdvance !== void 0 ? Boolean(body.isFixedAdvance) : Boolean(Number(existing.is_fixed_advance));
	const paidByMemberId = String(body.paidByMemberId ?? existing.paid_by_member_id).trim();
	const splitType = body.splitType ?? existing.split_type;
	const participantIds = Array.isArray(body.participantIds) ? body.participantIds.map(String) : [];
	const exactSplits = Array.isArray(body.exactSplits) ? body.exactSplits : [];
	const overrideMemberIds = Array.isArray(body.overrideMemberIds) ? body.overrideMemberIds.map(String) : [];
	if (!title || amountMinor === null || !VALID_CATEGORIES.has(category)) {
		res.status(400).json({ error: "Valid expense title, positive amount within limits, and category are required." });
		return;
	}
	if (!expenseDate) {
		res.status(400).json({ error: "Expense date must be a real calendar date and valid 24-hour time." });
		return;
	}
	if (splitType !== "equal" && splitType !== "exact") {
		res.status(400).json({ error: "Split type must be equal or exact." });
		return;
	}
	if (!await dbQueryOne(`SELECT id FROM members WHERE id = ? AND trip_id = ?`, [paidByMemberId, trip.id])) {
		res.status(400).json({ error: "Selected payer does not belong to this trip." });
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
		actorRole: actor.role
	});
	if (!validated.ok) {
		res.status(validated.status).json({
			error: validated.error,
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const now = (/* @__PURE__ */ new Date()).toISOString();
	await runInTransaction(async () => {
		await dbExecute(`UPDATE expenses
         SET title = ?, description = ?, amount_minor = ?, category = ?, expense_date = ?, is_fixed_advance = ?, paid_by_member_id = ?, split_type = ?, included_override_ids = ?, updated_at = ?
         WHERE id = ?`, [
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
			String(existing.id)
		]);
		await dbExecute(`DELETE FROM expense_splits WHERE expense_id = ?`, [String(existing.id)]);
		for (const sp of validated.splits) await dbExecute(`INSERT INTO expense_splits (id, expense_id, member_id, amount_minor) VALUES (?, ?, ?, ?)`, [
			newId("spl"),
			String(existing.id),
			sp.memberId,
			sp.amountMinor
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Expense updated", `${title} (${formatMinorAsDecimalString(amountMinor, trip.currency)} ${trip.currency})`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "expense_updated", actor.name);
	res.json({ data });
}));
app.delete("/api/trips/:idOrCode/expenses/:expenseId", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to delete expenses." });
		return;
	}
	if (trip.status === "closed") {
		res.status(400).json({ error: "Trip is closed. Reopen the trip to delete expenses." });
		return;
	}
	const existing = await dbQueryOne(`SELECT id, title, updated_at FROM expenses WHERE id = ? AND trip_id = ?`, [req.params.expenseId, trip.id]);
	if (!existing) {
		res.status(404).json({
			error: "Expense was already removed by another member. Synced latest ledger.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	const expectedUpdatedAt = typeof req.body?.expectedUpdatedAt === "string" ? req.body.expectedUpdatedAt : typeof req.query?.expectedUpdatedAt === "string" ? req.query.expectedUpdatedAt : void 0;
	if (expectedUpdatedAt && expectedUpdatedAt !== existing.updated_at) {
		res.status(409).json({
			error: "This expense was edited by another member just before deletion. Refreshed latest ledger.",
			data: await getFullTripData(trip.id)
		});
		return;
	}
	await runInTransaction(async () => {
		await dbExecute(`DELETE FROM expenses WHERE id = ?`, [existing.id]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Expense removed", `Deleted ${existing.title}`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "expense_deleted", actor.name);
	res.json({ data });
}));
app.post("/api/trips/:idOrCode/settlements/toggle", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Select or join as a trip member to update settlement status." });
		return;
	}
	const fromMemberId = String(req.body?.fromMemberId || "");
	const toMemberId = String(req.body?.toMemberId || "");
	const amountMinor = parseSafePositiveMinor(req.body?.amountMinor, trip.currency);
	const hasDesiredPaid = typeof req.body?.desiredPaid === "boolean";
	const desiredPaid = hasDesiredPaid ? Boolean(req.body.desiredPaid) : void 0;
	if (!fromMemberId || !toMemberId || amountMinor === null) {
		res.status(400).json({ error: "Invalid settlement transfer details." });
		return;
	}
	let changed = false;
	await runInTransaction(async () => {
		const existing = await dbQueryOne(`SELECT id FROM settlement_records
         WHERE trip_id = ? AND from_member_id = ? AND to_member_id = ? AND amount_minor = ?`, [
			trip.id,
			fromMemberId,
			toMemberId,
			amountMinor
		]);
		const shouldBePaid = hasDesiredPaid ? Boolean(desiredPaid) : !existing;
		if (!shouldBePaid && existing) {
			await dbExecute(`DELETE FROM settlement_records WHERE id = ?`, [existing.id]);
			await logAudit(trip.id, actor.name, "Settlement unmarked", "Reverted paid status on transfer");
			changed = true;
		} else if (shouldBePaid && !existing) {
			await dbExecute(`INSERT INTO settlement_records (id, trip_id, from_member_id, to_member_id, amount_minor, marked_paid_at)
           VALUES (?, ?, ?, ?, ?, ?)`, [
				newId("stl"),
				trip.id,
				fromMemberId,
				toMemberId,
				amountMinor,
				(/* @__PURE__ */ new Date()).toISOString()
			]);
			await logAudit(trip.id, actor.name, "Settlement paid", "Marked transfer as paid");
			changed = true;
		}
		if (changed) await bumpTripVersion(trip.id);
	});
	const data = await getFullTripData(trip.id);
	if (changed) await broadcastTripUpdate(trip.id, "settlement_toggled", actor.name);
	res.json({ data });
}));
app.get("/api/trips/:idOrCode/notifications", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Authentication required." });
		return;
	}
	const notifications = await getNotificationsForMember(trip.id, actor.id);
	const unreadCount = notifications.filter((n) => !n.isRead).length;
	res.json({
		notifications,
		unreadCount
	});
}));
app.post("/api/notifications/inbox", asyncHandler(async (req, res) => {
	const rawSessions = Array.isArray(req.body?.sessions) ? req.body.sessions.slice(0, 50) : [];
	const seenKeys = /* @__PURE__ */ new Set();
	const combined = [];
	for (const item of rawSessions) {
		const token = typeof item?.token === "string" ? item.token.trim() : "";
		if (!token) continue;
		const verified = verifyMemberToken(token);
		if (!verified) continue;
		const key = `${verified.tripId}:${verified.memberId}`;
		if (seenKeys.has(key)) continue;
		seenKeys.add(key);
		if (!await dbQueryOne(`SELECT id FROM members WHERE id = ? AND trip_id = ?`, [verified.memberId, verified.tripId])) continue;
		const list = await getNotificationsForMember(verified.tripId, verified.memberId);
		combined.push(...list);
	}
	combined.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const unreadCount = combined.filter((n) => !n.isRead).length;
	res.json({
		notifications: combined,
		unreadCount
	});
}));
app.post("/api/trips/:idOrCode/notifications", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Authentication required." });
		return;
	}
	const recipientMemberId = String(req.body?.recipientMemberId || "").trim();
	const amountMinor = parseSafePositiveMinor(req.body?.amountMinor, trip.currency);
	const customMessage = String(req.body?.message || "").trim().slice(0, 240);
	if (!recipientMemberId || amountMinor === null) {
		res.status(400).json({ error: "Valid recipient and amount are required." });
		return;
	}
	if (recipientMemberId === actor.id) {
		res.status(400).json({ error: "You cannot send a payment reminder to yourself." });
		return;
	}
	const recipientExists = await dbQueryOne(`SELECT id, name FROM members WHERE id = ? AND trip_id = ?`, [recipientMemberId, trip.id]);
	if (!recipientExists) {
		res.status(400).json({ error: "Recipient member does not belong to this trip." });
		return;
	}
	const fullTrip = await getFullTripData(trip.id);
	if (!fullTrip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	if (!computeTripAnalytics(fullTrip.members, fullTrip.expenses, fullTrip.trip.startDate, fullTrip.trip.endDate).simplifiedSettlements.find((tr) => tr.fromMemberId === recipientMemberId && tr.toMemberId === actor.id && tr.amountMinor === amountMinor)) {
		res.status(403).json({ error: "Only the creditor owed this active settlement amount can send a payment reminder." });
		return;
	}
	if (fullTrip.settlementRecords.some((sr) => sr.fromMemberId === recipientMemberId && sr.toMemberId === actor.id && sr.amountMinor === amountMinor)) {
		res.status(400).json({ error: "This settlement transfer has already been marked as paid." });
		return;
	}
	if (await dbQueryOne(`SELECT id FROM trip_notifications
       WHERE trip_id = ? AND recipient_member_id = ?
         AND (sender_member_id = ? OR (sender_member_id = '' AND sender_name = ?))
         AND amount_minor = ? AND is_read = 0`, [
		trip.id,
		recipientMemberId,
		actor.id,
		actor.name,
		amountMinor
	])) {
		res.status(409).json({
			error: `An unread payment reminder for ${recipientExists.name} (${formatMoney(amountMinor, trip.currency)}) is already pending.`,
			duplicate: true
		});
		return;
	}
	const notifId = newId("notif");
	const now = (/* @__PURE__ */ new Date()).toISOString();
	const formattedAmount = formatMoney(amountMinor, trip.currency);
	const message = customMessage || `${actor.name} has reminded you about your pending ${trip.name} settlement of ${formattedAmount}.`;
	await runInTransaction(async () => {
		await dbExecute(`INSERT INTO trip_notifications (id, trip_id, recipient_member_id, sender_member_id, sender_name, amount_minor, currency, message, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`, [
			notifId,
			trip.id,
			recipientMemberId,
			actor.id,
			actor.name,
			amountMinor,
			trip.currency,
			message,
			now
		]);
		await bumpTripVersion(trip.id);
		await logAudit(trip.id, actor.name, "Reminder sent", `Sent in-app payment reminder to ${recipientExists.name} (${formattedAmount})`);
	});
	const data = await getFullTripData(trip.id);
	await broadcastTripUpdate(trip.id, "notification_created", actor.name);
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
			createdAt: now
		},
		data
	});
}));
app.patch("/api/trips/:idOrCode/notifications/read-all", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Authentication required." });
		return;
	}
	await runInTransaction(async () => {
		await dbExecute(`UPDATE trip_notifications SET is_read = 1 WHERE trip_id = ? AND recipient_member_id = ?`, [trip.id, actor.id]);
		await bumpTripVersion(trip.id);
	});
	const notifications = await getNotificationsForMember(trip.id, actor.id);
	broadcastNotificationPing(trip.id, actor.id);
	res.json({
		notifications,
		unreadCount: 0
	});
}));
app.patch("/api/trips/:idOrCode/notifications/:notificationId/read", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const actor = await getAuthenticatedActor(req, trip.id);
	if (!actor) {
		res.status(401).json({ error: "Authentication required." });
		return;
	}
	const notificationId = req.params.notificationId;
	const existing = await dbQueryOne(`SELECT id, recipient_member_id FROM trip_notifications WHERE id = ? AND trip_id = ?`, [notificationId, trip.id]);
	if (!existing) {
		res.status(404).json({ error: "Notification not found." });
		return;
	}
	if (existing.recipient_member_id !== actor.id) {
		res.status(403).json({ error: "You can only mark your own notifications as read." });
		return;
	}
	await runInTransaction(async () => {
		await dbExecute(`UPDATE trip_notifications SET is_read = 1 WHERE id = ? AND trip_id = ? AND recipient_member_id = ?`, [
			notificationId,
			trip.id,
			actor.id
		]);
		await bumpTripVersion(trip.id);
	});
	const notifications = await getNotificationsForMember(trip.id, actor.id);
	const unreadCount = notifications.filter((n) => !n.isRead).length;
	broadcastNotificationPing(trip.id, actor.id);
	res.json({
		notifications,
		unreadCount
	});
}));
app.get("/api/destination-image", asyncHandler(async (req, res) => {
	const destination = String(req.query?.destination || "").trim().slice(0, 120);
	if (!destination) {
		res.status(400).json({ error: "Destination query parameter is required." });
		return;
	}
	try {
		const info = await resolveDestinationImage(destination);
		res.json(info);
	} catch {
		res.json({
			destination,
			imageUrl: "",
			altText: `${destination} travel destination`,
			source: "fallback"
		});
	}
}));
app.post("/api/trips/:idOrCode/stops/:stopId/suggestions", asyncHandler(async (req, res) => {
	const trip = await getTripByIdOrCode(req.params.idOrCode);
	if (!trip) {
		res.status(404).json({ error: "Trip not found." });
		return;
	}
	const stops = await dbQueryAll(`SELECT id, position, name, travel_mode_to_next FROM stops WHERE trip_id = ? ORDER BY position ASC`, [trip.id]);
	const idx = stops.findIndex((s) => s.id === req.params.stopId);
	if (idx === -1) {
		res.status(404).json({ error: "Stop not found." });
		return;
	}
	const targetStop = stops[idx];
	const prevStop = idx > 0 ? stops[idx - 1] : null;
	const forceRefresh = Boolean(req.body?.forceRefresh) || req.query?.refresh === "1";
	try {
		const suggestion = await generateStopGuide({
			stopName: targetStop.name,
			tripDestination: trip.destination,
			tripOrigin: trip.origin,
			tripName: trip.name,
			prevStopName: prevStop?.name || null,
			travelModeToNext: prevStop?.travel_mode_to_next || null,
			forceRefresh
		});
		res.json({ suggestion });
	} catch (err) {
		if (err instanceof GuideGenerationError) {
			res.status(err.status).json({ error: err.message });
			return;
		}
		res.status(503).json({ error: `Could not load verified Places & Food Tips for "${targetStop.name}" right now.` });
	}
}));
app.use((err, _req, res, _next) => {
	console.error("TripSplit API error:", err);
	if (res.headersSent) return;
	res.status(500).json({ error: "An internal server error occurred. Please try again." });
});
// server/vercel-entry.ts
async function handler(req, res) {
	await ensureDbReady();
	await new Promise((resolve, reject) => {
		res.once("finish", () => resolve());
		res.once("close", () => resolve());
		app(req, res, (err) => {
			if (err) reject(err);
			else resolve();
		});
	});
}
export { handler as default };

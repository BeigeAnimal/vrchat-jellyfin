// src/webserver/auth.ts

import crypto from "crypto";
import express from "express";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join } from "path";

export const COOKIE_NAME = "vrchat_jf_session";
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 10 * 60 * 1000; // 10 minutes
export const WHITELIST_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const GLOBAL_MAX_FAILED_ATTEMPTS = 25;
export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_LOGIN_BODY_BYTES = 4096;
const MAX_TRACKED_IPS = 10_000;
const MAX_WHITELISTED_IPS = 1_000;
const MAX_ACTIVE_SESSIONS = 500;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const WHITELIST_FINGERPRINT_SALT = Buffer.from("vrchat-jellyfin-ip-whitelist-v1", "utf8");

/**
 * Exact allowlist for unauthenticated stream playback links (/v/*).
 * Only GET and HEAD requests matching these anchored patterns can bypass WebUI authentication.
 */
const PUBLIC_STREAM_PATTERNS: RegExp[] = [
    /^\/v\/[A-Za-z0-9_-]{16,128}$/,
    /^\/v\/[A-Za-z0-9_-]{16,128}\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.mp4$/,
    /^\/v\/[A-Za-z0-9_-]{16,128}\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.m3u8$/,
    /^\/v\/[A-Za-z0-9_-]{16,128}\/hls1\/[A-Za-z0-9_-]+\/-?\d+\.(ts|mp4|m4s|aac|vtt|webvtt)$/i,
    /^\/v\/q\/[A-Za-z0-9_-]{16,128}\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.m3u8$/,
];

/** SPA page routes that redirect unauthenticated browser navigations to /login. */
const SPA_NAV_PATTERNS: RegExp[] = [
    /^\/$/,
    /^\/library\/[A-Za-z0-9_-]+$/,
    /^\/collections$/,
    /^\/collections\/[A-Za-z0-9_-]+$/,
    /^\/tvshow\/[A-Za-z0-9_-]+$/,
    /^\/season\/[A-Za-z0-9_-]+$/,
];

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function parseTrustProxySetting(raw: string | undefined): boolean | number | string {
    const val = (raw || "").trim();
    if (!val) return false;
    const lower = val.toLowerCase();
    if (lower === "false" || lower === "0" || lower === "off" || lower === "no") return false;
    if (lower === "true" || lower === "on" || lower === "yes") return true;
    if (/^\d+$/.test(val)) {
        const hops = parseInt(val, 10);
        return hops > 0 ? hops : false;
    }
    return val;
}

export function extractRawPathname(originalUrl: string): string {
    const raw = originalUrl || "/";
    const qIdx = raw.indexOf("?");
    const hashIdx = raw.indexOf("#");
    let end = raw.length;
    if (qIdx !== -1 && qIdx < end) end = qIdx;
    if (hashIdx !== -1 && hashIdx < end) end = hashIdx;
    return raw.slice(0, end) || "/";
}

/**
 * Rejects path traversal, encoded slashes/dots, backslashes, double slashes,
 * and control characters before Express normalizes/routes the URL.
 */
export function hasDangerousPathSyntax(rawPathname: string): boolean {
    if (!rawPathname.startsWith("/")) return true;
    if (/[\x00-\x1f\x7f]/.test(rawPathname)) return true;
    if (rawPathname.includes("\\") || rawPathname.includes("//") || rawPathname.includes("..")) return true;
    if (/%00|%2e|%2f|%5c/i.test(rawPathname)) return true;
    return false;
}

export function isPublicStreamRequest(method: string, rawPathname: string): boolean {
    const upper = (method || "").toUpperCase();
    if (upper !== "GET" && upper !== "HEAD") return false;
    if (hasDangerousPathSyntax(rawPathname)) return false;
    return PUBLIC_STREAM_PATTERNS.some((pattern) => pattern.test(rawPathname));
}

function expandIpv6Groups(ip: string): string[] | null {
    const lower = ip.toLowerCase();
    if (!lower.includes(":")) return null;

    // Handle embedded IPv4 tail like ::ffff:192.168.1.5
    let working = lower;
    const lastColon = working.lastIndexOf(":");
    const tail = working.slice(lastColon + 1);
    if (tail.includes(".")) {
        const octets = tail.split(".").map((n) => Number(n));
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
            return null;
        }
        const hi = ((octets[0] << 8) | octets[1]).toString(16);
        const lo = ((octets[2] << 8) | octets[3]).toString(16);
        working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
    }

    const parts = working.split("::");
    if (parts.length > 2) return null;

    const left = parts[0] ? parts[0].split(":").filter(Boolean) : [];
    const right = parts.length === 2 && parts[1] ? parts[1].split(":").filter(Boolean) : [];
    const missing = parts.length === 2 ? 8 - (left.length + right.length) : 0;
    if (missing < 0 || (parts.length === 1 && left.length !== 8)) return null;

    const groups = [...left, ...Array(missing).fill("0"), ...right];
    if (groups.length !== 8) return null;

    const padded: string[] = [];
    for (const g of groups) {
        if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
        padded.push(g.padStart(4, "0"));
    }
    return padded;
}

/**
 * Normalizes client IPs into canonical lockout keys:
 * - Maps IPv4-mapped IPv6 (::ffff:a.b.c.d and ::ffff:xxxx:yyyy) to plain IPv4 a.b.c.d
 * - Maps non-loopback IPv6 addresses to their /64 prefix to prevent lower-64-bit rotation bypasses
 */
export function normalizeClientIp(rawIp: string | undefined): string {
    if (!rawIp || typeof rawIp !== "string") return "unknown";
    let ip = rawIp.trim().toLowerCase();
    if (!ip) return "unknown";

    // Strip brackets and zone IDs (e.g. [fe80::1%eth0])
    if (ip.startsWith("[") && ip.endsWith("]")) {
        ip = ip.slice(1, -1);
    }
    const zoneIdx = ip.indexOf("%");
    if (zoneIdx !== -1) {
        ip = ip.slice(0, zoneIdx);
    }

    // Plain IPv4
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
        return ip;
    }

    const groups = expandIpv6Groups(ip);
    if (!groups) {
        return ip;
    }

    // IPv6 loopback ::1
    if (
        groups[0] === "0000" &&
        groups[1] === "0000" &&
        groups[2] === "0000" &&
        groups[3] === "0000" &&
        groups[4] === "0000" &&
        groups[5] === "0000" &&
        groups[6] === "0000" &&
        groups[7] === "0001"
    ) {
        return "::1";
    }

    // IPv4-mapped IPv6 ::ffff:0:0/96 -> collapse to IPv4 so v4/v6 share one bucket
    if (
        groups[0] === "0000" &&
        groups[1] === "0000" &&
        groups[2] === "0000" &&
        groups[3] === "0000" &&
        groups[4] === "0000" &&
        groups[5] === "ffff"
    ) {
        const hi = parseInt(groups[6], 16);
        const lo = parseInt(groups[7], 16);
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }

    // Standard IPv6 -> /64 prefix
    return `ipv6:${groups.slice(0, 4).join(":")}::/64`;
}

/**
 * Normalizes a client IP into an exact host key for IP whitelisting:
 * - Collapses IPv4-mapped IPv6 (::ffff:a.b.c.d / hex) to plain IPv4 a.b.c.d
 * - Preserves full exact 128-bit IPv6 (never widens a whitelist grant to a /64 subnet)
 */
export function normalizeExactClientIp(rawIp: string | undefined): string {
    if (!rawIp || typeof rawIp !== "string") return "unknown";
    let ip = rawIp.trim().toLowerCase();
    if (!ip) return "unknown";

    if (ip.startsWith("[") && ip.endsWith("]")) {
        ip = ip.slice(1, -1);
    }
    const zoneIdx = ip.indexOf("%");
    if (zoneIdx !== -1) {
        ip = ip.slice(0, zoneIdx);
    }

    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
        return ip;
    }

    const groups = expandIpv6Groups(ip);
    if (!groups) {
        return ip;
    }

    if (
        groups[0] === "0000" &&
        groups[1] === "0000" &&
        groups[2] === "0000" &&
        groups[3] === "0000" &&
        groups[4] === "0000" &&
        groups[5] === "0000" &&
        groups[6] === "0000" &&
        groups[7] === "0001"
    ) {
        return "::1";
    }

    if (
        groups[0] === "0000" &&
        groups[1] === "0000" &&
        groups[2] === "0000" &&
        groups[3] === "0000" &&
        groups[4] === "0000" &&
        groups[5] === "ffff"
    ) {
        const hi = parseInt(groups[6], 16);
        const lo = parseInt(groups[7], 16);
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }

    return `ipv6:${groups.join(":")}`;
}

export function getClientKey(req: express.Request, trustProxy: boolean | number | string): string {
    const rawIp = trustProxy ? req.ip || req.socket.remoteAddress : req.socket.remoteAddress;
    return normalizeClientIp(rawIp);
}

export function getExactClientKey(req: express.Request, trustProxy: boolean | number | string): string {
    const rawIp = trustProxy ? req.ip || req.socket.remoteAddress : req.socket.remoteAddress;
    return normalizeExactClientIp(rawIp);
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
    if (!cookieHeader || typeof cookieHeader !== "string") return null;
    const parts = cookieHeader.split(";");
    for (const part of parts) {
        const eqIdx = part.indexOf("=");
        if (eqIdx === -1) continue;
        const k = part.slice(0, eqIdx).trim();
        if (k === name) {
            const v = part.slice(eqIdx + 1).trim();
            return v || null;
        }
    }
    return null;
}

export function isSameOriginMutation(req: express.Request): boolean {
    const fetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
    if (fetchSite === "cross-site") {
        return false;
    }

    const host = String(req.headers.host || "").trim().toLowerCase();
    const origin = req.headers.origin;
    if (typeof origin === "string" && origin.trim().length > 0) {
        if (origin.trim().toLowerCase() === "null") return false;
        try {
            const parsedOrigin = new URL(origin);
            if (!host || parsedOrigin.host.toLowerCase() !== host) {
                return false;
            }
        } catch {
            return false;
        }
    } else {
        const referer = req.headers.referer;
        if (typeof referer === "string" && referer.trim().length > 0) {
            try {
                const parsedReferer = new URL(referer);
                if (!host || parsedReferer.host.toLowerCase() !== host) {
                    return false;
                }
            } catch {
                return false;
            }
        }
    }

    return true;
}

export interface IpLockoutRecord {
    failures: number;
    lastFailureAt: number;
    lockedUntil: number;
}

export interface PersistedLockoutState {
    ips: Record<string, IpLockoutRecord>;
    globalFailures: number[];
    globalLockedUntil: number;
}

export class LockoutStore {
    constructor(public readonly filePath: string) {}

    static fromEnv(): LockoutStore {
        if (process.env.AUTH_LOCKOUT_STORE_PATH) {
            return new LockoutStore(process.env.AUTH_LOCKOUT_STORE_PATH);
        }
        const proxyPath = process.env.PROXY_STORE_PATH || "./data/proxies.json";
        return new LockoutStore(join(dirname(proxyPath), "auth-lockouts.json"));
    }

    load(): PersistedLockoutState {
        const empty: PersistedLockoutState = { ips: {}, globalFailures: [], globalLockedUntil: 0 };
        if (!existsSync(this.filePath)) {
            return empty;
        }
        try {
            const raw = readFileSync(this.filePath, "utf8");
            const parsed = JSON.parse(raw) as Partial<PersistedLockoutState>;
            const ips: Record<string, IpLockoutRecord> = {};
            if (parsed && typeof parsed.ips === "object" && parsed.ips !== null) {
                for (const [k, v] of Object.entries(parsed.ips)) {
                    if (
                        v &&
                        typeof v === "object" &&
                        typeof v.failures === "number" &&
                        typeof v.lastFailureAt === "number" &&
                        typeof v.lockedUntil === "number"
                    ) {
                        ips[k] = {
                            failures: v.failures,
                            lastFailureAt: v.lastFailureAt,
                            lockedUntil: v.lockedUntil,
                        };
                    }
                }
            }
            const globalFailures = Array.isArray(parsed?.globalFailures)
                ? parsed.globalFailures.filter((t): t is number => typeof t === "number" && Number.isFinite(t))
                : [];
            const globalLockedUntil =
                typeof parsed?.globalLockedUntil === "number" && Number.isFinite(parsed.globalLockedUntil)
                    ? parsed.globalLockedUntil
                    : 0;
            return { ips, globalFailures, globalLockedUntil };
        } catch (err) {
            console.error("Failed to load auth lockout store; starting clean:", err);
            return empty;
        }
    }

    save(state: PersistedLockoutState): void {
        const dir = dirname(this.filePath);
        mkdirSync(dir, { recursive: true });
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(state, null, 0), { encoding: "utf8", mode: 0o600 });
        renameSync(tmp, this.filePath);
    }
}

export interface LockoutOptions {
    store?: LockoutStore | null;
    maxAttempts?: number;
    lockoutDurationMs?: number;
    globalMaxAttempts?: number;
    now?: () => number;
}

export interface LockoutStatus {
    locked: boolean;
    retryAfterMs: number;
    retryAfterSeconds: number;
    remainingAttempts: number;
    scope?: "ip" | "global";
}

export class LockoutManager {
    private readonly store: LockoutStore | null;
    public readonly maxAttempts: number;
    public readonly lockoutDurationMs: number;
    public readonly globalMaxAttempts: number;
    private readonly nowFn: () => number;

    private ips = new Map<string, IpLockoutRecord>();
    private globalFailures: number[] = [];
    private globalLockedUntil = 0;
    private inFlightIps = new Set<string>();

    constructor(options: LockoutOptions = {}) {
        this.store = options.store === undefined ? LockoutStore.fromEnv() : options.store;
        this.maxAttempts = options.maxAttempts ?? MAX_FAILED_ATTEMPTS;
        this.lockoutDurationMs = options.lockoutDurationMs ?? LOCKOUT_DURATION_MS;
        this.globalMaxAttempts = options.globalMaxAttempts ?? GLOBAL_MAX_FAILED_ATTEMPTS;
        this.nowFn = options.now ?? (() => Date.now());
        this.load();
    }

    private load(): void {
        if (!this.store) return;
        const state = this.store.load();
        this.ips = new Map(Object.entries(state.ips));
        this.globalFailures = state.globalFailures;
        this.globalLockedUntil = state.globalLockedUntil;
        this.prune(this.nowFn());
    }

    private persist(): void {
        if (!this.store) return;
        try {
            const state: PersistedLockoutState = {
                ips: Object.fromEntries(this.ips.entries()),
                globalFailures: this.globalFailures,
                globalLockedUntil: this.globalLockedUntil,
            };
            this.store.save(state);
        } catch (err) {
            console.error("Failed to persist auth lockout store:", err);
        }
    }

    private prune(now: number): boolean {
        let changed = false;

        if (this.globalLockedUntil > 0 && now >= this.globalLockedUntil) {
            this.globalLockedUntil = 0;
            this.globalFailures = [];
            changed = true;
        } else if (this.globalFailures.length > 0) {
            const cutoff = now - this.lockoutDurationMs;
            const kept = this.globalFailures.filter((ts) => ts > cutoff);
            if (kept.length !== this.globalFailures.length) {
                this.globalFailures = kept;
                changed = true;
            }
        }

        for (const [key, rec] of this.ips.entries()) {
            if (rec.lockedUntil > 0) {
                if (now >= rec.lockedUntil) {
                    this.ips.delete(key);
                    changed = true;
                }
            } else if (now - rec.lastFailureAt >= this.lockoutDurationMs) {
                this.ips.delete(key);
                changed = true;
            }
        }

        // Prevent unbounded memory growth while NEVER evicting actively locked entries first
        if (this.ips.size > MAX_TRACKED_IPS) {
            const unlockedEntries = Array.from(this.ips.entries())
                .filter(([, rec]) => rec.lockedUntil <= now)
                .sort((a, b) => a[1].lastFailureAt - b[1].lastFailureAt);
            const toDrop = this.ips.size - MAX_TRACKED_IPS;
            for (let i = 0; i < Math.min(toDrop, unlockedEntries.length); i++) {
                this.ips.delete(unlockedEntries[i][0]);
                changed = true;
            }
        }

        return changed;
    }

    public getStatus(clientKey: string): LockoutStatus {
        const now = this.nowFn();
        if (this.prune(now)) {
            this.persist();
        }

        if (this.globalLockedUntil > now) {
            const retryAfterMs = this.globalLockedUntil - now;
            return {
                locked: true,
                retryAfterMs,
                retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
                remainingAttempts: 0,
                scope: "global",
            };
        }

        const rec = this.ips.get(clientKey);
        if (rec && rec.lockedUntil > now) {
            const retryAfterMs = rec.lockedUntil - now;
            return {
                locked: true,
                retryAfterMs,
                retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
                remainingAttempts: 0,
                scope: "ip",
            };
        }

        const failures = rec ? rec.failures : 0;
        return {
            locked: false,
            retryAfterMs: 0,
            retryAfterSeconds: 0,
            remainingAttempts: Math.max(0, this.maxAttempts - failures),
        };
    }

    /**
     * Prevents parallel login bursts from racing the 5-attempt counter during async scrypt verification.
     */
    public tryAcquireInFlight(clientKey: string): boolean {
        if (this.inFlightIps.has(clientKey)) {
            return false;
        }
        this.inFlightIps.add(clientKey);
        return true;
    }

    public releaseInFlight(clientKey: string): void {
        this.inFlightIps.delete(clientKey);
    }

    public recordFailure(clientKey: string): LockoutStatus {
        const now = this.nowFn();
        this.prune(now);

        const existing = this.ips.get(clientKey);
        const failures = (existing ? existing.failures : 0) + 1;
        const lockedUntil = failures >= this.maxAttempts ? now + this.lockoutDurationMs : 0;

        this.ips.set(clientKey, {
            failures,
            lastFailureAt: now,
            lockedUntil,
        });

        this.globalFailures.push(now);
        if (this.globalFailures.length >= this.globalMaxAttempts) {
            this.globalLockedUntil = now + this.lockoutDurationMs;
        }

        this.persist();
        return this.getStatus(clientKey);
    }

    public recordSuccess(clientKey: string): void {
        const hadIp = this.ips.delete(clientKey);
        const hadGlobal = this.globalFailures.length > 0 || this.globalLockedUntil > 0;
        this.globalFailures = [];
        this.globalLockedUntil = 0;
        if (hadIp || hadGlobal) {
            this.persist();
        }
    }
}

export class SessionManager {
    private sessions = new Map<string, { createdAt: number; expiresAt: number }>();
    public readonly ttlMs: number;
    private readonly nowFn: () => number;

    constructor(ttlMs: number = DEFAULT_SESSION_TTL_MS, now: () => number = () => Date.now()) {
        this.ttlMs = ttlMs;
        this.nowFn = now;
    }

    private hashToken(token: string): string {
        return crypto.createHash("sha256").update(token, "utf8").digest("hex");
    }

    private prune(now: number): void {
        for (const [hash, rec] of this.sessions.entries()) {
            if (now >= rec.expiresAt) {
                this.sessions.delete(hash);
            }
        }
    }

    public create(): string {
        const now = this.nowFn();
        this.prune(now);

        if (this.sessions.size >= MAX_ACTIVE_SESSIONS) {
            let oldestKey: string | null = null;
            let oldestCreated = Infinity;
            for (const [hash, rec] of this.sessions.entries()) {
                if (rec.createdAt < oldestCreated) {
                    oldestCreated = rec.createdAt;
                    oldestKey = hash;
                }
            }
            if (oldestKey) {
                this.sessions.delete(oldestKey);
            }
        }

        const token = crypto.randomBytes(32).toString("base64url");
        this.sessions.set(this.hashToken(token), {
            createdAt: now,
            expiresAt: now + this.ttlMs,
        });
        return token;
    }

    public isValid(token: string | null): boolean {
        if (!token || token.length < 32 || token.length > 128) return false;
        const now = this.nowFn();
        const hash = this.hashToken(token);
        const rec = this.sessions.get(hash);
        if (!rec) return false;
        if (now >= rec.expiresAt) {
            this.sessions.delete(hash);
            return false;
        }
        return true;
    }

    public revoke(token: string | null): void {
        if (!token) return;
        this.sessions.delete(this.hashToken(token));
    }
}

export interface PersistedWhitelistState {
    passwordFingerprint: string;
    ips: Record<string, number>;
}

export class IpWhitelistStore {
    constructor(public readonly filePath: string) {}

    static fromEnv(): IpWhitelistStore {
        if (process.env.AUTH_WHITELIST_STORE_PATH) {
            return new IpWhitelistStore(process.env.AUTH_WHITELIST_STORE_PATH);
        }
        const proxyPath = process.env.PROXY_STORE_PATH || "./data/proxies.json";
        return new IpWhitelistStore(join(dirname(proxyPath), "auth-whitelist.json"));
    }

    load(expectedPasswordFingerprint: string): Record<string, number> {
        if (!existsSync(this.filePath)) {
            return {};
        }
        try {
            const raw = readFileSync(this.filePath, "utf8");
            const parsed = JSON.parse(raw) as Partial<PersistedWhitelistState>;
            // Changing WebUI_Pass automatically invalidates all previously whitelisted IPs
            if (!parsed || parsed.passwordFingerprint !== expectedPasswordFingerprint) {
                return {};
            }
            const ips: Record<string, number> = {};
            if (parsed.ips && typeof parsed.ips === "object") {
                for (const [k, v] of Object.entries(parsed.ips)) {
                    if (typeof v === "number" && Number.isFinite(v) && k && k !== "unknown") {
                        ips[k] = v;
                    }
                }
            }
            return ips;
        } catch (err) {
            console.error("Failed to load auth IP whitelist store; starting empty:", err);
            return {};
        }
    }

    save(state: PersistedWhitelistState): void {
        const dir = dirname(this.filePath);
        mkdirSync(dir, { recursive: true });
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(state, null, 0), { encoding: "utf8", mode: 0o600 });
        renameSync(tmp, this.filePath);
    }
}

export interface IpWhitelistOptions {
    store?: IpWhitelistStore | null;
    ttlMs?: number;
    now?: () => number;
}

export class IpWhitelistManager {
    private readonly store: IpWhitelistStore | null;
    public readonly ttlMs: number;
    private readonly nowFn: () => number;
    private readonly passwordFingerprint: string;
    private ips = new Map<string, number>();

    constructor(passwordFingerprint: string, options: IpWhitelistOptions = {}) {
        this.passwordFingerprint = passwordFingerprint;
        this.store = options.store === undefined ? IpWhitelistStore.fromEnv() : options.store;
        this.ttlMs = options.ttlMs ?? WHITELIST_DURATION_MS;
        this.nowFn = options.now ?? (() => Date.now());
        this.load();
    }

    private load(): void {
        if (!this.store) return;
        const loaded = this.store.load(this.passwordFingerprint);
        this.ips = new Map(Object.entries(loaded));
        if (this.prune(this.nowFn())) {
            this.persist();
        }
    }

    private persist(): void {
        if (!this.store) return;
        try {
            this.store.save({
                passwordFingerprint: this.passwordFingerprint,
                ips: Object.fromEntries(this.ips.entries()),
            });
        } catch (err) {
            console.error("Failed to persist auth IP whitelist store:", err);
        }
    }

    private prune(now: number): boolean {
        let changed = false;
        for (const [ip, expiresAt] of this.ips.entries()) {
            if (now >= expiresAt) {
                this.ips.delete(ip);
                changed = true;
            }
        }
        return changed;
    }

    public whitelist(exactIp: string): number | null {
        if (!exactIp || exactIp === "unknown") return null;
        const now = this.nowFn();
        this.prune(now);

        if (this.ips.size >= MAX_WHITELISTED_IPS && !this.ips.has(exactIp)) {
            let oldestKey: string | null = null;
            let oldestExpiry = Infinity;
            for (const [ip, exp] of this.ips.entries()) {
                if (exp < oldestExpiry) {
                    oldestExpiry = exp;
                    oldestKey = ip;
                }
            }
            if (oldestKey) {
                this.ips.delete(oldestKey);
            }
        }

        const expiresAt = now + this.ttlMs;
        this.ips.set(exactIp, expiresAt);
        this.persist();
        return expiresAt;
    }

    public isWhitelisted(exactIp: string): boolean {
        if (!exactIp || exactIp === "unknown") return false;
        const now = this.nowFn();
        const expiresAt = this.ips.get(exactIp);
        if (expiresAt === undefined) return false;
        if (now >= expiresAt) {
            this.ips.delete(exactIp);
            this.persist();
            return false;
        }
        return true;
    }

    public revoke(exactIp: string): boolean {
        if (!exactIp || exactIp === "unknown") return false;
        const deleted = this.ips.delete(exactIp);
        if (deleted) {
            this.persist();
        }
        return deleted;
    }
}

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        crypto.scrypt(password, salt, keylen, SCRYPT_PARAMS, (err, derivedKey) => {
            if (err) reject(err);
            else resolve(derivedKey);
        });
    });
}

function readBodyLimited(req: express.Request, maxBytes: number): Promise<string> {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks: Buffer[] = [];
        let settled = false;

        const finishErr = (err: Error & { status?: number }) => {
            if (settled) return;
            settled = true;
            reject(err);
        };

        req.on("data", (chunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += buf.length;
            if (size > maxBytes) {
                const err = Object.assign(new Error("Payload too large"), { status: 413 });
                req.pause();
                finishErr(err);
                return;
            }
            chunks.push(buf);
        });

        req.on("end", () => {
            if (settled) return;
            settled = true;
            resolve(Buffer.concat(chunks).toString("utf8"));
        });

        req.on("error", (err) => finishErr(err));
        req.on("aborted", () => finishErr(Object.assign(new Error("Request aborted"), { status: 400 })));
    });
}

function extractPasswordFromBody(contentType: string, rawBody: string): string | null {
    const ct = (contentType || "").toLowerCase();
    if (ct.includes("application/json")) {
        try {
            const parsed = JSON.parse(rawBody);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.password === "string") {
                return parsed.password;
            }
            return null;
        } catch {
            return null;
        }
    }
    if (ct.includes("application/x-www-form-urlencoded")) {
        const params = new URLSearchParams(rawBody);
        const pw = params.get("password");
        return typeof pw === "string" ? pw : null;
    }
    return null;
}

function requestPrefersHtml(req: express.Request): boolean {
    const accept = String(req.headers.accept || "").toLowerCase();
    const fetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
    if (fetchDest === "empty") return false;
    return accept.includes("text/html") && !accept.startsWith("application/json");
}

function isSpaNavigationPath(rawPathname: string): boolean {
    return SPA_NAV_PATTERNS.some((pattern) => pattern.test(rawPathname));
}

function renderLoginHtml(options: { errorMessage?: string; retryAfterSeconds?: number } = {}): string {
    const retrySecs = Math.max(0, Math.floor(options.retryAfterSeconds || 0));
    const safeError = (options.errorMessage || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sign In — VRChat Jellyfin</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      background: #111827;
      color: #f9fafb;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 400px;
      background: #1f2937;
      border: 1px solid #374151;
      border-radius: 14px;
      padding: 2rem;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.45);
    }
    .icon {
      width: 44px;
      height: 44px;
      border-radius: 10px;
      background: rgba(37, 99, 235, 0.18);
      border: 1px solid rgba(59, 130, 246, 0.4);
      display: flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 1rem;
      color: #60a5fa;
      font-size: 20px;
    }
    h1 {
      margin: 0 0 0.35rem;
      font-size: 1.35rem;
      font-weight: 700;
    }
    .sub {
      margin: 0 0 1.5rem;
      font-size: 0.9rem;
      color: #9ca3af;
    }
    label {
      display: block;
      font-size: 0.85rem;
      font-weight: 500;
      color: #e5e7eb;
      margin-bottom: 0.45rem;
    }
    .field {
      position: relative;
      margin-bottom: 1rem;
    }
    input[type="password"], input[type="text"] {
      width: 100%;
      padding: 0.7rem 3.8rem 0.7rem 0.85rem;
      border-radius: 8px;
      border: 1px solid #4b5563;
      background: #111827;
      color: #f9fafb;
      font-size: 0.95rem;
      outline: none;
    }
    input:focus { border-color: #3b82f6; }
    input:disabled { opacity: 0.5; cursor: not-allowed; }
    .toggle {
      position: absolute;
      right: 8px;
      top: 50%;
      transform: translateY(-50%);
      background: transparent;
      border: none;
      color: #9ca3af;
      font-size: 0.8rem;
      cursor: pointer;
      padding: 0.3rem 0.45rem;
    }
    .toggle:hover { color: #f9fafb; }
    .submit {
      width: 100%;
      padding: 0.75rem 1rem;
      border: none;
      border-radius: 8px;
      background: #2563eb;
      color: #ffffff;
      font-size: 0.95rem;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s ease;
    }
    .submit:hover:not(:disabled) { background: #1d4ed8; }
    .submit:disabled { opacity: 0.5; cursor: not-allowed; }
    .alert {
      display: ${safeError || retrySecs > 0 ? "block" : "none"};
      margin-bottom: 1rem;
      padding: 0.75rem 0.85rem;
      border-radius: 8px;
      background: rgba(127, 29, 29, 0.35);
      border: 1px solid #dc2626;
      color: #fca5a5;
      font-size: 0.875rem;
      line-height: 1.4;
    }
    .note {
      margin-top: 1.25rem;
      font-size: 0.75rem;
      color: #6b7280;
      text-align: center;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon" aria-hidden="true">&#128274;</div>
    <h1>VRChat Jellyfin</h1>
    <p class="sub">Enter the WebUI password to access your media library.</p>
    <div id="alert" class="alert" role="alert">${safeError}</div>
    <form id="login-form" method="POST" action="/auth/login" autocomplete="off">
      <label for="password">Password</label>
      <div class="field">
        <input
          id="password"
          name="password"
          type="password"
          autocomplete="current-password"
          placeholder="Enter WebUI password"
          required
          autofocus
        />
        <button id="toggle-pw" class="toggle" type="button" aria-label="Show password">Show</button>
      </div>
      <button id="submit-btn" class="submit" type="submit">Unlock</button>
    </form>
    <p class="note">Signing in whitelists your IP for 24 hours. 5 wrong attempts trigger a 10-minute lockout.</p>
  </main>
  <script>
    (function () {
      var form = document.getElementById("login-form");
      var input = document.getElementById("password");
      var toggle = document.getElementById("toggle-pw");
      var submitBtn = document.getElementById("submit-btn");
      var alertBox = document.getElementById("alert");
      var lockSeconds = ${retrySecs};
      var timerId = null;

      function fmt(secs) {
        var m = Math.floor(secs / 60);
        var s = secs % 60;
        return m + ":" + (s < 10 ? "0" + s : s);
      }

      function showAlert(msg) {
        alertBox.textContent = msg;
        alertBox.style.display = msg ? "block" : "none";
      }

      function applyLockState() {
        if (lockSeconds > 0) {
          input.disabled = true;
          submitBtn.disabled = true;
          showAlert("Too many failed attempts. Locked out for " + fmt(lockSeconds) + ".");
          if (!timerId) {
            timerId = setInterval(function () {
              lockSeconds -= 1;
              if (lockSeconds <= 0) {
                clearInterval(timerId);
                timerId = null;
                lockSeconds = 0;
                input.disabled = false;
                submitBtn.disabled = false;
                showAlert("");
                input.focus();
              } else {
                showAlert("Too many failed attempts. Locked out for " + fmt(lockSeconds) + ".");
              }
            }, 1000);
          }
        }
      }

      toggle.addEventListener("click", function () {
        var hidden = input.type === "password";
        input.type = hidden ? "text" : "password";
        toggle.textContent = hidden ? "Hide" : "Show";
      });

      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (lockSeconds > 0) return;
        submitBtn.disabled = true;
        submitBtn.textContent = "Checking...";
        fetch("/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ password: input.value })
        })
          .then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (data) {
              return { status: res.status, data: data };
            });
          })
          .then(function (result) {
            if (result.status === 200 && result.data && result.data.ok) {
              window.location.replace("/");
              return;
            }
            input.value = "";
            if (result.status === 429 && result.data && result.data.retryAfterSeconds) {
              lockSeconds = Number(result.data.retryAfterSeconds) || 600;
              applyLockState();
            } else {
              var msg = (result.data && result.data.error) || "Invalid password.";
              showAlert(msg);
              input.disabled = false;
              submitBtn.disabled = false;
              input.focus();
            }
          })
          .catch(function () {
            showAlert("Unable to reach server. Please try again.");
            input.disabled = false;
            submitBtn.disabled = false;
          })
          .finally(function () {
            submitBtn.textContent = "Unlock";
          });
      });

      applyLockState();
    })();
  </script>
</body>
</html>`;
}

export interface WebUiAuthConfig {
    password: string;
    trustProxy?: boolean | number | string;
    cookieSecureOverride?: boolean;
    sessionTtlMs?: number;
    lockoutOptions?: LockoutOptions;
    whitelistOptions?: IpWhitelistOptions;
    now?: () => number;
}

export function requireWebUiPasswordFromEnv(): string {
    const raw = process.env.WebUI_Pass;
    if (raw === undefined || raw.trim().length === 0) {
        console.error(
            "Missing required environment variable: WebUI_Pass. " +
                "Set WebUI_Pass in your container settings or .env file to protect the WebUI.",
        );
        if (process.env.WEBUI_PASS && process.env.WEBUI_PASS.trim().length > 0) {
            console.error(
                "Note: environment variable names are case-sensitive; found WEBUI_PASS, expected WebUI_Pass.",
            );
        }
        process.exit(1);
    }
    return raw;
}

export class WebUiAuth {
    private readonly startupSalt: Buffer;
    private readonly expectedHash: Buffer;
    private readonly maxCandidateBytes: number;
    public readonly trustProxy: boolean | number | string;
    private readonly cookieSecureOverride: boolean;
    public readonly lockouts: LockoutManager;
    public readonly sessions: SessionManager;
    public readonly ipWhitelist: IpWhitelistManager;

    constructor(config: WebUiAuthConfig) {
        if (!config.password || config.password.trim().length === 0) {
            throw new Error("WebUI_Pass must be a non-empty string");
        }
        this.startupSalt = crypto.randomBytes(32);
        this.expectedHash = crypto.scryptSync(config.password, this.startupSalt, 32, SCRYPT_PARAMS);
        const passwordFingerprint = crypto
            .scryptSync(config.password, WHITELIST_FINGERPRINT_SALT, 32, SCRYPT_PARAMS)
            .toString("hex");
        this.maxCandidateBytes = Math.max(1024, Buffer.byteLength(config.password, "utf8") + 64);
        this.trustProxy = config.trustProxy ?? false;
        this.cookieSecureOverride = config.cookieSecureOverride ?? false;

        const now = config.now ?? (() => Date.now());
        this.lockouts = new LockoutManager({
            ...config.lockoutOptions,
            now: config.lockoutOptions?.now ?? now,
        });
        this.sessions = new SessionManager(config.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS, now);
        this.ipWhitelist = new IpWhitelistManager(passwordFingerprint, {
            ...config.whitelistOptions,
            now: config.whitelistOptions?.now ?? now,
        });
    }

    static fromEnv(): WebUiAuth {
        const password = requireWebUiPasswordFromEnv();
        const trustProxy = parseTrustProxySetting(process.env.TRUST_PROXY);
        const rawTtl = parseInt(process.env.WEBUI_SESSION_TTL_MS || "", 10);
        const sessionTtlMs =
            Number.isFinite(rawTtl) && rawTtl >= 5 * 60 * 1000 && rawTtl <= 30 * 24 * 60 * 60 * 1000
                ? rawTtl
                : DEFAULT_SESSION_TTL_MS;
        const cookieSecureOverride = (process.env.WEBUI_COOKIE_SECURE || "").trim().toLowerCase() === "true";

        return new WebUiAuth({
            password,
            trustProxy,
            cookieSecureOverride,
            sessionTtlMs,
        });
    }

    public async verifyPassword(candidate: string): Promise<boolean> {
        if (typeof candidate !== "string" || candidate.length === 0) {
            return false;
        }
        if (Buffer.byteLength(candidate, "utf8") > this.maxCandidateBytes) {
            return false;
        }
        const derived = await scryptAsync(candidate, this.startupSalt, 32);
        return crypto.timingSafeEqual(this.expectedHash, derived);
    }

    private isSecureCookie(req: express.Request): boolean {
        if (this.cookieSecureOverride) return true;
        if (req.secure) return true;
        if (this.trustProxy) {
            const proto = String(req.headers["x-forwarded-proto"] || "")
                .split(",")[0]
                .trim()
                .toLowerCase();
            if (proto === "https") return true;
        }
        return false;
    }

    private setSessionCookie(req: express.Request, res: express.Response, token: string): void {
        const maxAge = Math.floor(this.sessions.ttlMs / 1000);
        const attrs = [
            `${COOKIE_NAME}=${token}`,
            "Path=/",
            "HttpOnly",
            "SameSite=Strict",
            `Max-Age=${maxAge}`,
        ];
        if (this.isSecureCookie(req)) {
            attrs.push("Secure");
        }
        res.setHeader("Set-Cookie", attrs.join("; "));
    }

    private clearSessionCookie(req: express.Request, res: express.Response): void {
        const attrs = [
            `${COOKIE_NAME}=`,
            "Path=/",
            "HttpOnly",
            "SameSite=Strict",
            "Max-Age=0",
            "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
        ];
        if (this.isSecureCookie(req)) {
            attrs.push("Secure");
        }
        res.setHeader("Set-Cookie", attrs.join("; "));
    }

    public isAuthenticated(req: express.Request): boolean {
        const token = parseCookieHeader(req.headers.cookie, COOKIE_NAME);
        if (this.sessions.isValid(token)) {
            return true;
        }
        const lockoutKey = getClientKey(req, this.trustProxy);
        if (this.lockouts.getStatus(lockoutKey).locked) {
            return false;
        }
        const exactIp = getExactClientKey(req, this.trustProxy);
        return this.ipWhitelist.isWhitelisted(exactIp);
    }

    private sendLoginPage(
        res: express.Response,
        statusCode: number,
        options: { errorMessage?: string; retryAfterSeconds?: number } = {},
    ): void {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        );
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.status(statusCode).send(renderLoginHtml(options));
    }

    private async handleLogin(req: express.Request, res: express.Response): Promise<void> {
        res.setHeader("Cache-Control", "no-store");

        if (!isSameOriginMutation(req)) {
            res.status(403).json({ error: "Cross-origin requests are not allowed." });
            return;
        }

        const clientKey = getClientKey(req, this.trustProxy);
        const prefersHtml = requestPrefersHtml(req);

        // 1. Check active lockout BEFORE reading body or verifying password
        const preStatus = this.lockouts.getStatus(clientKey);
        if (preStatus.locked) {
            res.setHeader("Retry-After", String(preStatus.retryAfterSeconds));
            const msg = `Too many failed login attempts. Try again in ${preStatus.retryAfterSeconds} seconds.`;
            if (prefersHtml) {
                this.sendLoginPage(res, 429, {
                    errorMessage: msg,
                    retryAfterSeconds: preStatus.retryAfterSeconds,
                });
            } else {
                res.status(429).json({
                    error: msg,
                    locked: true,
                    retryAfterSeconds: preStatus.retryAfterSeconds,
                });
            }
            return;
        }

        // 2. Prevent concurrent login burst races from bypassing the 5-attempt cap
        if (!this.lockouts.tryAcquireInFlight(clientKey)) {
            res.setHeader("Retry-After", "2");
            res.status(429).json({
                error: "Login attempt already in progress. Please wait.",
                locked: false,
                retryAfterSeconds: 2,
            });
            return;
        }

        try {
            let candidate: string | null = null;
            try {
                const rawBody = await readBodyLimited(req, MAX_LOGIN_BODY_BYTES);
                candidate = extractPasswordFromBody(String(req.headers["content-type"] || ""), rawBody);
            } catch (err: any) {
                if (err?.status === 413) {
                    const after = this.lockouts.recordFailure(clientKey);
                    if (after.locked) {
                        res.setHeader("Retry-After", String(after.retryAfterSeconds));
                        res.status(429).json({
                            error: `Too many failed login attempts. Try again in ${after.retryAfterSeconds} seconds.`,
                            locked: true,
                            retryAfterSeconds: after.retryAfterSeconds,
                        });
                        return;
                    }
                    res.status(413).json({ error: "Login payload too large." });
                    return;
                }
                // Malformed/aborted body counts as a failed attempt
                candidate = null;
            }

            const matched = candidate !== null && (await this.verifyPassword(candidate));
            if (matched) {
                // Prevent session fixation: revoke any prior cookie and issue a fresh token
                const oldToken = parseCookieHeader(req.headers.cookie, COOKIE_NAME);
                if (oldToken) {
                    this.sessions.revoke(oldToken);
                }
                this.lockouts.recordSuccess(clientKey);
                this.ipWhitelist.whitelist(getExactClientKey(req, this.trustProxy));
                const newToken = this.sessions.create();
                this.setSessionCookie(req, res, newToken);

                if (prefersHtml) {
                    res.redirect(303, "/");
                } else {
                    res.status(200).json({ ok: true });
                }
                return;
            }

            // Wrong or invalid password -> record failure atomically and check for lockout
            const after = this.lockouts.recordFailure(clientKey);
            if (after.locked) {
                res.setHeader("Retry-After", String(after.retryAfterSeconds));
                const msg = `Too many failed login attempts. Locked out for ${Math.ceil(after.retryAfterSeconds / 60)} minutes.`;
                if (prefersHtml) {
                    this.sendLoginPage(res, 429, {
                        errorMessage: msg,
                        retryAfterSeconds: after.retryAfterSeconds,
                    });
                } else {
                    res.status(429).json({
                        error: msg,
                        locked: true,
                        retryAfterSeconds: after.retryAfterSeconds,
                    });
                }
                return;
            }

            const remaining = after.remainingAttempts;
            const msg = `Invalid password. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} remaining before 10-minute lockout.`;
            if (prefersHtml) {
                this.sendLoginPage(res, 401, { errorMessage: msg });
            } else {
                res.status(401).json({
                    error: msg,
                    locked: false,
                    remainingAttempts: remaining,
                });
            }
        } finally {
            this.lockouts.releaseInFlight(clientKey);
        }
    }

    private handleLogout(req: express.Request, res: express.Response): void {
        res.setHeader("Cache-Control", "no-store");
        if (!isSameOriginMutation(req)) {
            res.status(403).json({ error: "Cross-origin requests are not allowed." });
            return;
        }
        const token = parseCookieHeader(req.headers.cookie, COOKIE_NAME);
        if (token) {
            this.sessions.revoke(token);
        }
        this.ipWhitelist.revoke(getExactClientKey(req, this.trustProxy));
        this.clearSessionCookie(req, res);
        res.status(200).json({ ok: true });
    }

    /**
     * Default-deny gatekeeper mounted BEFORE static files, API routes, and SPA routes.
     */
    public readonly middleware: express.RequestHandler = (req, res, next) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");

        const rawPathname = extractRawPathname(req.originalUrl);

        // 1. Block path traversal, encoded slashes/dots, double slashes, and control characters
        if (hasDangerousPathSyntax(rawPathname)) {
            res.setHeader("Cache-Control", "no-store");
            res.status(400).json({ error: "Invalid request path." });
            return;
        }

        // 2. ONLY allow unauthenticated access to exact valid stream link routes (/v/*)
        if (isPublicStreamRequest(req.method, rawPathname)) {
            next();
            return;
        }

        // Everything outside public stream links gets anti-clickjacking & cross-origin resource protection
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");

        // 3. Auth endpoints (self-contained login page, login/logout, minimal status)
        if (rawPathname === "/login" && (req.method === "GET" || req.method === "HEAD")) {
            if (this.isAuthenticated(req)) {
                res.setHeader("Cache-Control", "no-store");
                res.redirect(302, "/");
                return;
            }
            const status = this.lockouts.getStatus(getClientKey(req, this.trustProxy));
            this.sendLoginPage(res, 200, {
                retryAfterSeconds: status.locked ? status.retryAfterSeconds : 0,
            });
            return;
        }

        if (rawPathname === "/auth/login" && req.method === "POST") {
            void this.handleLogin(req, res).catch((err) => {
                console.error("Unexpected error during WebUI login:", err);
                if (!res.headersSent) {
                    res.status(500).json({ error: "Authentication error." });
                }
            });
            return;
        }

        if (rawPathname === "/auth/logout" && req.method === "POST") {
            this.handleLogout(req, res);
            return;
        }

        // 4. Require valid session cookie for EVERYTHING else (HTML, assets, APIs, images, healthz, minting, queues)
        if (!this.isAuthenticated(req)) {
            res.setHeader("Cache-Control", "no-store");
            if (req.method === "GET" && isSpaNavigationPath(rawPathname) && requestPrefersHtml(req)) {
                res.redirect(302, "/login");
                return;
            }
            res.status(401).json({ error: "Authentication required" });
            return;
        }

        // 5. Enforce same-origin CSRF check on authenticated state-changing endpoints
        if (MUTATING_METHODS.has(req.method.toUpperCase()) && !isSameOriginMutation(req)) {
            res.setHeader("Cache-Control", "no-store");
            res.status(403).json({ error: "Cross-origin requests are not allowed." });
            return;
        }

        // Never let shared proxies cache authenticated WebUI assets or responses
        if (rawPathname.startsWith("/assets/")) {
            res.setHeader("Cache-Control", "private, no-cache");
        } else {
            res.setHeader("Cache-Control", "no-store");
        }

        next();
    };
}

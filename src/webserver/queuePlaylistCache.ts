// src/webserver/queuePlaylistCache.ts

import zlib from "zlib";
import JellyfinClient from "../jellyfin/client";
import ProxyManager from "../jellyfin/proxy/proxyManager";
import QueueManager from "../jellyfin/queue/queueManager";
import { sanitizeHlsUri, sanitizeIncomingHlsQuery } from "../jellyfin/hlsRewrite";
import {
    extractCommonSegmentParams,
    extractFirstVariantUri,
    mergeHlsSegmentParams,
    QueueEpisodePlaylist,
    stitchHlsPlaylists,
} from "../jellyfin/hlsQueue";

const DEFAULT_MAX_CACHED_QUEUES = 20;
const DEFAULT_BUILD_CONCURRENCY = 12;
const SEGMENT_CACHE_TTL_MS = 60_000;
const MAX_SINGLE_CACHED_SEGMENT_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_SEGMENT_CACHE_BYTES = 32 * 1024 * 1024;
const STARTUP_SEGMENT_FETCH_TIMEOUT_MS = 45_000;

export interface CachedQueuePlaylist {
    playlist: string;
    gzipped: Buffer;
    builtAt: number;
    episodeCount: number;
    segmentCount: number;
    uncompressedBytes: number;
    gzipBytes: number;
}

export interface QueueBuildStatus {
    state: "ready" | "building" | "idle" | "error";
    completed: number;
    total: number;
    episodeCount?: number;
    segmentCount?: number;
    uncompressedBytes?: number;
    gzipBytes?: number;
    error?: string;
}

export interface StartupSegmentRef {
    playlistId: string;
    segment: string;
    params: URLSearchParams;
}

export interface EpisodeTransitionInfo {
    queueId: string;
    episodeIndex: number;
    lastSegmentNumber: number;
    prevProxyId?: string;
    nextProxyId?: string;
    firstSegments: StartupSegmentRef[];
}

export interface CachedSegmentResponse {
    status: number;
    contentType: string;
    body: Buffer;
    cachedAt: number;
}

export interface HlsPlaylistFetcher {
    getHlsMasterPlaylist: (
        itemId: string,
        proxyId: string,
        options?: any,
        signal?: AbortSignal,
    ) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;
    getHlsVariantPlaylist: (
        itemId: string,
        incomingParams: URLSearchParams,
        signal?: AbortSignal,
    ) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;
    getHlsSegment?: (
        itemId: string,
        playlistId: string,
        segment: string,
        incomingParams: URLSearchParams,
        signal?: AbortSignal,
        rangeHeader?: string,
    ) => Promise<{
        ok: boolean;
        status: number;
        statusText?: string;
        headers: { get: (name: string) => string | null };
        body?: NodeJS.ReadableStream | null;
        buffer?: () => Promise<Buffer>;
        text?: () => Promise<string>;
    }>;
    stopActiveEncoding?: (deviceId: string, playSessionId: string) => Promise<void>;
}

/**
 * Picks an adaptive HLS segment length for stitched multi-episode queues:
 * balances fewer `#EXTINF` entries for massive playlists with fast FFmpeg startup
 * at episode transitions and seeks.
 */
export function chooseQueueSegmentLength(itemCount: number): number | undefined {
    const rawOverride = parseInt(process.env.QUEUE_SEGMENT_LENGTH || "", 10);
    if (Number.isFinite(rawOverride) && rawOverride >= 2 && rawOverride <= 30) {
        return rawOverride;
    }
    if (itemCount <= 3) return undefined;
    if (itemCount <= 30) return 6;
    if (itemCount <= 150) return 8;
    return 10;
}

export function parseSegmentNumber(segmentName: string): number | null {
    const match = /^(-?\d+)\./.exec(segmentName);
    if (!match) return null;
    const n = parseInt(match[1], 10);
    return Number.isFinite(n) ? n : null;
}

export function isStartupSegmentName(segmentName: string): boolean {
    const num = parseSegmentNumber(segmentName);
    return num === -1 || num === 0;
}

function parseHlsSegmentUri(cleanUri: string): StartupSegmentRef | null {
    const qIdx = cleanUri.indexOf("?");
    const pathPart = qIdx === -1 ? cleanUri : cleanUri.slice(0, qIdx);
    const queryPart = qIdx === -1 ? "" : cleanUri.slice(qIdx + 1);
    const match = /^hls1\/([A-Za-z0-9_-]+)\/(-?\d+\.[A-Za-z0-9]+)$/i.exec(pathPart);
    if (!match) return null;
    return {
        playlistId: match[1],
        segment: match[2],
        params: new URLSearchParams(queryPart),
    };
}

function inspectEpisodeSegments(
    mediaPlaylist: string,
    itemId: string,
): { lastSegmentNumber: number; firstSegments: StartupSegmentRef[] } {
    let lastSegmentNumber = 0;
    let initSeg: StartupSegmentRef | null = null;
    let firstMediaSeg: StartupSegmentRef | null = null;

    const lines = mediaPlaylist.split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.startsWith("#")) {
            if (!initSeg && line.includes('URI="')) {
                const m = /URI="([^"]+)"/.exec(line);
                if (m?.[1]) {
                    const ref = parseHlsSegmentUri(sanitizeHlsUri(m[1], itemId));
                    if (ref) initSeg = ref;
                }
            }
            continue;
        }

        const ref = parseHlsSegmentUri(sanitizeHlsUri(line, itemId));
        if (!ref) continue;
        if (!firstMediaSeg) {
            firstMediaSeg = ref;
        }
        const num = parseSegmentNumber(ref.segment);
        if (num !== null && num > lastSegmentNumber) {
            lastSegmentNumber = num;
        }
    }

    const firstSegments: StartupSegmentRef[] = [];
    if (initSeg) firstSegments.push(initSeg);
    if (firstMediaSeg) firstSegments.push(firstMediaSeg);
    return { lastSegmentNumber, firstSegments };
}

function countPlaylistSegments(playlist: string): number {
    let count = 0;
    const lines = playlist.split("\n");
    for (const line of lines) {
        if (line.startsWith("#EXTINF:")) count++;
    }
    return count;
}

async function readStreamCapped(
    stream: NodeJS.ReadableStream,
    maxBytes: number,
): Promise<Buffer | null> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let overflowed = false;

        stream.on("data", (chunk: Buffer | string) => {
            if (overflowed) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
                overflowed = true;
                (stream as any).destroy?.();
                resolve(null);
                return;
            }
            chunks.push(buf);
        });
        stream.on("end", () => {
            if (!overflowed) resolve(Buffer.concat(chunks));
        });
        stream.on("error", (err) => {
            if (!overflowed) reject(err);
        });
    });
}

interface InFlightBuild {
    promise: Promise<CachedQueuePlaylist>;
    completed: number;
    total: number;
}

/**
 * Pre-warms, caches (plain + gzipped), and single-flight deduplicates stitched
 * multi-episode HLS playlists, PLUS handles smooth episode-to-episode transitions:
 * - Pre-warms Episode N+1's first segment 2 segments before Episode N finishes
 * - Coalesces simultaneous segment-0/init requests from multiple VRChat clients
 * - Stops Episode N-1's finished Jellyfin FFmpeg encoding once Episode N is playing
 */
export class QueuePlaylistCache {
    private cache = new Map<string, CachedQueuePlaylist>();
    private inFlight = new Map<string, InFlightBuild>();
    private lastErrors = new Map<string, string>();
    private proxyTransitions = new Map<string, EpisodeTransitionInfo>();

    private segmentCache = new Map<string, CachedSegmentResponse>();
    private segmentCacheBytes = 0;
    private inFlightSegments = new Map<string, Promise<CachedSegmentResponse | null>>();
    private prewarmedProxies = new Map<string, number>();
    private stoppedEncodings = new Set<string>();

    private readonly maxCached: number;
    private readonly concurrency: number;

    constructor(
        private readonly fetcher: HlsPlaylistFetcher,
        options: { maxCached?: number; concurrency?: number } = {},
    ) {
        this.maxCached = options.maxCached ?? DEFAULT_MAX_CACHED_QUEUES;
        this.concurrency = options.concurrency ?? DEFAULT_BUILD_CONCURRENCY;
    }

    public getCached(queueId: string): CachedQueuePlaylist | undefined {
        const entry = this.cache.get(queueId);
        if (!entry) return undefined;
        // Refresh LRU order
        this.cache.delete(queueId);
        this.cache.set(queueId, entry);
        return entry;
    }

    public getTransitionInfo(proxyId: string): EpisodeTransitionInfo | undefined {
        return this.proxyTransitions.get(proxyId);
    }

    public getStatus(queueId: string): QueueBuildStatus {
        const cached = this.cache.get(queueId);
        if (cached) {
            return {
                state: "ready",
                completed: cached.episodeCount,
                total: cached.episodeCount,
                episodeCount: cached.episodeCount,
                segmentCount: cached.segmentCount,
                uncompressedBytes: cached.uncompressedBytes,
                gzipBytes: cached.gzipBytes,
            };
        }

        const flight = this.inFlight.get(queueId);
        if (flight) {
            return {
                state: "building",
                completed: flight.completed,
                total: flight.total,
            };
        }

        const errMsg = this.lastErrors.get(queueId);
        const queue = QueueManager.getQueue(queueId);
        if (errMsg) {
            return {
                state: "error",
                completed: 0,
                total: queue?.items.length ?? 0,
                error: errMsg,
            };
        }

        return {
            state: "idle",
            completed: 0,
            total: queue?.items.length ?? 0,
        };
    }

    /** Kicks off a non-blocking background build right after POST /queues finishes. */
    public prewarm(queueId: string): void {
        if (this.cache.has(queueId) || this.inFlight.has(queueId)) {
            return;
        }
        this.getOrBuild(queueId).catch((err) => {
            console.warn(`Background pre-warm failed for queue ${queueId}:`, err?.message || err);
        });
    }

    public invalidate(queueId: string): void {
        this.cache.delete(queueId);
        this.lastErrors.delete(queueId);
    }

    /**
     * Called whenever `/v/:id/hls1/:playlistId/:segment` is requested:
     * 1. When within 2 segments of the end of Episode k, pre-warms Episode k+1's segment 0
     *    (so Unraid disk spin-up + Arc A380 FFmpeg init finish BEFORE the transition!).
     * 2. Once Episode k reaches segment >= 1, stops Episode k-1's finished Jellyfin encoding
     *    so zombie transcodes don't pile up on the GPU.
     */
    public notifySegmentRequested(proxyId: string, segmentName: string): void {
        const info = this.proxyTransitions.get(proxyId);
        if (!info) return;

        const segNum = parseSegmentNumber(segmentName);
        if (segNum === null) return;

        // 1. Lookahead pre-warm for Episode k+1 when Episode k is near its end
        if (info.nextProxyId && segNum >= Math.max(0, info.lastSegmentNumber - 2)) {
            this.prewarmEpisodeStart(info.nextProxyId);
        }

        // 2. Clean up Episode k-1's active Jellyfin FFmpeg process once Episode k is smoothly playing
        if (info.prevProxyId && segNum >= 1 && !this.stoppedEncodings.has(info.prevProxyId)) {
            this.stoppedEncodings.add(info.prevProxyId);
            if (this.stoppedEncodings.size > 2000) {
                this.stoppedEncodings.clear();
            }
            const prevProxy = ProxyManager.getProxy(info.prevProxyId);
            if (prevProxy && this.fetcher.stopActiveEncoding) {
                const deviceId = JellyfinClient.getHlsDeviceId(prevProxy.id);
                const playSessionId = prevProxy.options?.playSessionId || prevProxy.id;
                void this.fetcher.stopActiveEncoding(deviceId, playSessionId);
            }
        }
    }

    public prewarmEpisodeStart(proxyId: string): void {
        if (!this.fetcher.getHlsSegment) return;
        const now = Date.now();
        const lastAttempt = this.prewarmedProxies.get(proxyId) || 0;
        if (now - lastAttempt < SEGMENT_CACHE_TTL_MS) {
            return;
        }

        const proxy = ProxyManager.getProxy(proxyId);
        const info = this.proxyTransitions.get(proxyId);
        if (!proxy || !info || info.firstSegments.length === 0) {
            return;
        }

        this.prewarmedProxies.set(proxyId, now);
        if (this.prewarmedProxies.size > 1000) {
            for (const [k, ts] of this.prewarmedProxies.entries()) {
                if (now - ts >= SEGMENT_CACHE_TTL_MS) {
                    this.prewarmedProxies.delete(k);
                }
            }
        }

        // Fetch init segment (if fMP4) then segment 0 sequentially so FFmpeg initializes cleanly once
        void (async () => {
            for (const ref of info.firstSegments) {
                const merged = mergeHlsSegmentParams(proxy.options?.hlsBaseParams, ref.params);
                try {
                    await this.getOrFetchStartupSegment(
                        proxy.id,
                        proxy.itemId,
                        ref.playlistId,
                        ref.segment,
                        merged,
                    );
                } catch (err: any) {
                    console.warn(
                        `Lookahead pre-warm failed for ${proxy.id}/${ref.segment}:`,
                        err?.message || err,
                    );
                    break;
                }
            }
        })();
    }

    private pruneSegmentCache(now: number): void {
        for (const [key, entry] of this.segmentCache.entries()) {
            if (now - entry.cachedAt >= SEGMENT_CACHE_TTL_MS) {
                this.segmentCache.delete(key);
                this.segmentCacheBytes = Math.max(0, this.segmentCacheBytes - entry.body.length);
            }
        }
    }

    private storeSegmentInCache(key: string, entry: CachedSegmentResponse): void {
        const now = Date.now();
        this.pruneSegmentCache(now);

        if (entry.body.length > MAX_SINGLE_CACHED_SEGMENT_BYTES) {
            return;
        }

        const existing = this.segmentCache.get(key);
        if (existing) {
            this.segmentCache.delete(key);
            this.segmentCacheBytes = Math.max(0, this.segmentCacheBytes - existing.body.length);
        }

        while (
            this.segmentCache.size > 0 &&
            this.segmentCacheBytes + entry.body.length > MAX_TOTAL_SEGMENT_CACHE_BYTES
        ) {
            const oldestKey = this.segmentCache.keys().next().value;
            if (oldestKey === undefined) break;
            const oldest = this.segmentCache.get(oldestKey);
            this.segmentCache.delete(oldestKey);
            if (oldest) {
                this.segmentCacheBytes = Math.max(0, this.segmentCacheBytes - oldest.body.length);
            }
        }

        this.segmentCache.set(key, entry);
        this.segmentCacheBytes += entry.body.length;
    }

    /**
     * Fetches, single-flight coalesces, and briefly caches startup segments (`-1.*` and `0.*`).
     * Returns `null` if the segment is too large or non-OK so callers can fall back to direct streaming.
     */
    public async getOrFetchStartupSegment(
        proxyId: string,
        itemId: string,
        playlistId: string,
        segment: string,
        params: URLSearchParams,
    ): Promise<CachedSegmentResponse | null> {
        if (!this.fetcher.getHlsSegment) return null;

        const key = `${proxyId}/${playlistId}/${segment}`;
        const now = Date.now();
        const cached = this.segmentCache.get(key);
        if (cached) {
            if (now - cached.cachedAt < SEGMENT_CACHE_TTL_MS) {
                return cached;
            }
            this.segmentCache.delete(key);
            this.segmentCacheBytes = Math.max(0, this.segmentCacheBytes - cached.body.length);
        }

        const existingFlight = this.inFlightSegments.get(key);
        if (existingFlight) {
            return existingFlight;
        }

        const promise = (async (): Promise<CachedSegmentResponse | null> => {
            const timeoutController = new AbortController();
            const timer = setTimeout(() => timeoutController.abort(), STARTUP_SEGMENT_FETCH_TIMEOUT_MS);
            timer.unref?.();

            try {
                const res = await this.fetcher.getHlsSegment!(
                    itemId,
                    playlistId,
                    segment,
                    params,
                    timeoutController.signal,
                );
                if (!res.ok) {
                    if (res.body && typeof (res.body as any).resume === "function") {
                        (res.body as any).resume();
                    }
                    return null;
                }

                let body: Buffer | null = null;
                if (res.body) {
                    body = await readStreamCapped(res.body, MAX_SINGLE_CACHED_SEGMENT_BYTES);
                } else if (typeof res.buffer === "function") {
                    const b = await res.buffer();
                    body = b.length <= MAX_SINGLE_CACHED_SEGMENT_BYTES ? b : null;
                }
                if (!body) return null;

                const contentType =
                    res.headers.get("content-type") ||
                    (segment.toLowerCase().endsWith(".ts") ? "video/mp2t" : "video/mp4");
                const entry: CachedSegmentResponse = {
                    status: res.status,
                    contentType,
                    body,
                    cachedAt: Date.now(),
                };
                this.storeSegmentInCache(key, entry);
                return entry;
            } finally {
                clearTimeout(timer);
            }
        })().finally(() => {
            this.inFlightSegments.delete(key);
        });

        this.inFlightSegments.set(key, promise);
        return promise;
    }

    public async getOrBuild(queueId: string): Promise<CachedQueuePlaylist> {
        const cached = this.getCached(queueId);
        if (cached) {
            return cached;
        }

        const existingFlight = this.inFlight.get(queueId);
        if (existingFlight) {
            return existingFlight.promise;
        }

        const queue = QueueManager.getQueue(queueId);
        if (!queue) {
            throw Object.assign(new Error("Queue not found or expired"), { status: 404 });
        }

        this.lastErrors.delete(queueId);
        const tracker: InFlightBuild = {
            completed: 0,
            total: queue.items.length,
            promise: null as unknown as Promise<CachedQueuePlaylist>,
        };

        tracker.promise = this.buildPlaylist(queueId, tracker)
            .then((built) => {
                this.storeInCache(queueId, built);
                return built;
            })
            .catch((err) => {
                this.lastErrors.set(queueId, err instanceof Error ? err.message : String(err));
                throw err;
            })
            .finally(() => {
                this.inFlight.delete(queueId);
            });

        this.inFlight.set(queueId, tracker);
        return tracker.promise;
    }

    private storeInCache(queueId: string, built: CachedQueuePlaylist): void {
        if (this.cache.has(queueId)) {
            this.cache.delete(queueId);
        }
        this.cache.set(queueId, built);

        while (this.cache.size > this.maxCached) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey !== undefined) {
                this.cache.delete(oldestKey);
            } else {
                break;
            }
        }
    }

    private async buildPlaylist(
        queueId: string,
        tracker: InFlightBuild,
    ): Promise<CachedQueuePlaylist> {
        const queue = QueueManager.getQueue(queueId);
        if (!queue) {
            throw Object.assign(new Error("Queue not found or expired"), { status: 404 });
        }

        const entries = queue.items;
        const orderedResults: Array<
            (QueueEpisodePlaylist & { lastSegmentNumber: number; firstSegments: StartupSegmentRef[] }) | null
        > = new Array(entries.length).fill(null);
        const baseParamUpdates: Array<{ proxyId: string; baseParams: Record<string, string> }> = [];
        let cursor = 0;

        const workerCount = Math.min(this.concurrency, Math.max(1, entries.length));
        await Promise.all(
            Array.from({ length: workerCount }, async () => {
                while (cursor < entries.length) {
                    const idx = cursor++;
                    const entry = entries[idx];
                    const proxy = ProxyManager.getProxy(entry.proxyId);
                    if (!proxy) {
                        tracker.completed++;
                        continue;
                    }

                    const masterRes = await this.fetcher.getHlsMasterPlaylist(
                        proxy.itemId,
                        proxy.id,
                        proxy.options,
                    );
                    if (!masterRes.ok) {
                        throw new Error(`Master playlist failed for ${entry.name}: ${masterRes.status}`);
                    }
                    const masterText = await masterRes.text();
                    const variantUri = extractFirstVariantUri(masterText);
                    if (!variantUri) {
                        throw new Error(`No HLS variant found in master playlist for ${entry.name}`);
                    }

                    const parsedVariant = new URL(variantUri, "http://hls.local/");
                    const variantParams = sanitizeIncomingHlsQuery(
                        Object.fromEntries(parsedVariant.searchParams.entries()),
                    );

                    const mediaRes = await this.fetcher.getHlsVariantPlaylist(
                        proxy.itemId,
                        variantParams,
                    );
                    if (!mediaRes.ok) {
                        throw new Error(`Media playlist failed for ${entry.name}: ${mediaRes.status}`);
                    }
                    const mediaPlaylist = await mediaRes.text();
                    const commonParams = extractCommonSegmentParams(mediaPlaylist, proxy.itemId);
                    if (Object.keys(commonParams).length > 0) {
                        baseParamUpdates.push({ proxyId: proxy.id, baseParams: commonParams });
                    }
                    const { lastSegmentNumber, firstSegments } = inspectEpisodeSegments(
                        mediaPlaylist,
                        proxy.itemId,
                    );

                    orderedResults[idx] = {
                        proxyId: proxy.id,
                        itemId: proxy.itemId,
                        mediaPlaylist,
                        stripParams: commonParams,
                        lastSegmentNumber,
                        firstSegments,
                    };
                    tracker.completed++;
                }
            }),
        );

        const activeEpisodes = orderedResults.filter(
            (
                item,
            ): item is QueueEpisodePlaylist & {
                lastSegmentNumber: number;
                firstSegments: StartupSegmentRef[];
            } => item !== null,
        );
        if (activeEpisodes.length === 0) {
            throw Object.assign(new Error("No active episodes remain in this queue."), { status: 404 });
        }

        // Index episode transition metadata for lookahead pre-warming & old-transcode cleanup
        for (let i = 0; i < activeEpisodes.length; i++) {
            const ep = activeEpisodes[i];
            this.proxyTransitions.set(ep.proxyId, {
                queueId,
                episodeIndex: i,
                lastSegmentNumber: ep.lastSegmentNumber,
                prevProxyId: i > 0 ? activeEpisodes[i - 1].proxyId : undefined,
                nextProxyId: i + 1 < activeEpisodes.length ? activeEpisodes[i + 1].proxyId : undefined,
                firstSegments: ep.firstSegments,
            });
        }

        // Persist all factored episode base params in ONE atomic disk write
        if (baseParamUpdates.length > 0) {
            ProxyManager.setHlsBaseParamsBulk(baseParamUpdates);
        }

        const playlist = stitchHlsPlaylists(activeEpisodes);
        const uncompressedBytes = Buffer.byteLength(playlist, "utf8");
        const gzipped = zlib.gzipSync(Buffer.from(playlist, "utf8"), { level: 6 });
        const segmentCount = countPlaylistSegments(playlist);

        console.log(
            `Built queue ${queueId} (${activeEpisodes.length} eps, ${segmentCount} segments, ` +
                `${(uncompressedBytes / 1024).toFixed(1)} KB -> ${(gzipped.length / 1024).toFixed(1)} KB gzip)`,
        );

        return {
            playlist,
            gzipped,
            builtAt: Date.now(),
            episodeCount: activeEpisodes.length,
            segmentCount,
            uncompressedBytes,
            gzipBytes: gzipped.length,
        };
    }
}

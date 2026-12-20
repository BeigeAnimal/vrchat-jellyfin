// src/webserver/index.ts

import express from "express";
import http from "http";
import zlib from "zlib";
import { randomBytes } from "crypto";
import ProxyManager from "../jellyfin/proxy/proxyManager";
import QueueManager from "../jellyfin/queue/queueManager";
import { client } from "../jellyfin";
import { ProxyOptions, SubtitleMethod } from "../jellyfin/proxy/proxy";
import { isAllowedImageType, sanitizeImageQuery } from "../jellyfin/imageUrl";
import {
    isValidHlsPlaylistId,
    isValidHlsSegmentName,
    isValidStreamFilenameStem,
    rewriteHlsPlaylist,
    sanitizeIncomingHlsQuery,
    sanitizeStreamTitleSlug,
} from "../jellyfin/hlsRewrite";
import { mergeHlsSegmentParams } from "../jellyfin/hlsQueue";
import { isAbortOrDisconnectError, pipeUpstreamResponse } from "./streamProxy";
import { WebUiAuth } from "./auth";
import {
    chooseQueueSegmentLength,
    isStartupSegmentName,
    QueuePlaylistCache,
} from "./queuePlaylistCache";

const app = express();
app.disable("x-powered-by");
app.set("case sensitive routing", true);

const webUiAuth = WebUiAuth.fromEnv();
if (webUiAuth.trustProxy) {
    app.set("trust proxy", webUiAuth.trustProxy);
}

const queuePlaylistCache = new QueuePlaylistCache(client);

let jellyfinReady = false;

const HOP_BY_HOP_HEADERS = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
]);

function parseBoundedInt(raw: unknown, fallback: number, min: number, max: number): number {
    const parsed = parseInt(String(raw ?? ""), 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(Math.max(parsed, min), max);
}

// Default-deny WebUI authentication gatekeeper: MUST be mounted before static assets, body parsers, and all routes.
// Only exact stream link endpoints (/v/*) and the login endpoints are reachable without a valid session cookie.
app.use(webUiAuth.middleware);

const MAX_QUEUE_ITEMS = 500;

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

app.use("/assets", express.static("dist/client", { dotfiles: "ignore", cacheControl: false }));

function requireJellyfin(req: express.Request, res: express.Response, next: express.NextFunction) {
    if (!jellyfinReady) {
        res.status(503).json({ error: "Jellyfin authentication not ready; retry shortly." });
        return;
    }
    next();
}

// Serve the index.html file from the correct directory
app.get("/", (req, res) => {
    res.sendFile("index.html", { root: "dist/client", cacheControl: false });
});

app.get("/healthz", (_req, res) => {
    res.json({ ok: true, jellyfinReady });
});

// Legacy endpoint - keep for backward compatibility (guarded against unhandled rejections)
app.get("/i", requireJellyfin, async (req, res) => {
    try {
        const items = await client.getPlayableMedia();
        res.json(items);
    } catch (error) {
        console.error("Error fetching playable media:", error);
        res.status(500).json({ error: "Failed to fetch playable media" });
    }
});

// New modern UI endpoints
app.get("/libraries", requireJellyfin, async (req, res) => {
    try {
        const libraries = await client.getLibraries();
        res.json(libraries);
    } catch (error) {
        console.error("Error fetching libraries:", error);
        res.status(500).json({ error: "Failed to fetch libraries" });
    }
});

function parseGenreIdsParam(raw: unknown): string[] | undefined {
    const parts: string[] = [];
    const pushRaw = (val: unknown) => {
        if (typeof val !== "string") return;
        for (const piece of val.split(",")) {
            const trimmed = piece.trim();
            if (trimmed && trimmed.length <= 128) {
                parts.push(trimmed);
            }
        }
    };
    if (Array.isArray(raw)) {
        for (const item of raw) pushRaw(item);
    } else {
        pushRaw(raw);
    }
    return parts.length > 0 ? Array.from(new Set(parts)).slice(0, 30) : undefined;
}

app.get("/libraries/:libraryId/genres", requireJellyfin, async (req, res) => {
    try {
        const genres = await client.getLibraryGenres(req.params.libraryId);
        res.json(genres);
    } catch (error) {
        console.error("Error fetching library genres:", error);
        res.status(500).json({ error: "Failed to fetch genres" });
    }
});

app.get("/libraries/:libraryId/items", requireJellyfin, async (req, res) => {
    try {
        const { libraryId } = req.params;
        const { search, limit, offset, groupCollections, genreIds } = req.query;
        const safeLimit = parseBoundedInt(limit, 50, 1, 200);
        const safeOffset = parseBoundedInt(offset, 0, 0, Number.MAX_SAFE_INTEGER);
        const shouldGroupCollections = groupCollections !== "false" && groupCollections !== "0";
        const parsedGenreIds = parseGenreIdsParam(genreIds);
        const items = await client.getLibraryItems(
            libraryId,
            typeof search === "string" ? search : undefined,
            safeLimit,
            safeOffset,
            shouldGroupCollections,
            parsedGenreIds,
        );
        res.json(items);
    } catch (error) {
        console.error("Error fetching library items:", error);
        res.status(500).json({ error: "Failed to fetch library items" });
    }
});

app.get("/api/collections/genres", requireJellyfin, async (_req, res) => {
    try {
        const genres = await client.getCollectionGenres();
        res.json(genres);
    } catch (error) {
        console.error("Error fetching collection genres:", error);
        res.status(500).json({ error: "Failed to fetch collection genres" });
    }
});

app.get("/api/collections", requireJellyfin, async (req, res) => {
    try {
        const { search, limit, offset, genreIds } = req.query;
        const safeLimit = parseBoundedInt(limit, 50, 1, 200);
        const safeOffset = parseBoundedInt(offset, 0, 0, Number.MAX_SAFE_INTEGER);
        const parsedGenreIds = parseGenreIdsParam(genreIds);
        const collections = await client.getCollections(
            typeof search === "string" ? search : undefined,
            safeLimit,
            safeOffset,
            parsedGenreIds,
        );
        res.json(collections);
    } catch (error) {
        console.error("Error fetching collections:", error);
        res.status(500).json({ error: "Failed to fetch collections" });
    }
});

app.get("/api/collections/:collectionId/items", requireJellyfin, async (req, res) => {
    try {
        const { collectionId } = req.params;
        const { limit, offset } = req.query;
        const safeLimit = parseBoundedInt(limit, 100, 1, MAX_QUEUE_ITEMS);
        const safeOffset = parseBoundedInt(offset, 0, 0, Number.MAX_SAFE_INTEGER);
        const items = await client.getCollectionItems(collectionId, safeLimit, safeOffset);
        res.json(items);
    } catch (error) {
        console.error("Error fetching collection items:", error);
        res.status(500).json({ error: "Failed to fetch collection items" });
    }
});

app.get("/api/collections/:collectionId/playable", requireJellyfin, async (req, res) => {
    try {
        const { collectionId } = req.params;
        const items = await client.getCollectionPlayableItems(collectionId, MAX_QUEUE_ITEMS);
        res.json(items);
    } catch (error) {
        console.error("Error resolving playable collection items:", error);
        res.status(500).json({ error: "Failed to resolve collection items for queue" });
    }
});

app.get("/tvshows/:showId/seasons", requireJellyfin, async (req, res) => {
    try {
        const { showId } = req.params;
        const seasons = await client.getTVShowSeasons(showId);
        res.json(seasons);
    } catch (error) {
        console.error("Error fetching TV show seasons:", error);
        res.status(500).json({ error: "Failed to fetch seasons" });
    }
});

app.get("/tvshows/:showId/episodes", requireJellyfin, async (req, res) => {
    try {
        const { showId } = req.params;
        const episodes = await client.getTVShowAllEpisodes(showId);
        res.json(episodes);
    } catch (error) {
        console.error("Error fetching TV show episodes:", error);
        res.status(500).json({ error: "Failed to fetch show episodes" });
    }
});

app.get("/seasons/:seasonId/episodes", requireJellyfin, async (req, res) => {
    try {
        const { seasonId } = req.params;
        const seriesId =
            typeof req.query.seriesId === "string" && req.query.seriesId.trim()
                ? req.query.seriesId.trim()
                : undefined;
        const episodes = await client.getSeasonEpisodes(seasonId, seriesId);
        res.json(episodes);
    } catch (error) {
        console.error("Error fetching season episodes:", error);
        res.status(500).json({ error: "Failed to fetch episodes" });
    }
});

app.get("/items/:itemId/details", requireJellyfin, async (req, res) => {
    try {
        const { itemId } = req.params;
        const details = await client.getItemDetails(itemId);
        if (!details) {
            return res.status(404).json({ error: "Item not found" });
        }
        res.json(details);
    } catch (error) {
        console.error("Error fetching item details:", error);
        res.status(500).json({ error: "Failed to fetch item details" });
    }
});

const ALLOWED_SUBTITLE_METHODS = new Set<string>([
    SubtitleMethod.Encode,
    SubtitleMethod.Embed,
    SubtitleMethod.Drop,
]);

async function buildProxyOptionsFromInput(
    itemId: string,
    input: {
        audioStreamIndex?: unknown;
        subtitleStreamIndex?: unknown;
        subtitleMethod?: unknown;
        bakeSubtitles?: unknown;
        segmentContainer?: unknown;
        segmentLength?: unknown;
        uniformTranscode?: unknown;
        videoBitrate?: unknown;
        maxWidth?: unknown;
        maxHeight?: unknown;
        directPlay?: unknown;
    },
    preResolvedMediaSourceId?: string,
): Promise<{ options?: ProxyOptions; error?: string }> {
    const proxyOptions: ProxyOptions = {};

    if (input.audioStreamIndex != null) {
        const parsedAudio = Number(input.audioStreamIndex);
        if (!Number.isInteger(parsedAudio) || parsedAudio < 0) {
            return { error: "audioStreamIndex must be a non-negative integer" };
        }
        proxyOptions.audioStreamIndex = parsedAudio;
    }

    if (input.subtitleMethod !== undefined && input.subtitleMethod !== null) {
        if (typeof input.subtitleMethod !== "string" || !ALLOWED_SUBTITLE_METHODS.has(input.subtitleMethod)) {
            return { error: "subtitleMethod must be Encode, Embed, or Drop" };
        }
    }

    if (input.subtitleStreamIndex != null) {
        const parsedSub = Number(input.subtitleStreamIndex);
        if (!Number.isInteger(parsedSub) || parsedSub < 0) {
            return { error: "subtitleStreamIndex must be a non-negative integer" };
        }
        proxyOptions.subtitleStreamIndex = parsedSub;

        if (typeof input.subtitleMethod === "string") {
            proxyOptions.subtitleMethod = input.subtitleMethod as SubtitleMethod;
        } else if (input.bakeSubtitles === false) {
            proxyOptions.subtitleMethod = SubtitleMethod.Embed;
        } else {
            // Default: bake (burn) subtitles directly into video frames for VRChat
            proxyOptions.subtitleMethod = SubtitleMethod.Encode;
        }
    }

    if (input.segmentContainer === "ts" || input.segmentContainer === "mp4") {
        proxyOptions.segmentContainer = input.segmentContainer;
    }

    if (typeof input.segmentLength === "number" && Number.isInteger(input.segmentLength)) {
        if (input.segmentLength >= 2 && input.segmentLength <= 30) {
            proxyOptions.segmentLength = input.segmentLength;
        }
    }

    if (input.uniformTranscode === true) {
        proxyOptions.uniformTranscode = true;
    }

    if (input.videoBitrate != null) {
        const parsedBitrate = Math.round(Number(input.videoBitrate));
        if (!Number.isFinite(parsedBitrate) || parsedBitrate < 250_000 || parsedBitrate > 200_000_000) {
            return { error: "videoBitrate must be between 250000 (0.25 Mbps) and 200000000 (200 Mbps)" };
        }
        proxyOptions.videoBitrate = parsedBitrate;
    }

    if (input.maxWidth != null) {
        const parsedWidth = Math.round(Number(input.maxWidth));
        if (!Number.isFinite(parsedWidth) || parsedWidth < 320 || parsedWidth > 7680) {
            return { error: "maxWidth must be between 320 and 7680" };
        }
        proxyOptions.maxWidth = parsedWidth;
    }

    if (input.maxHeight != null) {
        const parsedHeight = Math.round(Number(input.maxHeight));
        if (!Number.isFinite(parsedHeight) || parsedHeight < 180 || parsedHeight > 4320) {
            return { error: "maxHeight must be between 180 and 4320" };
        }
        proxyOptions.maxHeight = parsedHeight;
    }

    // Cannot use static Direct Play when baking subtitles into video frames
    const isBaking =
        proxyOptions.subtitleStreamIndex !== undefined &&
        proxyOptions.subtitleMethod === SubtitleMethod.Encode;
    if (input.directPlay === true && !isBaking) {
        proxyOptions.directPlay = true;
    }

    proxyOptions.mediaSourceId = preResolvedMediaSourceId || (await client.getMediaSourceId(itemId));
    proxyOptions.playSessionId = randomBytes(16).toString("hex");
    return { options: proxyOptions };
}

// Mint capability stream URL (gate this UI behind your auth proxy; leave /v/* open for VR clients).
// Auth lifecycle: token is the capability; after PROXY_TTL_MS expiry there is no refresh —
// operator must re-mint via this endpoint. See docs/capability-urls.md.
app.post("/i/:id", requireJellyfin, async (req, res) => {
    try {
        const itemId = req.params.id;
        const { options, error } = await buildProxyOptionsFromInput(itemId, req.body ?? {});
        if (error || !options) {
            res.status(400).json({ error: error || "Invalid stream options" });
            return;
        }

        const proxy = ProxyManager.createProxy(itemId, options);
        const hlsSlug = sanitizeStreamTitleSlug(req.body?.title, "master", true);
        const mp4Slug = sanitizeStreamTitleSlug(req.body?.title, "direct", false);
        const streamSlug = sanitizeStreamTitleSlug(req.body?.title, "", false);
        res.json({
            id: proxy.id,
            hlsPath: `/v/${proxy.id}/${hlsSlug}.m3u8`,
            directPath: `/v/${proxy.id}/${mp4Slug}.mp4`,
            streamPath: streamSlug ? `/v/${proxy.id}/${streamSlug}.mp4` : `/v/${proxy.id}`,
            expiresAt: new Date(proxy.createdAt.getTime() + ProxyManager.PROXY_TIMEOUT).toISOString(),
        });
    } catch (error) {
        console.error("Error minting capability URL:", error);
        res.status(500).json({ error: "Failed to mint stream URL" });
    }
});

// Mint a multi-episode / multi-season queue (returns both a single continuous HLS playlist
// under /v/q/:id/playlist.m3u8 AND individual capability URLs for each queued item).
app.post("/queues", requireJellyfin, async (req, res) => {
    try {
        const { items, name, segmentContainer, directPlay, bakeSubtitles, subtitleMethod, videoBitrate, maxWidth, maxHeight } =
            req.body ?? {};
        if (!Array.isArray(items) || items.length === 0) {
            res.status(400).json({ error: "Queue must contain at least one item" });
            return;
        }
        if (items.length > MAX_QUEUE_ITEMS) {
            res.status(400).json({ error: `Queue cannot exceed ${MAX_QUEUE_ITEMS} items` });
            return;
        }

        // Validate itemIds upfront, then batch-resolve all MediaSourceIds in 1-2 Jellyfin calls
        const normalizedItems = items.map((rawItem: any) => {
            const itemId = typeof rawItem?.itemId === "string" ? rawItem.itemId.trim() : "";
            if (!itemId) {
                throw Object.assign(new Error("Each queued item must have an itemId"), { status: 400 });
            }
            return { rawItem, itemId };
        });

        const mediaSourceMap = await client.getMediaSourceIds(normalizedItems.map((x) => x.itemId));
        const queueSegmentLength = chooseQueueSegmentLength(normalizedItems.length);
        const isMultiItemQueue = normalizedItems.length > 1;
        // Default multi-episode queues to MPEG-TS + uniform H.264/AAC 48kHz stereo so VRChat AVPro
        // never stalls across #EXT-X-DISCONTINUITY boundaries when episode codecs/resolutions differ.
        const defaultQueueContainer = isMultiItemQueue ? "ts" : undefined;

        const proxySpecs: Array<{
            itemId: string;
            options: ProxyOptions;
            name: string;
            subtitle?: string;
        }> = [];

        for (const { rawItem, itemId } of normalizedItems) {
            const { options, error } = await buildProxyOptionsFromInput(
                itemId,
                {
                    audioStreamIndex: rawItem.audioStreamIndex,
                    subtitleStreamIndex: rawItem.subtitleStreamIndex,
                    subtitleMethod: rawItem.subtitleMethod ?? subtitleMethod,
                    bakeSubtitles: rawItem.bakeSubtitles ?? bakeSubtitles,
                    segmentContainer: rawItem.segmentContainer ?? segmentContainer ?? defaultQueueContainer,
                    segmentLength: rawItem.segmentLength ?? queueSegmentLength,
                    uniformTranscode: isMultiItemQueue,
                    videoBitrate: rawItem.videoBitrate ?? videoBitrate,
                    maxWidth: rawItem.maxWidth ?? maxWidth,
                    maxHeight: rawItem.maxHeight ?? maxHeight,
                    directPlay: rawItem.directPlay ?? directPlay,
                },
                mediaSourceMap.get(itemId),
            );
            if (error || !options) {
                throw Object.assign(new Error(error || "Invalid item options"), { status: 400 });
            }
            proxySpecs.push({
                itemId,
                options,
                name: typeof rawItem.name === "string" && rawItem.name.trim() ? rawItem.name.trim() : itemId,
                subtitle: typeof rawItem.subtitle === "string" ? rawItem.subtitle : undefined,
            });
        }

        // Single atomic disk write for all proxies in the queue
        const createdProxies = ProxyManager.createProxiesBulk(
            proxySpecs.map((s) => ({ itemId: s.itemId, options: s.options })),
        );

        const mintedEntries = createdProxies.map((proxy, idx) => {
            const spec = proxySpecs[idx];
            const itemTitle = spec.subtitle ? `${spec.subtitle} - ${spec.name}` : spec.name;
            const hlsSlug = sanitizeStreamTitleSlug(itemTitle, "master", true);
            const mp4Slug = sanitizeStreamTitleSlug(itemTitle, "direct", false);
            return {
                proxyId: proxy.id,
                itemId: spec.itemId,
                name: spec.name,
                subtitle: spec.subtitle,
                hlsPath: `/v/${proxy.id}/${hlsSlug}.m3u8`,
                directPath: `/v/${proxy.id}/${mp4Slug}.mp4`,
                streamPath: `/v/${proxy.id}/${mp4Slug}.mp4`,
            };
        });

        let derivedQueueName = typeof name === "string" && name.trim() ? name.trim() : "";
        if (!derivedQueueName && proxySpecs.length > 0) {
            const subtitles = proxySpecs.map((s) => (s.subtitle || "").trim()).filter(Boolean);
            const uniqueSubtitles = new Set(subtitles);
            const prefixes = proxySpecs
                .map((s) => (s.subtitle || "").split(" · ")[0].trim())
                .filter(Boolean);
            const uniquePrefixes = new Set(prefixes);
            if (subtitles.length === proxySpecs.length && uniqueSubtitles.size === 1) {
                derivedQueueName = subtitles[0];
            } else if (prefixes.length === proxySpecs.length && uniquePrefixes.size === 1) {
                derivedQueueName = prefixes[0];
            } else if (proxySpecs.length === 1) {
                derivedQueueName = proxySpecs[0].name;
            } else {
                derivedQueueName = `${proxySpecs[0].name}_Queue`;
            }
        }
        const queueSlug = sanitizeStreamTitleSlug(derivedQueueName, "playlist", false);

        const queue = QueueManager.createQueue(
            mintedEntries.map((m) => ({
                proxyId: m.proxyId,
                itemId: m.itemId,
                name: m.name,
                subtitle: m.subtitle,
            })),
            typeof name === "string" ? name : undefined,
        );

        // Immediately pre-warm and cache the stitched HLS playlist in the background so it is
        // ready in RAM by the time the user pastes the link into VRChat.
        queuePlaylistCache.prewarm(queue.id);

        res.json({
            id: queue.id,
            playlistPath: `/v/q/${queue.id}/${queueSlug}.m3u8`,
            segmentLength: queueSegmentLength ?? null,
            items: mintedEntries,
            expiresAt: new Date(queue.createdAt.getTime() + ProxyManager.PROXY_TIMEOUT).toISOString(),
        });
    } catch (error: any) {
        if (error?.status === 400) {
            res.status(400).json({ error: error.message });
            return;
        }
        console.error("Error creating queue:", error);
        res.status(500).json({ error: "Failed to create queue" });
    }
});

// Live pre-warm status for a queued stitched playlist (WebUI authenticated only)
app.get("/queues/:queueId/status", requireJellyfin, (req, res) => {
    const queue = QueueManager.getQueue(req.params.queueId);
    if (!queue) {
        res.status(404).json({ error: "Queue not found or expired" });
        return;
    }
    res.json(queuePlaylistCache.getStatus(queue.id));
});

// Proxy Jellyfin artwork. Browser only ever sees /img/... — api_key stays server-side.
app.get("/img/:itemId", requireJellyfin, async (req, res) => {
    const { itemId } = req.params;
    if (!itemId || itemId.includes("..") || itemId.includes("/")) {
        res.status(400).send("Invalid item id");
        return;
    }

    const sanitized = sanitizeImageQuery(req.query as Record<string, unknown>);
    if (!sanitized || !isAllowedImageType(sanitized.imageType)) {
        res.status(400).send("Invalid image type or query");
        return;
    }

    const abortController = new AbortController();
    const onEarlyClose = () => {
        if (!res.writableEnded) {
            abortController.abort();
        }
    };
    res.on("close", onEarlyClose);

    try {
        const ifNoneMatch =
            typeof req.headers["if-none-match"] === "string" ? req.headers["if-none-match"] : undefined;
        const response = await client.getItemImage(
            itemId,
            sanitized.imageType,
            {
                tag: sanitized.tag,
                maxWidth: sanitized.maxWidth,
                maxHeight: sanitized.maxHeight,
            },
            abortController.signal,
            ifNoneMatch,
        );

        res.off("close", onEarlyClose);

        const cacheControl = sanitized.tag
            ? "private, max-age=604800, immutable"
            : "private, max-age=3600";

        if (response.status === 304) {
            const etag = response.headers.get("etag");
            if (etag) res.setHeader("ETag", etag);
            res.setHeader("Cache-Control", cacheControl);
            res.status(304).end();
            return;
        }

        if (!response.ok || !response.body) {
            if (!res.headersSent) {
                res.status(response.status === 404 ? 404 : 502).send("Image unavailable");
            }
            return;
        }

        const contentType = response.headers.get("content-type");
        const etag = response.headers.get("etag");
        if (contentType) res.setHeader("Content-Type", contentType);
        if (etag) res.setHeader("ETag", etag);
        res.setHeader("Cache-Control", cacheControl);

        await pipeUpstreamResponse(req, res, response.body, abortController, `/img/${itemId}`);
    } catch (err) {
        res.off("close", onEarlyClose);
        if (abortController.signal.aborted || isAbortOrDisconnectError(err)) {
            return;
        }
        console.error("Error in /img/:itemId route:", err);
        if (!res.headersSent) {
            res.status(500).send("Internal server error while proxying image");
        } else if (!res.writableEnded) {
            res.destroy();
        }
    }
});

// Endpoint to fetch subtitle streams
app.get("/subtitles/:itemId", requireJellyfin, async (req, res) => {
    const itemId = req.params.itemId;
    try {
        const subtitleStreams = await client.getSubtitleStreams(itemId);
        res.json({ subtitleStreams });
    } catch (error) {
        console.error("Error fetching subtitle streams:", error);
        res.status(500).json({ error: "Failed to fetch subtitle streams." });
    }
});

// Continuous multi-episode / multi-season HLS playlist under /v/* (works with existing /v/* proxy rules)
// Supports both legacy `playlist.m3u8` and title-based `<Title>.m3u8` URLs.
// Backed by QueuePlaylistCache (pre-warmed on POST /queues, single-flight deduplicated, compacted & gzipped).
app.get("/v/q/:queueId/:filename.m3u8", async (req, res) => {
    if (!isValidStreamFilenameStem(req.params.filename)) {
        res.status(400).send("Invalid queue playlist filename.");
        return;
    }
    const queue = QueueManager.getQueue(req.params.queueId);
    if (!queue) {
        res.status(404).send("Queue not found or expired. Generate a new queue from the UI.");
        return;
    }
    if (!jellyfinReady) {
        res.status(503).send("Jellyfin authentication not ready; retry shortly.");
        return;
    }

    try {
        const built = await queuePlaylistCache.getOrBuild(queue.id);
        if (res.writableEnded || res.destroyed) return;

        const acceptsGzip = /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Vary", "Accept-Encoding");

        if (acceptsGzip) {
            res.setHeader("Content-Encoding", "gzip");
            res.setHeader("Content-Length", String(built.gzipBytes));
            res.status(200).send(built.gzipped);
        } else {
            res.setHeader("Content-Length", String(built.uncompressedBytes));
            res.status(200).send(built.playlist);
        }
    } catch (err: any) {
        if (res.headersSent || res.writableEnded) return;
        if (err?.status === 404) {
            res.status(404).send(err.message || "Queue not found or expired.");
            return;
        }
        console.error("Error in /v/q/:queueId/playlist.m3u8 route:", err);
        res.status(502).send("Failed to build combined queue playlist from Jellyfin.");
    }
});

// Seekable HLS variant playlist (MUST be registered BEFORE /v/:id/:filename.m3u8 so main.m3u8 isn't shadowed)
app.get("/v/:id/main.m3u8", async (req, res) => {
    const proxy = ProxyManager.getProxy(req.params.id);
    if (!proxy) {
        res.status(404).send("Proxy not found or expired. Mint a new URL from the UI.");
        return;
    }
    if (!jellyfinReady) {
        res.status(503).send("Jellyfin authentication not ready; retry shortly.");
        return;
    }

    const abortController = new AbortController();
    const onEarlyClose = () => {
        if (!res.writableEnded) abortController.abort();
    };
    res.on("close", onEarlyClose);

    try {
        const params = sanitizeIncomingHlsQuery(req.query as Record<string, unknown>);
        const response = await client.getHlsVariantPlaylist(
            proxy.itemId,
            params,
            abortController.signal,
        );
        res.off("close", onEarlyClose);

        if (!response.ok) {
            const errorText = await response.text().catch(() => "");
            console.error("Jellyfin HLS main.m3u8 fetch failed:", {
                status: response.status,
                statusText: response.statusText,
                bodySnippet: errorText.slice(0, 200),
            });
            res.status(502).send("Failed to fetch HLS variant playlist from Jellyfin.");
            return;
        }

        const rawPlaylist = await response.text();
        const safePlaylist = rewriteHlsPlaylist(rawPlaylist, proxy.itemId);

        const acceptsGzip = /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Vary", "Accept-Encoding");
        if (acceptsGzip && safePlaylist.length > 1024) {
            const gz = zlib.gzipSync(Buffer.from(safePlaylist, "utf8"), { level: 6 });
            res.setHeader("Content-Encoding", "gzip");
            res.setHeader("Content-Length", String(gz.length));
            res.status(200).send(gz);
        } else {
            res.status(200).send(safePlaylist);
        }
    } catch (err) {
        res.off("close", onEarlyClose);
        if (abortController.signal.aborted || isAbortOrDisconnectError(err)) return;
        console.error("Error in /v/:id/main.m3u8 route:", err);
        if (!res.headersSent) {
            res.status(500).send("Internal server error while proxying HLS variant playlist.");
        }
    }
});

// Seekable HLS master playlist for VRChat AVPro (supports legacy master.m3u8 and title-based <Title>.m3u8)
app.get("/v/:id/:filename.m3u8", async (req, res) => {
    if (!isValidStreamFilenameStem(req.params.filename)) {
        res.status(400).send("Invalid HLS playlist filename.");
        return;
    }
    const proxy = ProxyManager.getProxy(req.params.id);
    if (!proxy) {
        res.status(404).send("Proxy not found or expired. Mint a new URL from the UI.");
        return;
    }
    if (!jellyfinReady) {
        res.status(503).send("Jellyfin authentication not ready; retry shortly.");
        return;
    }

    const abortController = new AbortController();
    const onEarlyClose = () => {
        if (!res.writableEnded) abortController.abort();
    };
    res.on("close", onEarlyClose);

    try {
        const response = await client.getHlsMasterPlaylist(
            proxy.itemId,
            proxy.id,
            proxy.options,
            abortController.signal,
        );
        res.off("close", onEarlyClose);

        if (!response.ok) {
            const errorText = await response.text().catch(() => "");
            console.error("Jellyfin HLS master.m3u8 fetch failed:", {
                status: response.status,
                statusText: response.statusText,
                bodySnippet: errorText.slice(0, 200),
            });
            res.status(502).send("Failed to fetch HLS master playlist from Jellyfin.");
            return;
        }

        const rawPlaylist = await response.text();
        const safePlaylist = rewriteHlsPlaylist(rawPlaylist, proxy.itemId);

        const acceptsGzip = /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Vary", "Accept-Encoding");
        if (acceptsGzip && safePlaylist.length > 1024) {
            const gz = zlib.gzipSync(Buffer.from(safePlaylist, "utf8"), { level: 6 });
            res.setHeader("Content-Encoding", "gzip");
            res.setHeader("Content-Length", String(gz.length));
            res.status(200).send(gz);
        } else {
            res.status(200).send(safePlaylist);
        }
    } catch (err) {
        res.off("close", onEarlyClose);
        if (abortController.signal.aborted || isAbortOrDisconnectError(err)) return;
        console.error("Error in /v/:id/master.m3u8 route:", err);
        if (!res.headersSent) {
            res.status(500).send("Internal server error while proxying HLS master playlist.");
        }
    }
});

// Seekable HLS media segment proxy (e.g. /v/:id/hls1/main/0.ts)
app.get("/v/:id/hls1/:playlistId/:segment", async (req, res) => {
    const proxy = ProxyManager.getProxy(req.params.id);
    if (!proxy) {
        res.status(404).send("Proxy not found or expired. Mint a new URL from the UI.");
        return;
    }
    if (!jellyfinReady) {
        res.status(503).send("Jellyfin authentication not ready; retry shortly.");
        return;
    }

    const { playlistId, segment } = req.params;
    if (!isValidHlsPlaylistId(playlistId) || !isValidHlsSegmentName(segment)) {
        res.status(400).send("Invalid HLS segment path.");
        return;
    }

    const abortController = new AbortController();
    const onEarlyClose = () => {
        if (!res.writableEnded) abortController.abort();
    };
    res.on("close", onEarlyClose);

    try {
        const incomingParams = sanitizeIncomingHlsQuery(req.query as Record<string, unknown>);
        const params = mergeHlsSegmentParams(proxy.options?.hlsBaseParams, incomingParams);
        const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;

        // Trigger lookahead pre-warm for Episode N+1 near end of Episode N,
        // and clean up Episode N-1's finished Jellyfin encoding once Episode N starts playing.
        queuePlaylistCache.notifySegmentRequested(proxy.id, segment);

        // Serve startup segments (-1.* / 0.*) from the pre-warmed / single-flight coalesced buffer
        // so episode transitions and simultaneous multi-user video switches never stall Jellyfin.
        if (!rangeHeader && isStartupSegmentName(segment)) {
            const warm = await queuePlaylistCache.getOrFetchStartupSegment(
                proxy.id,
                proxy.itemId,
                playlistId,
                segment,
                params,
            );
            res.off("close", onEarlyClose);
            if (warm) {
                if (res.writableEnded || res.destroyed) return;
                res.status(warm.status);
                res.setHeader("Content-Type", warm.contentType);
                res.setHeader("Content-Length", String(warm.body.length));
                res.setHeader("Access-Control-Allow-Origin", "*");
                res.send(warm.body);
                return;
            }
            // Fall through to direct streaming if segment exceeded cache cap or failed
            res.on("close", onEarlyClose);
        }

        const response = await client.getHlsSegment(
            proxy.itemId,
            playlistId,
            segment,
            params,
            abortController.signal,
            rangeHeader,
        );
        res.off("close", onEarlyClose);

        if (!response.ok || !response.body) {
            const errorText = await response.text().catch(() => "");
            console.error(`Jellyfin HLS segment fetch failed (${segment}):`, {
                status: response.status,
                statusText: response.statusText,
                bodySnippet: errorText.slice(0, 200),
            });
            if (!res.headersSent) {
                res.status(response.status === 404 ? 404 : 502).send("Failed to fetch HLS segment from Jellyfin.");
            }
            return;
        }

        res.status(response.status);
        for (const [key, value] of response.headers.entries()) {
            if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
            res.setHeader(key, value);
        }
        res.setHeader("Access-Control-Allow-Origin", "*");

        await pipeUpstreamResponse(req, res, response.body, abortController, `/v/${proxy.id}/hls1/${playlistId}/${segment}`);
    } catch (err) {
        res.off("close", onEarlyClose);
        if (abortController.signal.aborted || isAbortOrDisconnectError(err)) return;
        console.error(`Error in HLS segment route (${segment}):`, err);
        if (!res.headersSent) {
            res.status(500).send("Internal server error while proxying HLS segment.");
        } else if (!res.writableEnded) {
            res.destroy();
        }
    }
});

async function proxyVideoEndpoint(
    req: express.Request,
    res: express.Response,
    forceDirectPlay: boolean,
) {
    const proxy = ProxyManager.getProxy(req.params.id);

    if (!proxy) {
        res.status(404).send("Proxy not found or expired. Mint a new URL from the UI.");
        return;
    }

    if (!jellyfinReady) {
        res.status(503).send("Jellyfin authentication not ready; retry shortly.");
        return;
    }

    const itemId = proxy.itemId;
    const options: ProxyOptions = {
        ...(proxy.options || {}),
        ...(forceDirectPlay ? { directPlay: true } : {}),
    };
    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;
    const abortController = new AbortController();
    const onEarlyClose = () => {
        if (!res.writableEnded) {
            abortController.abort();
        }
    };
    res.on("close", onEarlyClose);

    try {
        const response = await client.getVideoStream(itemId!, options, abortController.signal, rangeHeader, proxy.id);
        res.off("close", onEarlyClose);

        if (!response.ok || !response.body) {
            const errorText = await response.text().catch(() => "");
            console.error(`Jellyfin stream fetch failed:`, {
                status: response.status,
                statusText: response.statusText,
                headers: Object.fromEntries(response.headers.entries()),
                bodySnippet: errorText.slice(0, 200),
            });
            if (!res.headersSent) {
                res.status(502).send("Failed to fetch video stream from Jellyfin.");
            }
            return;
        }

        // Preserve 206 Partial Content for HTTP Range seeking
        res.status(response.status);
        for (const [key, value] of response.headers.entries()) {
            if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
            res.setHeader(key, value);
        }
        res.setHeader("Access-Control-Allow-Origin", "*");

        console.log(`Piping stream for proxy ${proxy.id} (status ${response.status}) with options:`, options);
        await pipeUpstreamResponse(req, res, response.body, abortController, `/v/${proxy.id}`);
    } catch (err) {
        res.off("close", onEarlyClose);
        if (abortController.signal.aborted || isAbortOrDisconnectError(err)) {
            console.log(`/v/${proxy.id}: request aborted by client`);
            return;
        }
        console.error("Error in /v/:id route:", err);
        if (!res.headersSent) {
            res.status(500).send("Internal server error while proxying video stream.");
        } else if (!res.writableEnded) {
            res.destroy();
        }
    }
}

// Direct Play static MP4 proxy with full HTTP Range (206 Partial Content) seeking
app.get("/v/:id/direct.mp4", async (req, res) => {
    await proxyVideoEndpoint(req, res, true);
});

// Title-based MP4 stream URL (honors proxy.options.directPlay for Direct Play vs transcoded MP4)
app.get("/v/:id/:filename.mp4", async (req, res) => {
    if (!isValidStreamFilenameStem(req.params.filename)) {
        res.status(400).send("Invalid stream filename.");
        return;
    }
    await proxyVideoEndpoint(req, res, false);
});

// Bare GET for VRChat (no cookies). Capability id in the path is the secret.
// Do not gate on jellyfinReady here: a valid persisted capability must not become
// 503 during auth retry after restart (VRChat needs a stream, not JSON).
app.get("/v/:id", async (req, res) => {
    await proxyVideoEndpoint(req, res, false);
});

// SPA fallback: the client router owns deep links such as /library/:libraryId,
// so a refresh on one of those pages must serve the app shell, not a 404.
// API and capability paths are excluded so they keep returning their own responses.
const NON_SPA_PREFIXES = ["/api", "/assets", "/auth", "/login", "/healthz", "/libraries", "/tvshows", "/seasons", "/items", "/subtitles", "/img", "/v", "/queues", "/i"];
app.get("*", (req, res) => {
    const isNonSpa = NON_SPA_PREFIXES.some(
        (prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`),
    );
    if (isNonSpa) {
        res.status(404).send("Not found");
        return;
    }
    res.sendFile("index.html", { root: "dist/client", cacheControl: false });
});

// Handle malformed JSON bodies and unexpected Express errors cleanly
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err?.type === "entity.parse.failed") {
        res.status(400).json({ error: "Invalid JSON request body" });
        return;
    }
    console.error("Unhandled Express error:", err);
    if (!res.headersSent) {
        res.status(500).json({ error: "Internal server error" });
    }
});

async function authenticateWithRetry() {
    const maxAttempts = parseBoundedInt(process.env.JELLYFIN_AUTH_RETRIES, 30, 1, 1000);
    const delayMs = parseBoundedInt(process.env.JELLYFIN_AUTH_RETRY_MS, 5000, 500, 300_000);
    // After the fast attempts run out, keep polling slowly instead of giving up,
    // so a long jellyfin outage self-heals without needing a manual restart.
    const slowDelayMs = Math.max(delayMs, 60_000);

    let attempt = 0;
    for (;;) {
        attempt++;
        const success = await client.authenticate();
        if (success) {
            jellyfinReady = true;
            console.log("Jellyfin authentication ready");
            return;
        }
        const waitMs = attempt < maxAttempts ? delayMs : slowDelayMs;
        console.error(`Jellyfin auth failed (attempt ${attempt}/${maxAttempts}); retrying in ${waitMs}ms`);
        await new Promise((r) => setTimeout(r, waitMs));
    }
}

process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection (process kept alive):", reason);
});

ProxyManager.init();
QueueManager.init();

console.log("Starting VRChat Jellyfin server...");

const server = http.createServer(app);
const port = parseBoundedInt(process.env.WEBSERVER_PORT, 4000, 1, 65535);

server.listen(port, () => {
    console.log(`Webserver listening on port ${port}`);
    void authenticateWithRetry();
});

server.on("error", (error) => {
    console.error("Server error:", error);
    process.exit(1);
});

function shutdown(signal: string) {
    console.log(`Received ${signal}; shutting down webserver...`);
    server.close(() => {
        process.exit(0);
    });
    // Force exit if active streaming connections don't drain within 5s
    setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

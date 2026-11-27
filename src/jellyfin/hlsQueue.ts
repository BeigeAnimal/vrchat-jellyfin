// src/jellyfin/hlsQueue.ts

import { sanitizeHlsUri } from "./hlsRewrite";

export interface QueueEpisodePlaylist {
    proxyId: string;
    itemId: string;
    mediaPlaylist: string;
    /**
     * Optional episode-constant query params already persisted on the proxy server-side.
     * Any matching key=value pair is stripped from segment URIs to shrink massive playlists by ~5-6x.
     */
    stripParams?: Record<string, string>;
}

/** Per-segment timing keys that vary across segments and should always stay in the segment URI. */
const PER_SEGMENT_KEYS = new Set([
    "runtimeticks",
    "actualsegmentlengthticks",
    "starttimeticks",
]);

/**
 * Extracts the first variant `.m3u8` URI from a Jellyfin `master.m3u8` response.
 */
export function extractFirstVariantUri(masterPlaylist: string): string | null {
    const lines = masterPlaylist.split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        return line;
    }
    return null;
}

/**
 * Scans a media playlist and extracts query parameters whose values are identical across every
 * segment URI (excluding per-segment timing keys like runtimeTicks / actualSegmentLengthTicks).
 * Storing these once per proxy on the server allows stripping ~500 bytes from every segment line.
 */
export function extractCommonSegmentParams(
    mediaPlaylist: string,
    itemId: string,
): Record<string, string> {
    const lines = mediaPlaylist.split(/\r?\n/);
    const uris: string[] = [];

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith("#")) {
            if (line.includes('URI="')) {
                const match = /URI="([^"]+)"/.exec(line);
                if (match?.[1]) {
                    uris.push(sanitizeHlsUri(match[1], itemId));
                }
            }
            continue;
        }
        uris.push(sanitizeHlsUri(line, itemId));
    }

    if (uris.length === 0) return {};

    let common: Map<string, string> | null = null;
    for (const uri of uris) {
        const qIdx = uri.indexOf("?");
        if (qIdx === -1) return {};
        const params = new URLSearchParams(uri.slice(qIdx + 1));

        if (common === null) {
            common = new Map();
            for (const [k, v] of params.entries()) {
                if (PER_SEGMENT_KEYS.has(k.toLowerCase())) continue;
                // Only factor single-valued params cleanly
                if (params.getAll(k).length === 1) {
                    common.set(k, v);
                }
            }
        } else {
            for (const [k, v] of Array.from(common.entries())) {
                const vals = params.getAll(k);
                if (vals.length !== 1 || vals[0] !== v) {
                    common.delete(k);
                }
            }
        }

        if (common.size === 0) return {};
    }

    return common ? Object.fromEntries(common.entries()) : {};
}

/**
 * Strips any query parameters whose exact key and value match `stripParams`, preserving
 * every unique/per-segment parameter losslessly.
 */
export function compactSegmentUri(
    cleanUri: string,
    stripParams?: Record<string, string>,
): string {
    if (!stripParams || Object.keys(stripParams).length === 0) {
        return cleanUri;
    }
    const qIdx = cleanUri.indexOf("?");
    if (qIdx === -1) return cleanUri;

    const pathPart = cleanUri.slice(0, qIdx);
    const params = new URLSearchParams(cleanUri.slice(qIdx + 1));
    const kept = new URLSearchParams();

    for (const [k, v] of params.entries()) {
        if (Object.prototype.hasOwnProperty.call(stripParams, k) && stripParams[k] === v) {
            continue;
        }
        kept.append(k, v);
    }

    const qs = kept.toString();
    return qs ? `${pathPart}?${qs}` : pathPart;
}

/**
 * Merges server-stored episode `hlsBaseParams` with per-segment incoming query params
 * (incoming params take precedence, deduplicating case-insensitively).
 */
export function mergeHlsSegmentParams(
    baseParams: Record<string, string> | undefined,
    incomingParams: URLSearchParams,
): URLSearchParams {
    if (!baseParams || Object.keys(baseParams).length === 0) {
        return incomingParams;
    }

    const incomingKeysLower = new Set<string>();
    for (const k of incomingParams.keys()) {
        incomingKeysLower.add(k.toLowerCase());
    }

    const merged = new URLSearchParams();
    for (const [k, v] of Object.entries(baseParams)) {
        if (!incomingKeysLower.has(k.toLowerCase())) {
            merged.append(k, v);
        }
    }
    for (const [k, v] of incomingParams.entries()) {
        merged.append(k, v);
    }
    return merged;
}

/**
 * Stitches multiple Jellyfin HLS VOD `main.m3u8` playlists into a single continuous
 * VOD playlist under `/v/q/:queueId/playlist.m3u8`, separated by `#EXT-X-DISCONTINUITY`.
 *
 * Every segment URI is rewritten to a relative path `../../<proxyId>/<segmentPath>`
 * (which resolves cleanly to `/v/<proxyId>/hls1/main/...` with zero `api_key` or
 * Jellyfin hostname exposed).
 */
export function stitchHlsPlaylists(episodes: QueueEpisodePlaylist[]): string {
    let maxTargetDuration = 6;
    let hlsVersion = 3;
    const episodeBlocks: string[][] = [];

    for (const ep of episodes) {
        const block: string[] = [];
        const lines = ep.mediaPlaylist.split(/\r?\n/);
        const prefix = `../../${encodeURIComponent(ep.proxyId)}/`;

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;

            if (line.startsWith("#EXT-X-VERSION:")) {
                const parsed = parseInt(line.slice("#EXT-X-VERSION:".length), 10);
                if (Number.isFinite(parsed) && parsed > hlsVersion) {
                    hlsVersion = parsed;
                }
                continue;
            }
            if (line.startsWith("#EXT-X-TARGETDURATION:")) {
                const parsed = parseInt(line.slice("#EXT-X-TARGETDURATION:".length), 10);
                if (Number.isFinite(parsed) && parsed > maxTargetDuration) {
                    maxTargetDuration = parsed;
                }
                continue;
            }
            if (
                line === "#EXTM3U" ||
                line.startsWith("#EXT-X-PLAYLIST-TYPE:") ||
                line.startsWith("#EXT-X-MEDIA-SEQUENCE:") ||
                line === "#EXT-X-ENDLIST"
            ) {
                continue;
            }

            if (line.startsWith("#")) {
                if (line.includes('URI="')) {
                    const rewrittenTag = line.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
                        const clean = compactSegmentUri(sanitizeHlsUri(uri, ep.itemId), ep.stripParams);
                        return `URI="${prefix}${clean}"`;
                    });
                    block.push(rewrittenTag);
                } else {
                    block.push(line);
                }
                continue;
            }

            const cleanUri = compactSegmentUri(sanitizeHlsUri(line, ep.itemId), ep.stripParams);
            block.push(`${prefix}${cleanUri}`);
        }

        if (block.length > 0) {
            episodeBlocks.push(block);
        }
    }

    const out: string[] = [
        "#EXTM3U",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        `#EXT-X-VERSION:${hlsVersion}`,
        `#EXT-X-TARGETDURATION:${maxTargetDuration}`,
        "#EXT-X-MEDIA-SEQUENCE:0",
    ];

    episodeBlocks.forEach((block, index) => {
        if (index > 0) {
            out.push("#EXT-X-DISCONTINUITY");
        }
        out.push(...block);
    });

    out.push("#EXT-X-ENDLIST");
    return out.join("\n") + "\n";
}

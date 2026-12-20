// src/jellyfin/hlsRewrite.ts

const SECRET_QUERY_KEYS = new Set(["api_key", "apikey", "token", "x-emby-token"]);
const SAFE_PLAYLIST_ID = /^[A-Za-z0-9_-]+$/;
const SAFE_SEGMENT_NAME = /^-?\d+\.(ts|mp4|m4s|aac|vtt|webvtt)$/i;
const SAFE_STREAM_FILENAME_STEM = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

/**
 * Strips authentication query parameters (e.g. api_key) and converts any absolute
 * Jellyfin URL into a relative path under `/Videos/<itemId>/` so playlists returned
 * to VRChat never expose Jellyfin hostnames or API keys.
 */
export function sanitizeHlsUri(rawUri: string, itemId: string): string {
    const trimmed = rawUri.trim();
    if (!trimmed) return trimmed;

    let parsed: URL;
    try {
        parsed = new URL(trimmed, "http://hls.local/");
    } catch {
        return trimmed;
    }

    // Remove any secret/auth params (case-insensitive)
    for (const key of Array.from(parsed.searchParams.keys())) {
        if (SECRET_QUERY_KEYS.has(key.toLowerCase())) {
            parsed.searchParams.delete(key);
        }
    }

    const escapedId = itemId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prefixRegex = new RegExp(`^(?:.*/)?videos/${escapedId}/`, "i");
    const pathPart = parsed.pathname.replace(/^\/+/, "").replace(prefixRegex, "");

    const query = parsed.searchParams.toString();
    return query ? `${pathPart}?${query}` : pathPart;
}

/**
 * Rewrites an HLS `.m3u8` playlist (master or media) so every URI line and every
 * `URI="..."` attribute (e.g. `#EXT-X-MAP`) is sanitized and free of secrets.
 */
export function rewriteHlsPlaylist(playlistText: string, itemId: string): string {
    const lines = playlistText.split(/\r?\n/);
    const rewritten = lines.map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;

        if (trimmed.startsWith("#")) {
            // Rewrite URI="..." attributes inside tags like #EXT-X-MAP or #EXT-X-MEDIA
            if (line.includes('URI="')) {
                return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
                    return `URI="${sanitizeHlsUri(uri, itemId)}"`;
                });
            }
            return line;
        }

        return sanitizeHlsUri(trimmed, itemId);
    });

    return rewritten.join("\n");
}

export function isValidHlsPlaylistId(playlistId: string): boolean {
    return SAFE_PLAYLIST_ID.test(playlistId);
}

export function isValidHlsSegmentName(segment: string): boolean {
    return SAFE_SEGMENT_NAME.test(segment);
}

export function isValidStreamFilenameStem(stem: string): boolean {
    return SAFE_STREAM_FILENAME_STEM.test(stem);
}

/**
 * Converts a media title into a URL-safe filename stem for minted `/v/...` links
 * so VRChat video players that parse the URL filename display the media title
 * instead of `master`, `direct`, or `playlist`.
 */
export function sanitizeStreamTitleSlug(
    rawTitle: unknown,
    fallback: string,
    reserveMain = false,
): string {
    if (typeof rawTitle !== "string") return fallback;

    let slug = rawTitle
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/&/g, " and ")
        .replace(/['’]/g, "")
        .replace(/[^A-Za-z0-9_-]+/g, "_")
        .replace(/_+/g, "_")
        .replace(/[_-]*-[_-]*/g, "-")
        .replace(/^[_-]+|[_-]+$/g, "");

    if (slug.length > 80) {
        slug = slug.slice(0, 80).replace(/[_-]+$/g, "");
    }

    if (!slug || !SAFE_STREAM_FILENAME_STEM.test(slug)) {
        return fallback;
    }

    if (reserveMain && slug.toLowerCase() === "main") {
        return "main_video";
    }

    return slug;
}

/**
 * Copies non-secret query parameters from an incoming Express request into a URLSearchParams
 * object so server-side code can cleanly inject `api_key` afterward.
 */
export function sanitizeIncomingHlsQuery(query: Record<string, unknown>): URLSearchParams {
    const params = new URLSearchParams();
    for (const [key, raw] of Object.entries(query)) {
        if (SECRET_QUERY_KEYS.has(key.toLowerCase())) continue;
        if (Array.isArray(raw)) {
            for (const entry of raw) {
                if (typeof entry === "string") params.append(key, entry);
            }
        } else if (typeof raw === "string") {
            params.set(key, raw);
        }
    }
    return params;
}

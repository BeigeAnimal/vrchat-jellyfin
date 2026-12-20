// src/jellyfin/client.ts

import { Api, Jellyfin } from "@jellyfin/sdk";
import { getUserViewsApi } from "@jellyfin/sdk/lib/utils/api/user-views-api";
import { getItemsApi } from "@jellyfin/sdk/lib/utils/api/items-api";
import { getGenresApi } from "@jellyfin/sdk/lib/utils/api/genres-api";
import { getTvShowsApi } from "@jellyfin/sdk/lib/utils/api/tv-shows-api";
import { BaseItemKind } from "@jellyfin/sdk/lib/generated-client/models/base-item-kind";
import { ItemFields } from "@jellyfin/sdk/lib/generated-client/models/item-fields";
import { SortOrder } from "@jellyfin/sdk/lib/generated-client/models/sort-order";
import { httpFetch } from "./httpFetch";
import http from "http";
import https from "https";
import { resolve } from "path";
import { ProxyOptions, SubtitleMethod } from "./proxy/proxy";
import {
    buildPublicImageUrl,
    buildUpstreamImageUrl,
    ImageUrlOptions,
} from "./imageUrl";

const httpKeepAliveAgent = new http.Agent({
    keepAlive: true,
    maxSockets: 24,
    maxFreeSockets: 12,
    keepAliveMsecs: 15_000,
    timeout: 25_000,
});
const httpsKeepAliveAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 24,
    maxFreeSockets: 12,
    keepAliveMsecs: 15_000,
    timeout: 25_000,
});
const selectFetchAgent = (parsedUrl: URL) =>
    parsedUrl.protocol === "https:" ? httpsKeepAliveAgent : httpKeepAliveAgent;

const TRANSIENT_FETCH_CODES = new Set([
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "ECONNABORTED",
    "ERR_SOCKET_CLOSED",
]);

function isTransientNetworkError(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const e = err as { code?: string; errno?: string; message?: string; name?: string };
    if (e.name === "AbortError") return false;
    if (e.code && TRANSIENT_FETCH_CODES.has(e.code)) return true;
    if (e.errno && TRANSIENT_FETCH_CODES.has(e.errno)) return true;
    if (typeof e.message === "string" && /socket hang up|econnreset|network timeout/i.test(e.message)) {
        return true;
    }
    return false;
}

const encodingSettings: Record<string, string> = require(resolve("./encodingSettings.js")).encodingSettings;

const TRACK_SETTING_KEYS = new Set([
    "subtitlemethod",
    "subtitlecodec",
    "subtitlestreamindex",
    "audiostreamindex",
    "videobitrate",
]);

function isUnauthorizedError(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const maybeAxios = err as { response?: { status?: number }; status?: number };
    return maybeAxios.response?.status === 401 || maybeAxios.status === 401;
}

const SECRET_LOG_PARAMS = new Set(["api_key", "apikey", "token"]);

export function redactUrlSecrets(url: URL): string {
    const copy = new URL(url.toString());
    for (const key of Array.from(copy.searchParams.keys())) {
        if (SECRET_LOG_PARAMS.has(key.toLowerCase())) {
            copy.searchParams.set(key, "REDACTED");
        }
    }
    return copy.toString();
}

/**
 * Maps a Jellyfin BoxSet (Collection) metadata `DisplayOrder` value to the matching
 * Jellyfin `SortBy` / `SortOrder` parameters. When unset or "Default", Jellyfin sorts
 * collections chronologically by release date (`PremiereDate`, `ProductionYear`, `SortName`).
 */
export function resolveCollectionSort(displayOrder?: string | null): {
    sortBy: string[];
    sortOrder: SortOrder[];
} {
    switch ((displayOrder || "").trim().toLowerCase()) {
        case "sortname":
            return { sortBy: ["SortName", "ProductionYear"], sortOrder: [SortOrder.Ascending] };
        case "datecreated":
            return { sortBy: ["DateCreated", "SortName"], sortOrder: [SortOrder.Ascending] };
        case "datelastcontentadded":
            return { sortBy: ["DateLastContentAdded", "SortName"], sortOrder: [SortOrder.Descending] };
        case "communityrating":
            return { sortBy: ["CommunityRating", "SortName"], sortOrder: [SortOrder.Descending] };
        case "criticrating":
            return { sortBy: ["CriticRating", "SortName"], sortOrder: [SortOrder.Descending] };
        case "officialrating":
            return { sortBy: ["OfficialRating", "SortName"], sortOrder: [SortOrder.Ascending] };
        case "runtime":
            return { sortBy: ["Runtime", "SortName"], sortOrder: [SortOrder.Ascending] };
        case "premieredate":
        case "default":
        case "":
        default:
            return {
                sortBy: ["PremiereDate", "ProductionYear", "SortName"],
                sortOrder: [SortOrder.Ascending],
            };
    }
}

export default class JellyfinClient {
    public static readonly APP_NAME = "Jellyfin VRChat Proxy (jellyfin-vrchat)";

    private _sdk: Jellyfin;
    private _api: Api;
    private _authPromise: Promise<boolean> | null = null;
    private _seriesEnglishAudioCache = new Map<
        string,
        { hasEnglish: boolean; hasEpisodes: boolean; expiresAt: number }
    >();

    public userId?: string;

    constructor(public serverUrl: string, private username: string, private password: string) {
        // Ensure the serverUrl does not end with a slash
        this.serverUrl = (serverUrl || "").trim().replace(/\/+$/, "");

        this._sdk = new Jellyfin({
            clientInfo: {
                name: JellyfinClient.APP_NAME,
                version: process.env.npm_package_version || "0.0.0",
            },
            deviceInfo: {
                name: `${JellyfinClient.APP_NAME} ${process.env.npm_package_version || "0.0.0"} | ${process.platform} | ${process.arch}`,
                id: "jellyfin-vrchat",
            },
        });

        this._api = this._sdk.createApi(this.serverUrl);
    }

    public get apiKey() {
        return this._api.accessToken;
    }

    private getAuthHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
        return {
            "User-Agent": JellyfinClient.APP_NAME,
            Authorization: this._api.authorizationHeader,
            ...(extraHeaders || {}),
        };
    }

    public async authenticate(): Promise<boolean> {
        // Deduplicate concurrent auth attempts (e.g. multiple 401 retries at once)
        if (this._authPromise) {
            return this._authPromise;
        }

        this._authPromise = (async () => {
            try {
                const auth = await this._api.authenticateUserByName(this.username, this.password);
                this.userId = auth.data.User?.Id;
                return auth.status == 200 && Boolean(this._api.accessToken);
            } catch (e) {
                console.error("Failed to authenticate with Jellyfin, check your host, username, and password:", e);
                return false;
            } finally {
                this._authPromise = null;
            }
        })();

        return this._authPromise;
    }

    private async withAuthRetry<T>(operation: () => Promise<T>): Promise<T> {
        try {
            return await operation();
        } catch (err) {
            if (isUnauthorizedError(err)) {
                console.warn("Jellyfin returned 401; re-authenticating and retrying request...");
                const ok = await this.authenticate();
                if (ok) {
                    return await operation();
                }
            }
            throw err;
        }
    }

    public buildVideoStreamUrl(itemId: string, options?: ProxyOptions, proxyId?: string): URL {
        const url = new URL(`${this.serverUrl}/Videos/${encodeURIComponent(itemId)}/stream`);
        url.searchParams.set("api_key", this.apiKey);

        // Direct Play mode: serve the original file statically with full HTTP Range seeking
        if (options?.directPlay) {
            url.searchParams.set("static", "true");
            if (options.mediaSourceId) {
                url.searchParams.set("mediaSourceId", options.mediaSourceId);
            }
            return url;
        }

        // Session & source identifiers required by Jellyfin 10.10/10.11 progressive transcoding
        url.searchParams.set("static", "false");
        url.searchParams.set("mediaSourceId", options?.mediaSourceId || itemId);
        if (options?.playSessionId) {
            url.searchParams.set("playSessionId", options.playSessionId);
        }
        url.searchParams.set("deviceId", JellyfinClient.getHlsDeviceId(proxyId || options?.playSessionId || itemId));

        // Default encoding settings
        url.searchParams.set("container", "mp4");
        url.searchParams.set("audioCodec", "aac");
        url.searchParams.set("videoCodec", "h264");

        // Apply non-track encoding settings from encodingSettings.js
        for (const [k, v] of Object.entries(encodingSettings)) {
            if (TRACK_SETTING_KEYS.has(k.toLowerCase())) {
                continue;
            }
            url.searchParams.set(k, v);
        }
        if (encodingSettings.maxAudioChannels) {
            url.searchParams.set("transcodingMaxAudioChannels", encodingSettings.maxAudioChannels);
        }
        if (typeof options?.videoBitrate === "number" && Number.isFinite(options.videoBitrate) && options.videoBitrate > 0) {
            url.searchParams.set("videoBitrate", Math.round(options.videoBitrate).toString());
        }
        if (typeof options?.maxWidth === "number" && Number.isInteger(options.maxWidth) && options.maxWidth > 0) {
            url.searchParams.set("maxWidth", options.maxWidth.toString());
        }
        if (typeof options?.maxHeight === "number" && Number.isInteger(options.maxHeight) && options.maxHeight > 0) {
            url.searchParams.set("maxHeight", options.maxHeight.toString());
        }

        // Only attach audio stream index when explicitly selected
        if (options?.audioStreamIndex !== undefined) {
            url.searchParams.set("audioStreamIndex", options.audioStreamIndex.toString());
        }

        // Subtitle handling (Encode = bake/burn directly into video frames for VRChat)
        if (options?.subtitleStreamIndex !== undefined) {
            const subMethod = options.subtitleMethod || encodingSettings.SubtitleMethod || SubtitleMethod.Encode;
            if (subMethod === SubtitleMethod.Drop) {
                url.searchParams.set("SubtitleMethod", SubtitleMethod.Drop);
            } else {
                url.searchParams.set("SubtitleMethod", subMethod);
                url.searchParams.set("SubtitleStreamIndex", options.subtitleStreamIndex.toString());
                if (subMethod === SubtitleMethod.Encode) {
                    url.searchParams.set("alwaysBurnInSubtitleWhenTranscoding", "true");
                    url.searchParams.set("allowVideoStreamCopy", "false");
                    url.searchParams.set("enableAutoStreamCopy", "false");
                } else {
                    url.searchParams.set("SubtitleCodec", encodingSettings.SubtitleCodec || "srt");
                }
            }
        }

        return url;
    }

    public static getHlsDeviceId(proxyId: string): string {
        return `vrchat-jellyfin-${proxyId.slice(0, 12)}`;
    }

    public buildHlsMasterUrl(
        itemId: string,
        proxyId: string,
        options?: ProxyOptions,
    ): URL {
        const url = new URL(`${this.serverUrl}/Videos/${encodeURIComponent(itemId)}/master.m3u8`);
        url.searchParams.set("ApiKey", this.apiKey);

        const mediaSourceId = options?.mediaSourceId || itemId;
        const playSessionId = options?.playSessionId || proxyId;
        const deviceId = JellyfinClient.getHlsDeviceId(proxyId);
        const rawContainer = options?.segmentContainer || process.env.HLS_SEGMENT_CONTAINER || "mp4";
        const segmentContainer = rawContainer.trim().toLowerCase() === "ts" ? "ts" : "mp4";

        const requestedSubMethod =
            options?.subtitleStreamIndex !== undefined
                ? options.subtitleMethod || encodingSettings.SubtitleMethod || SubtitleMethod.Encode
                : SubtitleMethod.Drop;
        // Jellyfin HLS (fMP4 / MPEG-TS) cannot mux raw MKV subtitle tracks via SubtitleMethod=Embed —
        // doing so emits bare `-map 0:<subIdx>` with no `-codec:s`, crashing FFmpeg with exit code 234.
        // VRChat AVPro also cannot render embedded HLS subtitle tracks, so HLS only supports
        // burning subtitles in (Encode) or explicitly dropping them (Drop).
        const subMethod =
            options?.subtitleStreamIndex !== undefined && requestedSubMethod === SubtitleMethod.Encode
                ? SubtitleMethod.Encode
                : SubtitleMethod.Drop;
        const isBakingSubtitles = subMethod === SubtitleMethod.Encode;
        const forceUniformTranscode = Boolean(options?.uniformTranscode);
        const allowVideoCopy = !isBakingSubtitles && !forceUniformTranscode;
        const allowAudioCopy = !forceUniformTranscode;

        url.searchParams.set("mediaSourceId", mediaSourceId);
        url.searchParams.set("playSessionId", playSessionId);
        url.searchParams.set("deviceId", deviceId);
        url.searchParams.set("static", "false");
        url.searchParams.set("enableAdaptiveBitrateStreaming", "false");
        // Baking subtitles or stitching multi-episode queues requires uniform transcoding
        // so AVPro never hits codec/channel/profile mismatches across episode transitions.
        url.searchParams.set("enableAutoStreamCopy", allowVideoCopy && allowAudioCopy ? "true" : "false");
        url.searchParams.set("allowVideoStreamCopy", allowVideoCopy ? "true" : "false");
        url.searchParams.set("allowAudioStreamCopy", allowAudioCopy ? "true" : "false");
        url.searchParams.set("copyTimestamps", "true");
        url.searchParams.set("segmentContainer", segmentContainer);
        if (forceUniformTranscode) {
            url.searchParams.set("requireAvc", "true");
            url.searchParams.set("audioSampleRate", "48000");
        }
        if (
            typeof options?.segmentLength === "number" &&
            Number.isInteger(options.segmentLength) &&
            options.segmentLength >= 2 &&
            options.segmentLength <= 30
        ) {
            url.searchParams.set("segmentLength", options.segmentLength.toString());
        }
        url.searchParams.set("breakOnNonKeyFrames", "true");
        url.searchParams.set("minSegments", "1");

        // Encoding profile for broad VRChat AVPro (PC & Quest) compatibility
        url.searchParams.set("videoCodec", encodingSettings.videoCodec || "h264");
        url.searchParams.set("audioCodec", encodingSettings.audioCodec || "aac");
        if (typeof options?.videoBitrate === "number" && Number.isFinite(options.videoBitrate) && options.videoBitrate > 0) {
            url.searchParams.set("videoBitrate", Math.round(options.videoBitrate).toString());
        }
        if (encodingSettings.audioBitrate) {
            url.searchParams.set("audioBitrate", encodingSettings.audioBitrate);
        }
        if (typeof options?.maxWidth === "number" && Number.isInteger(options.maxWidth) && options.maxWidth > 0) {
            url.searchParams.set("maxWidth", options.maxWidth.toString());
        }
        if (typeof options?.maxHeight === "number" && Number.isInteger(options.maxHeight) && options.maxHeight > 0) {
            url.searchParams.set("maxHeight", options.maxHeight.toString());
        }
        if (encodingSettings.maxAudioChannels) {
            url.searchParams.set("maxAudioChannels", encodingSettings.maxAudioChannels);
            url.searchParams.set("transcodingMaxAudioChannels", encodingSettings.maxAudioChannels);
        }

        if (options?.audioStreamIndex !== undefined) {
            url.searchParams.set("audioStreamIndex", options.audioStreamIndex.toString());
        }

        if (isBakingSubtitles && options?.subtitleStreamIndex !== undefined) {
            url.searchParams.set("subtitleMethod", SubtitleMethod.Encode);
            url.searchParams.set("subtitleStreamIndex", options.subtitleStreamIndex.toString());
            url.searchParams.set("alwaysBurnInSubtitleWhenTranscoding", "true");
            url.searchParams.set("enableSubtitlesInManifest", "false");
        } else {
            // Explicitly drop subtitles so Jellyfin emits `-map -0:s` instead of raw `-map 0:<subIdx>`
            url.searchParams.set("subtitleMethod", SubtitleMethod.Drop);
            url.searchParams.set("enableSubtitlesInManifest", "false");
        }

        return url;
    }

    public async getMediaSourceId(itemId: string): Promise<string> {
        const map = await this.getMediaSourceIds([itemId]);
        return map.get(itemId) || itemId;
    }

    /**
     * Resolves MediaSourceId for many items in batched Jellyfin /Items?ids=... requests
     * instead of one HTTP round-trip per episode.
     */
    public async getMediaSourceIds(itemIds: string[]): Promise<Map<string, string>> {
        const result = new Map<string, string>();
        const uniqueIds = Array.from(new Set(itemIds.filter(Boolean)));
        if (uniqueIds.length === 0) return result;

        const CHUNK_SIZE = 100;
        for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
            const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
            try {
                const itemResponse = await this.withAuthRetry(() =>
                    getItemsApi(this._api).getItems({
                        userId: this.userId!,
                        ids: chunk,
                        fields: [ItemFields.MediaSources],
                    }),
                );
                for (const item of itemResponse.data.Items || []) {
                    if (item.Id) {
                        const sourceId = item.MediaSources?.[0]?.Id || item.Id;
                        result.set(item.Id, sourceId);
                    }
                }
            } catch (err) {
                console.warn(`Could not resolve batch MediaSourceIds (${chunk.length} items); falling back to itemIds:`, err);
            }
        }

        for (const id of uniqueIds) {
            if (!result.has(id)) {
                result.set(id, id);
            }
        }
        return result;
    }

    private async fetchWithAuthRetry(
        buildUrl: () => URL,
        signal?: AbortSignal,
        logLabel?: string,
        extraHeaders?: Record<string, string>,
        retryOnTransient: boolean = true,
    ) {
        const doFetch = async () => {
            const url = buildUrl();
            if (logLabel) {
                console.log(`${logLabel} ${redactUrlSecrets(url)}`);
            }
            return httpFetch(url, {
                headers: this.getAuthHeaders(extraHeaders),
                signal,
                agent: selectFetchAgent,
            });
        };

        const runAttempt = async () => {
            let response = await doFetch();
            if (response.status === 401 && !signal?.aborted) {
                console.warn("Jellyfin returned 401 on stream fetch; re-authenticating...");
                response.body?.resume();
                if (await this.authenticate()) {
                    response = await doFetch();
                }
            }
            return response;
        };

        const maxAttempts = retryOnTransient ? 2 : 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                const response = await runAttempt();
                if (
                    attempt < maxAttempts &&
                    !signal?.aborted &&
                    (response.status === 502 || response.status === 503)
                ) {
                    console.warn(`Jellyfin returned transient ${response.status}; retrying once...`);
                    response.body?.resume();
                    await new Promise((r) => setTimeout(r, 250));
                    continue;
                }
                return response;
            } catch (err) {
                if (attempt < maxAttempts && !signal?.aborted && isTransientNetworkError(err)) {
                    console.warn("Transient Jellyfin socket error; retrying once:", (err as Error)?.message || err);
                    await new Promise((r) => setTimeout(r, 200));
                    continue;
                }
                throw err;
            }
        }

        return runAttempt();
    }

    /**
     * Best-effort cleanup of a finished episode's Jellyfin FFmpeg transcode job so switching
     * videos/episodes never leaves zombie transcodes fighting over the GPU.
     */
    public async stopActiveEncoding(deviceId: string, playSessionId: string): Promise<void> {
        if (!deviceId || !playSessionId) return;
        try {
            const url = new URL(`${this.serverUrl}/Videos/ActiveEncodings`);
            url.searchParams.set("deviceId", deviceId);
            url.searchParams.set("playSessionId", playSessionId);
            const res = await httpFetch(url, {
                method: "DELETE",
                headers: this.getAuthHeaders(),
                agent: selectFetchAgent,
            });
            res.body?.resume();
        } catch {
            // Best-effort cleanup only; ignore network errors
        }
    }

    public async getHlsMasterPlaylist(
        itemId: string,
        proxyId: string,
        options?: ProxyOptions,
        signal?: AbortSignal,
    ) {
        return this.fetchWithAuthRetry(
            () => this.buildHlsMasterUrl(itemId, proxyId, options),
            signal,
            "Requesting HLS master playlist from",
        );
    }

    public async getHlsVariantPlaylist(
        itemId: string,
        incomingParams: URLSearchParams,
        signal?: AbortSignal,
    ) {
        return this.fetchWithAuthRetry(
            () => {
                const url = new URL(`${this.serverUrl}/Videos/${encodeURIComponent(itemId)}/main.m3u8`);
                for (const [k, v] of incomingParams.entries()) {
                    url.searchParams.append(k, v);
                }
                url.searchParams.set("ApiKey", this.apiKey);
                return url;
            },
            signal,
            "Requesting HLS variant playlist from",
        );
    }

    public async getHlsSegment(
        itemId: string,
        playlistId: string,
        segment: string,
        incomingParams: URLSearchParams,
        signal?: AbortSignal,
        rangeHeader?: string,
    ) {
        return this.fetchWithAuthRetry(
            () => {
                const url = new URL(
                    `${this.serverUrl}/Videos/${encodeURIComponent(itemId)}/hls1/${encodeURIComponent(playlistId)}/${encodeURIComponent(segment)}`,
                );
                for (const [k, v] of incomingParams.entries()) {
                    url.searchParams.append(k, v);
                }
                url.searchParams.set("ApiKey", this.apiKey);
                return url;
            },
            signal,
            undefined,
            rangeHeader ? { Range: rangeHeader } : undefined,
        );
    }

    public async getPlayableMedia() {
        return this.withAuthRetry(async () => {
            const viewsResponse = await getUserViewsApi(this._api).getUserViews({
                userId: this.userId!,
            });

            const views = viewsResponse.data.Items || [];
            const items = await Promise.all(
                views.map(async (view) => {
                    const itemsResponse = await this.getSubItemsRecursive(view.Id!);

                    return {
                        itemId: view.Id,
                        name: view.Name,
                        subItems: itemsResponse,
                    };
                })
            );
            return items;
        });
    }

    public async getSubItems(parent: string) {
        const itemsResponse = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            parentId: parent,
            sortBy: ["SortName", "ProductionYear"],
            sortOrder: [SortOrder.Ascending],
        });

        return itemsResponse.data.Items;
    }

    public async getSubItemsRecursive(parent: string): Promise<NestedItem[]> {
        const items = await this.getSubItems(parent);

        if (!items || items.length == 0) {
            return [];
        }

        const subItems = await Promise.all(
            items.map(async (item) => {
                if (!item.IsFolder) {
                    return {
                        itemId: item.Id!,
                        name: item.Name || undefined,
                        playable: item.MediaType == "Video",
                        episode: item.IndexNumber || undefined,
                    };
                }

                return {
                    itemId: item.Id!,
                    name: item.Name || undefined,
                    subItems: await this.getSubItemsRecursive(item.Id!),
                };
            })
        );

        return subItems;
    }

    public async getVideoStream(
        itemId: string,
        options?: ProxyOptions,
        signal?: AbortSignal,
        rangeHeader?: string,
        proxyId?: string,
    ) {
        return this.fetchWithAuthRetry(
            () => this.buildVideoStreamUrl(itemId, options, proxyId),
            signal,
            "Requesting video stream from",
            rangeHeader ? { Range: rangeHeader } : undefined,
        );
    }

    // Fetch available subtitle streams
    public async getSubtitleStreams(itemId: string) {
        const doFetch = () => {
            const url = `${this.serverUrl}/Items/${encodeURIComponent(itemId)}?Fields=MediaStreams&ApiKey=${encodeURIComponent(this.apiKey)}`;
            return httpFetch(url, {
                headers: this.getAuthHeaders(),
                agent: selectFetchAgent,
            });
        };

        let response = await doFetch();
        if (response.status === 401) {
            console.warn("Jellyfin subtitle fetch returned 401; re-authenticating...");
            if (await this.authenticate()) {
                response = await doFetch();
            }
        }

        if (!response.ok) {
            throw new Error(`Jellyfin subtitle request failed: ${response.status} ${response.statusText}`);
        }

        const data = await response.json();
        const mediaStreams = Array.isArray(data?.MediaStreams) ? data.MediaStreams : [];
        return mediaStreams.filter((stream: any) => stream.Type === "Subtitle");
    }

    public getRandomItem(items: NestedItem[]): NestedItem | undefined {
        if (items.length == 0) {
            return undefined;
        }

        const item = items[Math.floor(Math.random() * items.length)];
        if (item.subItems && item.subItems.length > 0) {
            return this.getRandomItem(item.subItems);
        }

        return item;
    }

    private extractVideoBitrate(mediaStreams?: any[] | null, mediaSources?: any[] | null): number | undefined {
        const videoStream = (mediaStreams || []).find((stream) => stream.Type === "Video");
        if (typeof videoStream?.BitRate === "number" && Number.isFinite(videoStream.BitRate) && videoStream.BitRate > 0) {
            return Math.round(videoStream.BitRate);
        }
        const sourceBitrate = mediaSources?.[0]?.Bitrate;
        if (typeof sourceBitrate === "number" && Number.isFinite(sourceBitrate) && sourceBitrate > 0) {
            return Math.round(sourceBitrate);
        }
        return undefined;
    }

    private extractVideoResolution(
        mediaStreams?: any[] | null,
        mediaSources?: any[] | null,
    ): { videoWidth?: number; videoHeight?: number } {
        const streams =
            Array.isArray(mediaStreams) && mediaStreams.length > 0
                ? mediaStreams
                : Array.isArray(mediaSources?.[0]?.MediaStreams)
                  ? mediaSources[0].MediaStreams
                  : [];
        const videoStream = streams.find((stream: any) => stream.Type === "Video");
        const w = videoStream?.Width;
        const h = videoStream?.Height;
        return {
            videoWidth: typeof w === "number" && Number.isFinite(w) && w > 0 ? Math.round(w) : undefined,
            videoHeight: typeof h === "number" && Number.isFinite(h) && h > 0 ? Math.round(h) : undefined,
        };
    }

    private isAnimeItem(tags?: string[] | null, genres?: string[] | null): boolean {
        const hasAnime = (list?: string[] | null) =>
            Array.isArray(list) &&
            list.some((entry) => typeof entry === "string" && entry.trim().toLowerCase() === "anime");
        return hasAnime(tags) || hasAnime(genres);
    }

    private hasEnglishAudioTrack(mediaStreams?: any[] | null): boolean {
        if (!Array.isArray(mediaStreams)) return false;
        return mediaStreams.some((stream) => {
            if (stream?.Type !== "Audio") return false;
            const lang = typeof stream.Language === "string" ? stream.Language.trim().toLowerCase() : "";
            if (lang === "eng" || lang === "en") return true;
            if (!lang || lang === "unknown" || lang === "und") {
                const label = `${stream.Title || ""} ${stream.DisplayTitle || ""}`;
                return /\benglish\b/i.test(label);
            }
            return false;
        });
    }

    private async checkSeriesAudioInfo(seriesId: string): Promise<{ hasEnglish: boolean; hasEpisodes: boolean }> {
        const now = Date.now();
        const cached = this._seriesEnglishAudioCache.get(seriesId);
        if (cached && cached.expiresAt > now) {
            return { hasEnglish: cached.hasEnglish, hasEpisodes: cached.hasEpisodes };
        }

        let hasEnglish = false;
        let hasEpisodes = false;
        try {
            // Check Season 1 episodes first so Japanese-only Season 0 Specials/OVAs don't cause false negatives
            const s1Res = await this.withAuthRetry(() =>
                getItemsApi(this._api).getItems({
                    userId: this.userId!,
                    parentId: seriesId,
                    recursive: true,
                    includeItemTypes: [BaseItemKind.Episode],
                    parentIndexNumber: 1,
                    limit: 3,
                    fields: [ItemFields.MediaStreams],
                    enableImages: false,
                    enableTotalRecordCount: false,
                }),
            );
            let sampleEpisodes = s1Res.data.Items || [];
            if (sampleEpisodes.length === 0) {
                const fallbackRes = await this.withAuthRetry(() =>
                    getItemsApi(this._api).getItems({
                        userId: this.userId!,
                        parentId: seriesId,
                        recursive: true,
                        includeItemTypes: [BaseItemKind.Episode],
                        limit: 5,
                        fields: [ItemFields.MediaStreams],
                        enableImages: false,
                        enableTotalRecordCount: false,
                    }),
                );
                sampleEpisodes = fallbackRes.data.Items || [];
            }
            hasEpisodes = sampleEpisodes.length > 0;
            hasEnglish = sampleEpisodes.some((ep) => this.hasEnglishAudioTrack(ep.MediaStreams));
        } catch (err) {
            console.warn(`Failed to check English audio tracks for series ${seriesId}:`, err);
            return { hasEnglish: false, hasEpisodes: false };
        }

        if (this._seriesEnglishAudioCache.size >= 2000) {
            const oldestKey = this._seriesEnglishAudioCache.keys().next().value;
            if (oldestKey !== undefined) {
                this._seriesEnglishAudioCache.delete(oldestKey);
            }
        }
        this._seriesEnglishAudioCache.set(seriesId, {
            hasEnglish,
            hasEpisodes,
            expiresAt: now + 10 * 60 * 1000,
        });
        return { hasEnglish, hasEpisodes };
    }

    private async checkSeriesAudioInfoBatch(
        seriesIds: string[],
    ): Promise<Map<string, { hasEnglish: boolean; hasEpisodes: boolean }>> {
        const result = new Map<string, { hasEnglish: boolean; hasEpisodes: boolean }>();
        const uniqueIds = Array.from(new Set(seriesIds.filter(Boolean)));
        if (uniqueIds.length === 0) return result;

        const CONCURRENCY = 8;
        let cursor = 0;
        await Promise.all(
            Array.from({ length: Math.min(CONCURRENCY, uniqueIds.length) }, async () => {
                while (cursor < uniqueIds.length) {
                    const id = uniqueIds[cursor++];
                    result.set(id, await this.checkSeriesAudioInfo(id));
                }
            }),
        );
        return result;
    }

    private mapAudioTracks(mediaStreams?: any[] | null): AudioTrackInfo[] {
        return (mediaStreams || [])
            .filter((stream) => stream.Type === "Audio" && stream.Index != null)
            .map((stream) => ({
                index: stream.Index as number,
                language: stream.Language || "Unknown",
                title: stream.Title || undefined,
                displayTitle: stream.DisplayTitle || undefined,
                codec: stream.Codec || undefined,
                channels: stream.Channels ?? undefined,
                channelLayout: stream.ChannelLayout || undefined,
                isDefault: Boolean(stream.IsDefault),
            }));
    }

    private mapSubtitles(mediaStreams?: any[] | null): SubtitleTrackInfo[] {
        return (mediaStreams || [])
            .filter((stream) => stream.Type === "Subtitle" && stream.Index != null)
            .map((stream) => ({
                index: stream.Index as number,
                language: stream.Language || "Unknown",
                title: stream.Title || undefined,
                displayTitle: stream.DisplayTitle || undefined,
                codec: stream.Codec || undefined,
                isDefault: Boolean(stream.IsDefault),
                isForced: Boolean(stream.IsForced),
                isExternal: Boolean(stream.IsExternal),
                isText: stream.IsTextSubtitleStream != null ? Boolean(stream.IsTextSubtitleStream) : undefined,
            }));
    }

    // Modern paginated UI methods (with 401 auto-reauth)
    public async getLibraries() {
        return this.withAuthRetry(async () => {
            const viewsResponse = await getUserViewsApi(this._api).getUserViews({
                userId: this.userId!,
            });

            const views = viewsResponse.data.Items || [];
            return views.map(view => ({
                itemId: view.Id,
                name: view.Name,
                type: view.CollectionType,
                thumbnailUrl: this.getImageUrl(view.Id!, 'Primary', view.ImageTags),
            }));
        });
    }

    public async getLibraryGenres(libraryId: string): Promise<Array<{ id: string; name: string }>> {
        return this.withAuthRetry(async () => {
            const response = await getGenresApi(this._api).getGenres({
                userId: this.userId!,
                parentId: libraryId,
                sortBy: ["SortName"],
                sortOrder: [SortOrder.Ascending],
                enableImages: false,
            });
            const items = response.data.Items || [];
            return items
                .filter((g) => Boolean(g.Id && g.Name))
                .map((g) => ({ id: g.Id!, name: g.Name! }));
        });
    }

    public async getCollectionGenres(): Promise<Array<{ id: string; name: string }>> {
        return this.withAuthRetry(async () => {
            const response = await getGenresApi(this._api).getGenres({
                userId: this.userId!,
                includeItemTypes: [BaseItemKind.BoxSet],
                sortBy: ["SortName"],
                sortOrder: [SortOrder.Ascending],
                enableImages: false,
            });
            const items = response.data.Items || [];
            return items
                .filter((g) => Boolean(g.Id && g.Name))
                .map((g) => ({ id: g.Id!, name: g.Name! }));
        });
    }

    public async getLibraryItems(
        libraryId: string,
        searchTerm?: string,
        limit: number = 50,
        offset: number = 0,
        groupCollections: boolean = true,
        genreIds?: string[],
    ) {
        return this.withAuthRetry(async () => {
            const cleanGenreIds = Array.isArray(genreIds) ? genreIds.filter(Boolean) : [];
            const itemsResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: libraryId,
                searchTerm,
                limit,
                startIndex: offset,
                collapseBoxSetItems: groupCollections,
                excludeItemTypes: groupCollections ? undefined : [BaseItemKind.BoxSet],
                genreIds: cleanGenreIds.length > 0 ? cleanGenreIds : undefined,
                sortBy: ["SortName", "ProductionYear"],
                sortOrder: [SortOrder.Ascending],
                fields: [
                    ItemFields.PrimaryImageAspectRatio,
                    ItemFields.MediaStreams,
                    ItemFields.MediaSources,
                    ItemFields.Tags,
                    ItemFields.Genres,
                ],
            });

            const items = itemsResponse.data.Items || [];
            const animeSeriesIds = items
                .filter((item) => item.Type === "Series" && item.Id && this.isAnimeItem(item.Tags, item.Genres))
                .map((item) => item.Id!);
            const seriesAudioMap = await this.checkSeriesAudioInfoBatch(animeSeriesIds);

            return items.map(item => {
                const audioTracks = this.mapAudioTracks(item.MediaStreams);
                const subtitles = this.mapSubtitles(item.MediaStreams);
                const { videoWidth, videoHeight } = this.extractVideoResolution(item.MediaStreams, item.MediaSources);
                const isAnime = this.isAnimeItem(item.Tags, item.Genres);
                const seriesAudio = item.Type === "Series" && item.Id ? seriesAudioMap.get(item.Id) : undefined;
                const hasEnglishDub =
                    item.Type === "Series"
                        ? isAnime && Boolean(seriesAudio?.hasEnglish)
                        : isAnime && this.hasEnglishAudioTrack(item.MediaStreams);
                const isAnimeSubOnly =
                    item.Type === "Series" && isAnime && Boolean(seriesAudio?.hasEpisodes) && !seriesAudio?.hasEnglish;
                return {
                    itemId: item.Id,
                    name: item.Name,
                    type: item.Type,
                    thumbnailUrl: this.getImageUrl(item.Id!, 'Primary', item.ImageTags),
                    hasSubtitles: subtitles.length > 0,
                    hasEnglishDub,
                    isAnimeSubOnly,
                    subtitles,
                    audioTracks,
                    videoBitrate: this.extractVideoBitrate(item.MediaStreams, item.MediaSources),
                    videoWidth,
                    videoHeight,
                };
            });
        });
    }

    public async getTVShowSeasons(showId: string) {
        return this.withAuthRetry(async () => {
            const seasonsResponse = await getTvShowsApi(this._api).getSeasons({
                seriesId: showId,
                userId: this.userId!,
                fields: [ItemFields.PrimaryImageAspectRatio, ItemFields.SeriesPrimaryImage],
            });

            const seasons = seasonsResponse.data.Items || [];
            return seasons.map(season => {
                // Prefer the season's own Primary poster; fall back to the show's Primary poster if missing
                const hasOwnPoster = Boolean(season.ImageTags?.Primary);
                const thumbnailUrl = hasOwnPoster
                    ? this.getImageUrl(season.Id!, "Primary", season.ImageTags)
                    : season.SeriesId && season.SeriesPrimaryImageTag
                      ? buildPublicImageUrl(season.SeriesId, "Primary", { tag: season.SeriesPrimaryImageTag })
                      : this.getImageUrl(season.Id!, "Primary", season.ImageTags);

                return {
                    itemId: season.Id,
                    seriesId: season.SeriesId || showId,
                    name: season.Name,
                    index: season.IndexNumber,
                    thumbnailUrl,
                };
            });
        });
    }

    public async getCollections(
        searchTerm?: string,
        limit: number = 50,
        offset: number = 0,
        genreIds?: string[],
    ) {
        return this.withAuthRetry(async () => {
            const cleanGenreIds = Array.isArray(genreIds) ? genreIds.filter(Boolean) : [];
            const collectionsResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                recursive: true,
                includeItemTypes: [BaseItemKind.BoxSet],
                searchTerm,
                limit,
                startIndex: offset,
                genreIds: cleanGenreIds.length > 0 ? cleanGenreIds : undefined,
                sortBy: ["SortName", "ProductionYear"],
                sortOrder: [SortOrder.Ascending],
                fields: [ItemFields.PrimaryImageAspectRatio, ItemFields.ChildCount],
            });

            const collections = collectionsResponse.data.Items || [];
            return collections.map((col) => ({
                itemId: col.Id,
                name: col.Name,
                type: col.Type || "BoxSet",
                childCount: col.ChildCount ?? undefined,
                thumbnailUrl: this.getImageUrl(col.Id!, "Primary", col.ImageTags),
            }));
        });
    }

    public async getCollectionItems(collectionId: string, limit: number = 100, offset: number = 0) {
        return this.withAuthRetry(async () => {
            // Honor the collection's Jellyfin DisplayOrder metadata (Release Date vs Sort Title, etc.)
            let displayOrder: string | null | undefined;
            try {
                const metaResponse = await getItemsApi(this._api).getItems({
                    userId: this.userId!,
                    ids: [collectionId],
                    fields: [ItemFields.Settings],
                    enableImages: false,
                    enableTotalRecordCount: false,
                });
                displayOrder = metaResponse.data.Items?.[0]?.DisplayOrder;
            } catch (err) {
                console.warn(`Could not read DisplayOrder for collection ${collectionId}; using default:`, err);
            }
            const { sortBy, sortOrder } = resolveCollectionSort(displayOrder);

            const itemsResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: collectionId,
                limit,
                startIndex: offset,
                sortBy,
                sortOrder,
                fields: [
                    ItemFields.PrimaryImageAspectRatio,
                    ItemFields.MediaStreams,
                    ItemFields.MediaSources,
                    ItemFields.Tags,
                    ItemFields.Genres,
                ],
            });

            const items = itemsResponse.data.Items || [];
            const animeSeriesIds = items
                .filter((item) => item.Type === "Series" && item.Id && this.isAnimeItem(item.Tags, item.Genres))
                .map((item) => item.Id!);
            const seriesAudioMap = await this.checkSeriesAudioInfoBatch(animeSeriesIds);

            return items.map((item) => {
                const audioTracks = this.mapAudioTracks(item.MediaStreams);
                const subtitles = this.mapSubtitles(item.MediaStreams);
                const { videoWidth, videoHeight } = this.extractVideoResolution(item.MediaStreams, item.MediaSources);
                const isAnime = this.isAnimeItem(item.Tags, item.Genres);
                const seriesAudio = item.Type === "Series" && item.Id ? seriesAudioMap.get(item.Id) : undefined;
                const hasEnglishDub =
                    item.Type === "Series"
                        ? isAnime && Boolean(seriesAudio?.hasEnglish)
                        : isAnime && this.hasEnglishAudioTrack(item.MediaStreams);
                const isAnimeSubOnly =
                    item.Type === "Series" && isAnime && Boolean(seriesAudio?.hasEpisodes) && !seriesAudio?.hasEnglish;
                return {
                    itemId: item.Id,
                    name: item.Name,
                    type: item.Type,
                    thumbnailUrl: this.getImageUrl(item.Id!, "Primary", item.ImageTags),
                    hasSubtitles: subtitles.length > 0,
                    hasEnglishDub,
                    isAnimeSubOnly,
                    subtitles,
                    audioTracks,
                    videoBitrate: this.extractVideoBitrate(item.MediaStreams, item.MediaSources),
                    videoWidth,
                    videoHeight,
                };
            });
        });
    }

    /**
     * Resolves all playable items in a collection in order: movies/episodes directly,
     * and expands any TV Series or Season entries into their episodes (capped at 500 items).
     */
    public async getCollectionPlayableItems(collectionId: string, maxItems: number = 500) {
        const directItems = await this.getCollectionItems(collectionId, maxItems, 0);
        const results: Array<{
            itemId: string;
            name: string;
            contextLabel?: string;
            thumbnailUrl: string | null;
            hasSubtitles: boolean;
            subtitles: SubtitleTrackInfo[];
            audioTracks: AudioTrackInfo[];
            videoBitrate?: number;
            videoWidth?: number;
            videoHeight?: number;
        }> = [];

        for (const item of directItems) {
            if (results.length >= maxItems) break;
            if (!item.itemId) continue;

            if (item.type === "Series") {
                const showName = item.name || "Unknown Show";
                const episodes = await this.getTVShowAllEpisodes(item.itemId);
                for (const ep of episodes) {
                    if (results.length >= maxItems) break;
                    const sPrefix = ep.seasonIndex != null ? `S${String(ep.seasonIndex).padStart(2, "0")}` : "";
                    const ePrefix = ep.index != null ? `E${String(ep.index).padStart(2, "0")}` : "";
                    const code = `${sPrefix}${ePrefix}`;
                    const epLabel = code
                        ? `${code}: ${ep.name || "Unnamed Episode"}`
                        : ep.name || "Unnamed Episode";
                    results.push({
                        itemId: ep.itemId,
                        name: epLabel,
                        contextLabel: ep.seasonName ? `${showName} · ${ep.seasonName}` : showName,
                        thumbnailUrl: ep.thumbnailUrl,
                        hasSubtitles: ep.hasSubtitles,
                        subtitles: ep.subtitles,
                        audioTracks: ep.audioTracks,
                        videoBitrate: ep.videoBitrate,
                        videoWidth: ep.videoWidth,
                        videoHeight: ep.videoHeight,
                    });
                }
            } else if (item.type === "Season") {
                const seasonName = item.name || "Season";
                const episodes = await this.getSeasonEpisodes(item.itemId);
                for (const ep of episodes) {
                    if (results.length >= maxItems) break;
                    if (!ep.itemId) continue;
                    const ePrefix = ep.index != null ? `E${String(ep.index).padStart(2, "0")}: ` : "";
                    results.push({
                        itemId: ep.itemId,
                        name: `${ePrefix}${ep.name || "Unnamed Episode"}`,
                        contextLabel: seasonName,
                        thumbnailUrl: ep.thumbnailUrl,
                        hasSubtitles: ep.hasSubtitles,
                        subtitles: ep.subtitles,
                        audioTracks: ep.audioTracks,
                        videoBitrate: ep.videoBitrate,
                        videoWidth: ep.videoWidth,
                        videoHeight: ep.videoHeight,
                    });
                }
            } else if (item.type !== "BoxSet") {
                results.push({
                    itemId: item.itemId,
                    name: item.name || "Unnamed",
                    thumbnailUrl: item.thumbnailUrl,
                    hasSubtitles: item.hasSubtitles,
                    subtitles: item.subtitles,
                    audioTracks: item.audioTracks,
                    videoBitrate: item.videoBitrate,
                    videoWidth: item.videoWidth,
                    videoHeight: item.videoHeight,
                });
            }
        }

        return results;
    }

    public async getTVShowAllEpisodes(showId: string) {
        const seasons = await this.getTVShowSeasons(showId);
        const results: Array<{
            itemId: string;
            name: string | null | undefined;
            index: number | null | undefined;
            seasonIndex: number | null | undefined;
            seasonName: string | null | undefined;
            thumbnailUrl: string | null;
            hasSubtitles: boolean;
            subtitles: SubtitleTrackInfo[];
            audioTracks: AudioTrackInfo[];
            videoBitrate?: number;
            videoWidth?: number;
            videoHeight?: number;
        }> = [];

        const validSeasons = seasons.filter((s) => Boolean(s.itemId));
        const CONCURRENCY = 8;
        const seasonEpisodes: Array<Awaited<ReturnType<JellyfinClient["getSeasonEpisodes"]>>> = new Array(validSeasons.length);
        let cursor = 0;

        await Promise.all(
            Array.from({ length: Math.min(CONCURRENCY, validSeasons.length) }, async () => {
                while (cursor < validSeasons.length) {
                    const idx = cursor++;
                    seasonEpisodes[idx] = await this.getSeasonEpisodes(validSeasons[idx].itemId!, showId);
                }
            }),
        );

        const seenEpisodeIds = new Set<string>();
        for (let i = 0; i < validSeasons.length; i++) {
            const season = validSeasons[i];
            const episodes = seasonEpisodes[i] || [];
            for (const ep of episodes) {
                if (!ep.itemId || seenEpisodeIds.has(ep.itemId)) continue;
                seenEpisodeIds.add(ep.itemId);
                results.push({
                    itemId: ep.itemId,
                    name: ep.name,
                    index: ep.index,
                    seasonIndex: ep.seasonIndex ?? season.index,
                    seasonName: ep.seasonName || season.name,
                    thumbnailUrl: ep.thumbnailUrl,
                    hasSubtitles: ep.hasSubtitles,
                    subtitles: ep.subtitles,
                    audioTracks: ep.audioTracks,
                    videoBitrate: ep.videoBitrate,
                    videoWidth: ep.videoWidth,
                    videoHeight: ep.videoHeight,
                });
            }
        }

        return results;
    }

    public async getSeasonEpisodes(seasonId: string, seriesId?: string) {
        return this.withAuthRetry(async () => {
            const episodeFields = [
                ItemFields.PrimaryImageAspectRatio,
                ItemFields.MediaStreams,
                ItemFields.MediaSources,
            ];

            // Use Jellyfin's official TvShowsApi.getEpisodes when seriesId is known so server-side
            // DisplayOrder (Aired/DVD/Absolute) and in-season specials placement are honored.
            const episodesResponse = seriesId
                ? await getTvShowsApi(this._api).getEpisodes({
                      seriesId,
                      userId: this.userId!,
                      seasonId,
                      fields: episodeFields,
                  })
                : await getItemsApi(this._api).getItems({
                      userId: this.userId!,
                      parentId: seasonId,
                      sortBy: ["ParentIndexNumber", "IndexNumber", "SortName"],
                      sortOrder: [SortOrder.Ascending],
                      fields: episodeFields,
                  });

            const episodes = episodesResponse.data.Items || [];
            return episodes.map(episode => {
                const audioTracks = this.mapAudioTracks(episode.MediaStreams);
                const subtitles = this.mapSubtitles(episode.MediaStreams);
                const { videoWidth, videoHeight } = this.extractVideoResolution(episode.MediaStreams, episode.MediaSources);
                return {
                    itemId: episode.Id,
                    name: episode.Name,
                    index: episode.IndexNumber,
                    seasonIndex: episode.ParentIndexNumber,
                    seasonName: episode.SeasonName,
                    thumbnailUrl: this.getImageUrl(episode.Id!, 'Primary', episode.ImageTags),
                    hasSubtitles: subtitles.length > 0,
                    subtitles,
                    audioTracks,
                    videoBitrate: this.extractVideoBitrate(episode.MediaStreams, episode.MediaSources),
                    videoWidth,
                    videoHeight,
                };
            });
        });
    }

    public async getItemDetails(itemId: string) {
        return this.withAuthRetry(async () => {
            const itemResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                ids: [itemId],
                fields: [
                    ItemFields.PrimaryImageAspectRatio,
                    ItemFields.MediaStreams,
                    ItemFields.MediaSources,
                    ItemFields.Tags,
                    ItemFields.Genres,
                    ItemFields.ParentId,
                ],
            });

            const item = itemResponse.data.Items?.[0];
            if (!item) return null;

            const { videoWidth, videoHeight } = this.extractVideoResolution(item.MediaStreams, item.MediaSources);
            const isAnime = this.isAnimeItem(item.Tags, item.Genres);
            const seriesAudio =
                item.Type === "Series" && isAnime && item.Id
                    ? await this.checkSeriesAudioInfo(item.Id)
                    : undefined;
            const hasEnglishDub =
                item.Type === "Series"
                    ? isAnime && Boolean(seriesAudio?.hasEnglish)
                    : isAnime && this.hasEnglishAudioTrack(item.MediaStreams);
            const isAnimeSubOnly =
                item.Type === "Series" && isAnime && Boolean(seriesAudio?.hasEpisodes) && !seriesAudio?.hasEnglish;
            return {
                itemId: item.Id,
                name: item.Name,
                type: item.Type,
                index: item.IndexNumber,
                parentId: item.ParentId || undefined,
                seriesId: item.SeriesId || undefined,
                seriesName: item.SeriesName || undefined,
                thumbnailUrl: this.getImageUrl(item.Id!, 'Primary', item.ImageTags),
                hasEnglishDub,
                isAnimeSubOnly,
                subtitles: this.mapSubtitles(item.MediaStreams),
                audioTracks: this.mapAudioTracks(item.MediaStreams),
                videoBitrate: this.extractVideoBitrate(item.MediaStreams, item.MediaSources),
                videoWidth,
                videoHeight,
            };
        });
    }

    /**
     * Browser-safe thumbnail path proxied by this app (`/img/:itemId`).
     * Never includes Jellyfin hostnames or api_key.
     */
    private getImageUrl(
        itemId: string,
        imageType: string,
        imageTags?: { [key: string]: string } | null,
    ): string | null {
        const tag = imageTags?.[imageType];
        return buildPublicImageUrl(itemId, imageType, tag ? { tag } : {});
    }

    /** Server-side fetch of a Jellyfin item image (credential stays here). */
    public async getItemImage(
        itemId: string,
        imageType: string,
        options: ImageUrlOptions = {},
        signal?: AbortSignal,
        ifNoneMatch?: string,
    ) {
        const doFetch = () => {
            const url = buildUpstreamImageUrl(this.serverUrl, itemId, imageType, this.apiKey, options);
            const headers: Record<string, string> = { ...this.getAuthHeaders() };
            if (ifNoneMatch) {
                headers["If-None-Match"] = ifNoneMatch;
            }
            return httpFetch(url, {
                headers,
                signal,
                agent: selectFetchAgent,
            });
        };

        let response = await doFetch();
        if (response.status === 401 && !signal?.aborted) {
            console.warn("Jellyfin image fetch returned 401; re-authenticating...");
            response.body?.resume();
            if (await this.authenticate()) {
                response = await doFetch();
            }
        }

        return response;
    }
}

interface NestedItem {
    itemId: string;
    name?: string;
    subItems?: NestedItem[];
    playable?: boolean;
    episode?: number;
}

export interface AudioTrackInfo {
    index: number;
    language: string;
    title?: string;
    displayTitle?: string;
    codec?: string;
    channels?: number;
    channelLayout?: string;
    isDefault?: boolean;
}

export interface SubtitleTrackInfo {
    index: number;
    language: string;
    title?: string;
    displayTitle?: string;
    codec?: string;
    isDefault?: boolean;
    isForced?: boolean;
    isExternal?: boolean;
    isText?: boolean;
}

// src/jellyfin/proxy/proxy.ts

import { randomBytes } from "crypto";

/** 24 bytes = 192 bits entropy (W3C TAG capability-URL guidance: >= 120 bits). */
const CAPABILITY_ID_BYTES = 24;

export default class Proxy {
    public readonly id: string;
    public readonly createdAt: Date;

    constructor(
        public itemId: string,
        public options?: ProxyOptions,
        id?: string,
        createdAt?: Date,
    ) {
        this.id = id ?? randomBytes(CAPABILITY_ID_BYTES).toString("base64url");
        this.createdAt = createdAt ?? new Date();
    }
}

export interface ProxyOptions {
    audioBitrate?: number;
    videoBitrate?: number;
    maxWidth?: number;
    maxHeight?: number;
    height?: number;
    width?: number;
    audioChannels?: number;
    videoStreamIndex?: number;
    audioStreamIndex?: number;
    subtitleStreamIndex?: number;
    subtitleMethod?: SubtitleMethod;
    mediaSourceId?: string;
    playSessionId?: string;
    directPlay?: boolean;
    segmentContainer?: "ts" | "mp4";
    segmentLength?: number;
    /** Forces consistent H.264/AAC 48kHz stereo across stitched queue episodes so AVPro transitions cleanly. */
    uniformTranscode?: boolean;
    /** Episode-constant HLS query params factored out of compacted segment URIs. */
    hlsBaseParams?: Record<string, string>;
}

export enum SubtitleMethod {
    Encode = "Encode",
    Embed = "Embed",
    External = "External",
    Hls = "Hls",
    Drop = "Drop",
}

export interface PersistedProxy {
    id: string;
    itemId: string;
    createdAt: string;
    options?: ProxyOptions;
}

// HLS playlist rewriting & validation tests (run after `npx tsc`)
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    rewriteHlsPlaylist,
    sanitizeHlsUri,
    isValidHlsPlaylistId,
    isValidHlsSegmentName,
    sanitizeIncomingHlsQuery,
} = require("../dist/jellyfin/hlsRewrite");

describe("HLS playlist rewriter (no client-visible secrets)", () => {
    it("strips api_key from relative master and media playlists while keeping transcode params", () => {
        const master = [
            "#EXTM3U",
            "#EXT-X-VERSION:3",
            "#EXT-X-STREAM-INF:BANDWIDTH=3128000,RESOLUTION=1280x720",
            "main.m3u8?DeviceId=dev1&MediaSourceId=ms1&PlaySessionId=ps1&api_key=TOPSECRET&VideoCodec=h264",
        ].join("\n");

        const rewritten = rewriteHlsPlaylist(master, "item123");
        assert.equal(rewritten.includes("TOPSECRET"), false);
        assert.equal(rewritten.includes("api_key"), false);
        assert.match(rewritten, /main\.m3u8\?.*PlaySessionId=ps1/);
        assert.match(rewritten, /MediaSourceId=ms1/);
    });

    it("strips api_key from #EXT-X-MAP URI attributes and absolute/root-relative Jellyfin URLs", () => {
        const media = [
            "#EXTM3U",
            "#EXT-X-VERSION:6",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            '#EXT-X-MAP:URI="hls1/main/-1.mp4?PlaySessionId=ps1&api_key=SECRET1"',
            "#EXTINF:6.000000,",
            "https://jellyfin.internal:8096/jellyfin/Videos/item123/hls1/main/0.ts?PlaySessionId=ps1&ApiKey=SECRET2&runtimeTicks=0",
            "#EXTINF:6.000000,",
            "/Videos/item123/hls1/main/1.ts?PlaySessionId=ps1&api_key=SECRET3&runtimeTicks=60000000",
            "#EXT-X-ENDLIST",
        ].join("\n");

        const rewritten = rewriteHlsPlaylist(media, "item123");
        assert.equal(rewritten.includes("SECRET"), false);
        assert.equal(rewritten.includes("jellyfin.internal"), false);
        assert.match(rewritten, /#EXT-X-MAP:URI="hls1\/main\/-1\.mp4\?PlaySessionId=ps1"/);
        assert.match(rewritten, /^hls1\/main\/0\.ts\?PlaySessionId=ps1&runtimeTicks=0$/m);
        assert.match(rewritten, /^hls1\/main\/1\.ts\?PlaySessionId=ps1&runtimeTicks=60000000$/m);
    });

    it("validates HLS playlist and segment paths strictly", () => {
        assert.equal(isValidHlsPlaylistId("main"), true);
        assert.equal(isValidHlsPlaylistId("../etc"), false);
        assert.equal(isValidHlsSegmentName("0.ts"), true);
        assert.equal(isValidHlsSegmentName("1520.ts"), true);
        assert.equal(isValidHlsSegmentName("-1.mp4"), true);
        assert.equal(isValidHlsSegmentName("../../secret.ts"), false);
        assert.equal(isValidHlsSegmentName("0.exe"), false);
    });

    it("sanitizeIncomingHlsQuery strips secret params", () => {
        const params = sanitizeIncomingHlsQuery({
            PlaySessionId: "ps1",
            api_key: "injected",
            ApiKey: "injected2",
            runtimeTicks: "60000000",
        });
        assert.equal(params.get("PlaySessionId"), "ps1");
        assert.equal(params.get("runtimeTicks"), "60000000");
        assert.equal(params.has("api_key"), false);
        assert.equal(params.has("ApiKey"), false);
    });

    it("sanitizeHlsUri handles bare relative paths cleanly", () => {
        assert.equal(sanitizeHlsUri("hls1/main/5.ts?a=1&api_key=x", "id1"), "hls1/main/5.ts?a=1");
    });
});

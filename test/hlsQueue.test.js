// Queue manager & HLS playlist stitching tests (run after `npx tsc`)
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const {
    extractFirstVariantUri,
    extractCommonSegmentParams,
    mergeHlsSegmentParams,
    stitchHlsPlaylists,
} = require("../dist/jellyfin/hlsQueue");
const { chooseQueueSegmentLength, QueuePlaylistCache } = require("../dist/webserver/queuePlaylistCache");
const ProxyManager = require("../dist/jellyfin/proxy/proxyManager").default;
const ProxyStore = require("../dist/jellyfin/proxy/proxyStore").default;
const QueueManager = require("../dist/jellyfin/queue/queueManager").default;
const QueueStore = require("../dist/jellyfin/queue/queueStore").default;

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vj-queue-"));
const queuePath = path.join(tmpRoot, "queues.json");

describe("HLS queue stitching & persistence", () => {
    after(() => {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    it("extracts the first variant URI from master.m3u8", () => {
        const master = [
            "#EXTM3U",
            "#EXT-X-VERSION:7",
            "#EXT-X-STREAM-INF:BANDWIDTH=3128000",
            "main.m3u8?MediaSourceId=ms1&PlaySessionId=ps1&api_key=SECRET",
        ].join("\n");
        assert.equal(
            extractFirstVariantUri(master),
            "main.m3u8?MediaSourceId=ms1&PlaySessionId=ps1&api_key=SECRET",
        );
    });

    it("stitches multiple fMP4/TS episode playlists with #EXT-X-DISCONTINUITY and strips secrets", () => {
        const ep1 = [
            "#EXTM3U",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            "#EXT-X-VERSION:7",
            "#EXT-X-TARGETDURATION:6",
            "#EXT-X-MEDIA-SEQUENCE:0",
            '#EXT-X-MAP:URI="hls1/main/-1.mp4?PlaySessionId=ps1&api_key=SECRET1"',
            "#EXTINF:6.000000,",
            "hls1/main/0.mp4?PlaySessionId=ps1&api_key=SECRET1&runtimeTicks=0",
            "#EXT-X-ENDLIST",
        ].join("\n");

        const ep2 = [
            "#EXTM3U",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            "#EXT-X-VERSION:7",
            "#EXT-X-TARGETDURATION:8",
            "#EXT-X-MEDIA-SEQUENCE:0",
            '#EXT-X-MAP:URI="hls1/main/-1.mp4?PlaySessionId=ps2&api_key=SECRET2"',
            "#EXTINF:8.000000,",
            "hls1/main/0.mp4?PlaySessionId=ps2&api_key=SECRET2&runtimeTicks=0",
            "#EXT-X-ENDLIST",
        ].join("\n");

        const combined = stitchHlsPlaylists([
            { proxyId: "proxyA", itemId: "itemA", mediaPlaylist: ep1 },
            { proxyId: "proxyB", itemId: "itemB", mediaPlaylist: ep2 },
        ]);

        assert.equal(combined.includes("SECRET"), false);
        assert.equal(combined.includes("api_key"), false);
        assert.match(combined, /^#EXTM3U/m);
        assert.match(combined, /^#EXT-X-PLAYLIST-TYPE:VOD$/m);
        assert.match(combined, /^#EXT-X-VERSION:7$/m);
        assert.match(combined, /^#EXT-X-TARGETDURATION:8$/m);
        assert.match(combined, /^#EXT-X-DISCONTINUITY$/m);
        assert.match(combined, /#EXT-X-MAP:URI="\.\.\/\.\.\/proxyA\/hls1\/main\/-1\.mp4\?PlaySessionId=ps1"/);
        assert.match(combined, /^\.\.\/\.\.\/proxyA\/hls1\/main\/0\.mp4\?PlaySessionId=ps1&runtimeTicks=0$/m);
        assert.match(combined, /#EXT-X-MAP:URI="\.\.\/\.\.\/proxyB\/hls1\/main\/-1\.mp4\?PlaySessionId=ps2"/);
        assert.match(combined, /^\.\.\/\.\.\/proxyB\/hls1\/main\/0\.mp4\?PlaySessionId=ps2&runtimeTicks=0$/m);
        assert.match(combined, /^#EXT-X-ENDLIST$/m);
    });

    it("persists queues across QueueManager re-init", () => {
        QueueManager.init(new QueueStore(queuePath));
        const q = QueueManager.createQueue(
            [
                { proxyId: "p1", itemId: "ep1", name: "E01" },
                { proxyId: "p2", itemId: "ep2", name: "E02" },
            ],
            "Season 1",
        );

        QueueManager.queues.clear();
        QueueManager.init(new QueueStore(queuePath));

        const reloaded = QueueManager.getQueue(q.id);
        assert.ok(reloaded);
        assert.equal(reloaded.name, "Season 1");
        assert.equal(reloaded.items.length, 2);
        assert.equal(reloaded.items[1].proxyId, "p2");
    });

    it("compacts repeated per-episode segment params and merges them back losslessly", () => {
        const ep = [
            "#EXTM3U",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            "#EXT-X-VERSION:7",
            "#EXT-X-TARGETDURATION:10",
            '#EXT-X-MAP:URI="hls1/main/-1.mp4?PlaySessionId=ps1&MediaSourceId=ms1&VideoCodec=h264&SubtitleMethod=Encode&api_key=SECRET"',
            "#EXTINF:10.000000,",
            "hls1/main/0.mp4?PlaySessionId=ps1&MediaSourceId=ms1&VideoCodec=h264&SubtitleMethod=Encode&api_key=SECRET&runtimeTicks=0",
            "#EXTINF:10.000000,",
            "hls1/main/1.mp4?PlaySessionId=ps1&MediaSourceId=ms1&VideoCodec=h264&SubtitleMethod=Encode&api_key=SECRET&runtimeTicks=100000000",
            "#EXT-X-ENDLIST",
        ].join("\n");

        const common = extractCommonSegmentParams(ep, "item1");
        assert.deepEqual(common, {
            PlaySessionId: "ps1",
            MediaSourceId: "ms1",
            VideoCodec: "h264",
            SubtitleMethod: "Encode",
        });

        const compacted = stitchHlsPlaylists([
            { proxyId: "proxy1", itemId: "item1", mediaPlaylist: ep, stripParams: common },
        ]);
        assert.equal(compacted.includes("VideoCodec=h264"), false);
        assert.equal(compacted.includes("PlaySessionId=ps1"), false);
        assert.match(compacted, /#EXT-X-MAP:URI="\.\.\/\.\.\/proxy1\/hls1\/main\/-1\.mp4"/);
        assert.match(compacted, /^\.\.\/\.\.\/proxy1\/hls1\/main\/1\.mp4\?runtimeTicks=100000000$/m);

        // Merging incoming per-segment params restores all episode-constant params
        const merged = mergeHlsSegmentParams(common, new URLSearchParams("runtimeTicks=100000000"));
        assert.equal(merged.get("PlaySessionId"), "ps1");
        assert.equal(merged.get("MediaSourceId"), "ms1");
        assert.equal(merged.get("VideoCodec"), "h264");
        assert.equal(merged.get("SubtitleMethod"), "Encode");
        assert.equal(merged.get("runtimeTicks"), "100000000");
    });

    it("scales queue segmentLength adaptively and caches + single-flight deduplicates builds", async () => {
        assert.equal(chooseQueueSegmentLength(2), undefined);
        assert.equal(chooseQueueSegmentLength(10), 6);
        assert.equal(chooseQueueSegmentLength(50), 8);
        assert.equal(chooseQueueSegmentLength(250), 10);

        const proxyPath = path.join(tmpRoot, "proxies-cache.json");
        ProxyManager.init(new ProxyStore(proxyPath));
        QueueManager.init(new QueueStore(path.join(tmpRoot, "queues-cache.json")));

        const created = ProxyManager.createProxiesBulk([
            { itemId: "item-1", options: { playSessionId: "ps1", mediaSourceId: "ms1" } },
            { itemId: "item-2", options: { playSessionId: "ps2", mediaSourceId: "ms2" } },
        ]);
        const queue = QueueManager.createQueue([
            { proxyId: created[0].id, itemId: "item-1", name: "Ep 1" },
            { proxyId: created[1].id, itemId: "item-2", name: "Ep 2" },
        ]);

        let masterFetches = 0;
        let variantFetches = 0;
        const mockFetcher = {
            async getHlsMasterPlaylist(_itemId, proxyId) {
                masterFetches++;
                await new Promise((r) => setTimeout(r, 15));
                return {
                    ok: true,
                    status: 200,
                    text: async () => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nmain.m3u8?PlaySessionId=${proxyId}\n`,
                };
            },
            async getHlsVariantPlaylist(_itemId, params) {
                variantFetches++;
                const ps = params.get("PlaySessionId");
                return {
                    ok: true,
                    status: 200,
                    text: async () =>
                        `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:10.0,\nhls1/main/0.mp4?PlaySessionId=${ps}&VideoCodec=h264&runtimeTicks=0\n#EXT-X-ENDLIST\n`,
                };
            },
        };

        const cache = new QueuePlaylistCache(mockFetcher, { concurrency: 4 });

        // 5 simultaneous callers must share ONE single-flight build
        const results = await Promise.all([
            cache.getOrBuild(queue.id),
            cache.getOrBuild(queue.id),
            cache.getOrBuild(queue.id),
            cache.getOrBuild(queue.id),
            cache.getOrBuild(queue.id),
        ]);
        assert.equal(masterFetches, 2);
        assert.equal(variantFetches, 2);
        assert.equal(results[0].episodeCount, 2);
        assert.equal(results[0].segmentCount, 2);
        assert.equal(zlib.gunzipSync(results[0].gzipped).toString("utf8"), results[0].playlist);

        // Compacted playlist must strip VideoCodec and store it in proxy.options.hlsBaseParams
        assert.equal(results[0].playlist.includes("VideoCodec=h264"), false);
        assert.equal(ProxyManager.getProxy(created[0].id).options.hlsBaseParams.VideoCodec, "h264");

        // Subsequent request hits RAM cache with ZERO additional Jellyfin fetches
        const cachedAgain = await cache.getOrBuild(queue.id);
        assert.equal(cachedAgain.playlist, results[0].playlist);
        assert.equal(masterFetches, 2);
        assert.equal(variantFetches, 2);
        assert.equal(cache.getStatus(queue.id).state, "ready");
    });

    it("pre-warms next episode near end, coalesces startup segment fetches, and stops old transcodes", async () => {
        const { Readable } = require("node:stream");
        ProxyManager.init(new ProxyStore(path.join(tmpRoot, "proxies-trans.json")));
        QueueManager.init(new QueueStore(path.join(tmpRoot, "queues-trans.json")));

        const created = ProxyManager.createProxiesBulk([
            { itemId: "ep-1", options: { playSessionId: "ps-ep1", mediaSourceId: "ms1" } },
            { itemId: "ep-2", options: { playSessionId: "ps-ep2", mediaSourceId: "ms2" } },
        ]);
        const queue = QueueManager.createQueue([
            { proxyId: created[0].id, itemId: "ep-1", name: "Episode 1" },
            { proxyId: created[1].id, itemId: "ep-2", name: "Episode 2" },
        ]);

        const segmentFetches = [];
        const stoppedSessions = [];

        const mockFetcher = {
            async getHlsMasterPlaylist(_itemId, proxyId) {
                return {
                    ok: true,
                    status: 200,
                    text: async () => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nmain.m3u8?PlaySessionId=${proxyId}\n`,
                };
            },
            async getHlsVariantPlaylist(itemId, params) {
                const ps = params.get("PlaySessionId");
                if (itemId === "ep-1") {
                    return {
                        ok: true,
                        status: 200,
                        text: async () =>
                            [
                                "#EXTM3U",
                                "#EXT-X-PLAYLIST-TYPE:VOD",
                                "#EXTINF:6.0,",
                                `hls1/main/0.ts?PlaySessionId=${ps}&runtimeTicks=0`,
                                "#EXTINF:6.0,",
                                `hls1/main/5.ts?PlaySessionId=${ps}&runtimeTicks=300000000`,
                                "#EXT-X-ENDLIST",
                            ].join("\n"),
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    text: async () =>
                        [
                            "#EXTM3U",
                            "#EXT-X-PLAYLIST-TYPE:VOD",
                            "#EXTINF:6.0,",
                            `hls1/main/0.ts?PlaySessionId=${ps}&runtimeTicks=0`,
                            "#EXTINF:6.0,",
                            `hls1/main/1.ts?PlaySessionId=${ps}&runtimeTicks=60000000`,
                            "#EXT-X-ENDLIST",
                        ].join("\n"),
                };
            },
            async getHlsSegment(itemId, _playlistId, segment) {
                segmentFetches.push(`${itemId}/${segment}`);
                await new Promise((r) => setTimeout(r, 15));
                return {
                    ok: true,
                    status: 200,
                    headers: { get: () => "video/mp2t" },
                    body: Readable.from([Buffer.from(`bytes:${itemId}/${segment}`)]),
                };
            },
            async stopActiveEncoding(deviceId, playSessionId) {
                stoppedSessions.push({ deviceId, playSessionId });
            },
        };

        const cache = new QueuePlaylistCache(mockFetcher, { concurrency: 4 });
        await cache.getOrBuild(queue.id);

        // Near end of Episode 1 (segment 4 of 5) -> triggers lookahead pre-warm of Episode 2's 0.ts
        cache.notifySegmentRequested(created[0].id, "4.ts");
        await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(segmentFetches, ["ep-2/0.ts"]);

        // When 4 VRChat clients request Episode 2's 0.ts, all get the pre-warmed buffer with ZERO extra Jellyfin fetches!
        const served = await Promise.all([
            cache.getOrFetchStartupSegment(created[1].id, "ep-2", "main", "0.ts", new URLSearchParams()),
            cache.getOrFetchStartupSegment(created[1].id, "ep-2", "main", "0.ts", new URLSearchParams()),
            cache.getOrFetchStartupSegment(created[1].id, "ep-2", "main", "0.ts", new URLSearchParams()),
            cache.getOrFetchStartupSegment(created[1].id, "ep-2", "main", "0.ts", new URLSearchParams()),
        ]);
        assert.equal(segmentFetches.length, 1);
        assert.equal(served[0].body.toString("utf8"), "bytes:ep-2/0.ts");

        // Once Episode 2 reaches segment 1, Episode 1's active Jellyfin encoding is stopped cleanly once
        cache.notifySegmentRequested(created[1].id, "1.ts");
        cache.notifySegmentRequested(created[1].id, "2.ts");
        assert.equal(stoppedSessions.length, 1);
        assert.equal(stoppedSessions[0].playSessionId, "ps-ep1");
    });
});

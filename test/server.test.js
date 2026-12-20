// End-to-end smoke test of the compiled server (run after `npx tsc`)
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, "127.0.0.1", () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
        srv.on("error", reject);
    });
}

function httpRequest(urlOrOpts, options = {}) {
    return new Promise((resolve, reject) => {
        const onRes = (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
            res.on("error", reject);
        };
        const req =
            typeof urlOrOpts === "string"
                ? http.request(urlOrOpts, options, onRes)
                : http.request(urlOrOpts, onRes);
        req.on("error", reject);
        const body = typeof urlOrOpts === "string" ? options.body : urlOrOpts.body;
        if (body) req.write(body);
        req.end();
    });
}

async function waitFor(fn, timeoutMs = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fn();
            if (res) return res;
        } catch {
            // retry
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("Timed out waiting for condition");
}

describe("end-to-end compiled server", () => {
    it("exits with a clear message when JELLYFIN_HOST is missing", async () => {
        const child = spawn(process.execPath, ["dist/index.js"], {
            cwd: path.resolve(__dirname, ".."),
            env: { PATH: process.env.PATH },
        });
        let stderr = "";
        child.stderr.on("data", (d) => (stderr += d.toString()));

        const code = await new Promise((resolve) => child.on("exit", resolve));
        assert.equal(code, 1);
        assert.match(stderr, /Missing required environment variable: JELLYFIN_HOST/);
    });

    it("exits with a clear message when WebUI_Pass is missing", async () => {
        const child = spawn(process.execPath, ["dist/index.js"], {
            cwd: path.resolve(__dirname, ".."),
            env: {
                PATH: process.env.PATH,
                JELLYFIN_HOST: "http://127.0.0.1:8096",
                JELLYFIN_USERNAME: "vrchat",
                JELLYFIN_PASSWORD: "password",
            },
        });
        let stderr = "";
        child.stderr.on("data", (d) => (stderr += d.toString()));

        const code = await new Promise((resolve) => child.on("exit", resolve));
        assert.equal(code, 1);
        assert.match(stderr, /Missing required environment variable: WebUI_Pass/);
    });

    it("binds port immediately while Jellyfin is offline, then self-heals when Jellyfin comes up", async () => {
        const jfPort = await getFreePort();
        const webPort = await getFreePort();
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-e2e-"));
        const storePath = path.join(tmpDir, "proxies.json");
        const webUiPass = "e2e-webui-secret-pass";

        let jfServer = null;
        const child = spawn(process.execPath, ["dist/index.js"], {
            cwd: path.resolve(__dirname, ".."),
            env: {
                PATH: process.env.PATH,
                JELLYFIN_HOST: `http://127.0.0.1:${jfPort}`,
                JELLYFIN_USERNAME: "vrchat",
                JELLYFIN_PASSWORD: "password",
                WebUI_Pass: webUiPass,
                WEBSERVER_PORT: String(webPort),
                PROXY_STORE_PATH: storePath,
                JELLYFIN_AUTH_RETRY_MS: "500",
            },
        });

        try {
            // 1. Server binds port immediately even though Jellyfin is unreachable; unauthenticated access is blocked
            await waitFor(async () => {
                const res = await httpRequest(`http://127.0.0.1:${webPort}/login`);
                return res.status === 200 ? res : null;
            });

            const unauthHealth = await httpRequest(`http://127.0.0.1:${webPort}/healthz`);
            assert.equal(unauthHealth.status, 401);
            const unauthLibs = await httpRequest(`http://127.0.0.1:${webPort}/libraries`);
            assert.equal(unauthLibs.status, 401);
            const unauthAsset = await httpRequest(`http://127.0.0.1:${webPort}/assets/index.html`);
            assert.equal(unauthAsset.status, 401);
            const unauthQueueCreate = await httpRequest(`http://127.0.0.1:${webPort}/queues`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ items: [{ itemId: "m1" }] }),
            });
            assert.equal(unauthQueueCreate.status, 401);
            const traversal = await httpRequest({
                hostname: "127.0.0.1",
                port: webPort,
                path: "/v/../libraries",
                method: "GET",
            });
            assert.equal(traversal.status, 400);
            const encodedTraversal = await httpRequest({
                hostname: "127.0.0.1",
                port: webPort,
                path: "/v/%2e%2e/libraries",
                method: "GET",
            });
            assert.equal(encodedTraversal.status, 400);

            // Authenticate via POST /auth/login using WebUI_Pass
            const loginRes = await httpRequest(`http://127.0.0.1:${webPort}/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password: webUiPass }),
            });
            assert.equal(loginRes.status, 200);
            const rawSetCookie = Array.isArray(loginRes.headers["set-cookie"])
                ? loginRes.headers["set-cookie"][0]
                : loginRes.headers["set-cookie"];
            const authCookie = rawSetCookie.split(";")[0];
            assert.match(authCookie, /^vrchat_jf_session=/);

            const health1Res = await httpRequest(`http://127.0.0.1:${webPort}/healthz`, {
                headers: { Cookie: authCookie },
            });
            assert.equal(health1Res.status, 200);
            const health1 = JSON.parse(health1Res.body);
            assert.equal(health1.ok, true);
            assert.equal(health1.jellyfinReady, false);

            // 2. /libraries returns 503 JSON instead of crashing
            const libs503 = await httpRequest(`http://127.0.0.1:${webPort}/libraries`, {
                headers: { Cookie: authCookie },
            });
            assert.equal(libs503.status, 503);

            // 3. Bring mock Jellyfin online
            let lastM1MasterParams = null;
            let lastM1StreamParams = null;
            jfServer = http.createServer((req, res) => {
                const url = new URL(req.url, `http://127.0.0.1:${jfPort}`);
                if (req.method === "POST" && url.pathname === "/Users/AuthenticateByName") {
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ AccessToken: "tok-1", User: { Id: "u1" } }));
                    return;
                }
                if (url.pathname === "/Users/u1/Views") {
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ Items: [{ Id: "lib1", Name: "Movies", CollectionType: "movies" }] }));
                    return;
                }
                if (url.pathname === "/Items") {
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(
                        JSON.stringify({
                            Items: [{ Id: "m1", MediaSources: [{ Id: "ms-m1" }] }],
                        }),
                    );
                    return;
                }
                const hasModernJellyfinAuth = (r, u) => {
                    const authHeader = String(r.headers.authorization || "");
                    return authHeader.includes('Token="tok-1"') || u.searchParams.get("ApiKey") === "tok-1";
                };

                if (url.pathname === "/Videos/m1/master.m3u8") {
                    if (!hasModernJellyfinAuth(req, url)) {
                        res.writeHead(401);
                        res.end();
                        return;
                    }
                    lastM1MasterParams = Object.fromEntries(url.searchParams.entries());
                    const ps = url.searchParams.get("playSessionId");
                    const ms = url.searchParams.get("mediaSourceId");
                    const audio = url.searchParams.get("audioStreamIndex");
                    const sub = url.searchParams.get("subtitleStreamIndex");
                    res.writeHead(200, { "Content-Type": "application/x-mpegURL" });
                    res.end(
                        [
                            "#EXTM3U",
                            "#EXT-X-VERSION:3",
                            "#EXT-X-STREAM-INF:BANDWIDTH=3128000",
                            `main.m3u8?MediaSourceId=${ms}&PlaySessionId=${ps}&AudioStreamIndex=${audio}&SubtitleStreamIndex=${sub}&ApiKey=tok-1`,
                        ].join("\n"),
                    );
                    return;
                }
                if (url.pathname === "/Videos/m1/main.m3u8") {
                    if (!hasModernJellyfinAuth(req, url)) {
                        res.writeHead(401);
                        res.end();
                        return;
                    }
                    const ps = url.searchParams.get("PlaySessionId");
                    res.writeHead(200, { "Content-Type": "application/x-mpegURL" });
                    res.end(
                        [
                            "#EXTM3U",
                            "#EXT-X-VERSION:3",
                            "#EXT-X-PLAYLIST-TYPE:VOD",
                            "#EXTINF:6.000000,",
                            `hls1/main/0.ts?PlaySessionId=${ps}&ApiKey=tok-1&runtimeTicks=0`,
                            "#EXTINF:6.000000,",
                            `hls1/main/10.ts?PlaySessionId=${ps}&ApiKey=tok-1&runtimeTicks=600000000`,
                            "#EXT-X-ENDLIST",
                        ].join("\n"),
                    );
                    return;
                }
                if (url.pathname === "/Videos/m1/hls1/main/10.ts") {
                    if (!hasModernJellyfinAuth(req, url)) {
                        res.writeHead(401);
                        res.end();
                        return;
                    }
                    res.writeHead(200, { "Content-Type": "video/mp2t" });
                    res.end(`ts-segment-10:key=${url.searchParams.get("ApiKey")}:ticks=${url.searchParams.get("runtimeTicks")}`);
                    return;
                }
                if (url.pathname === "/Videos/m1/stream") {
                    lastM1StreamParams = Object.fromEntries(url.searchParams.entries());
                    if (url.searchParams.get("static") === "true" && req.headers.range === "bytes=0-3") {
                        res.writeHead(206, {
                            "Content-Type": "video/mp4",
                            "Accept-Ranges": "bytes",
                            "Content-Range": "bytes 0-3/12",
                        });
                        res.end("mp4!");
                        return;
                    }
                    res.writeHead(200, { "Content-Type": "video/mp4" });
                    res.end(
                        `mp4-bytes-ok:audio=${url.searchParams.get("audioStreamIndex") ?? "default"}:sub=${url.searchParams.get("SubtitleStreamIndex") ?? "none"}`,
                    );
                    return;
                }
                if (url.pathname === "/Videos/m2/master.m3u8") {
                    if (!hasModernJellyfinAuth(req, url)) {
                        res.writeHead(401);
                        res.end();
                        return;
                    }
                    const ps = url.searchParams.get("playSessionId");
                    res.writeHead(200, { "Content-Type": "application/x-mpegURL" });
                    res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nmain.m3u8?PlaySessionId=${ps}&ApiKey=tok-1\n`);
                    return;
                }
                if (url.pathname === "/Videos/m2/main.m3u8") {
                    if (!hasModernJellyfinAuth(req, url)) {
                        res.writeHead(401);
                        res.end();
                        return;
                    }
                    const ps = url.searchParams.get("PlaySessionId");
                    res.writeHead(200, { "Content-Type": "application/x-mpegURL" });
                    res.end(
                        [
                            "#EXTM3U",
                            "#EXT-X-VERSION:3",
                            "#EXT-X-PLAYLIST-TYPE:VOD",
                            "#EXTINF:5.000000,",
                            `hls1/main/0.ts?PlaySessionId=${ps}&ApiKey=tok-1&runtimeTicks=0`,
                            "#EXT-X-ENDLIST",
                        ].join("\n"),
                    );
                    return;
                }
                if (url.pathname === "/Videos/m2/hls1/main/0.ts") {
                    if (!hasModernJellyfinAuth(req, url)) {
                        res.writeHead(401);
                        res.end();
                        return;
                    }
                    res.writeHead(200, { "Content-Type": "video/mp2t" });
                    res.end(
                        `ep2-seg0:key=${url.searchParams.get("ApiKey")}:hasPs=${Boolean(url.searchParams.get("PlaySessionId"))}`,
                    );
                    return;
                }
                res.writeHead(404);
                res.end();
            });
            await new Promise((resolve) => jfServer.listen(jfPort, "127.0.0.1", resolve));

            // 4. Wait for automatic auth retry to succeed
            await waitFor(async () => {
                const res = await httpRequest(`http://127.0.0.1:${webPort}/healthz`, {
                    headers: { Cookie: authCookie },
                });
                const json = JSON.parse(res.body);
                return json.jellyfinReady ? json : null;
            }, 5000);

            // 5. Verify libraries, minting, streaming, and malformed JSON guard
            const libs200 = await httpRequest(`http://127.0.0.1:${webPort}/libraries`, {
                headers: { Cookie: authCookie },
            });
            assert.equal(libs200.status, 200);
            assert.equal(JSON.parse(libs200.body)[0].name, "Movies");

            const badJson = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: "{bad-json",
            });
            assert.equal(badJson.status, 400);

            const badAudio = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: JSON.stringify({ audioStreamIndex: -1, subtitleStreamIndex: null }),
            });
            assert.equal(badAudio.status, 400);

            const badSubMethod = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: JSON.stringify({ subtitleStreamIndex: 4, subtitleMethod: "InvalidMethod" }),
            });
            assert.equal(badSubMethod.status, 400);

            const badBitrate = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: JSON.stringify({ videoBitrate: 50 }),
            });
            assert.equal(badBitrate.status, 400);

            const badResolution = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: JSON.stringify({ maxWidth: 100 }),
            });
            assert.equal(badResolution.status, 400);

            const minted = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: JSON.stringify({
                    audioStreamIndex: 2,
                    subtitleStreamIndex: 4,
                    bakeSubtitles: true,
                    videoBitrate: 7500000,
                    maxWidth: 1920,
                    maxHeight: 1080,
                }),
            });
            assert.equal(minted.status, 200);
            const { id, hlsPath } = JSON.parse(minted.body);
            assert.equal(hlsPath, `/v/${id}/master.m3u8`);

            // Stream playback (/v/*) MUST work without any WebUI session cookie!
            const video = await httpRequest(`http://127.0.0.1:${webPort}/v/${id}`);
            assert.equal(video.status, 200);
            assert.equal(video.body, "mp4-bytes-ok:audio=2:sub=4");
            assert.equal(lastM1StreamParams.videoBitrate, "7500000");
            assert.equal(lastM1StreamParams.maxWidth, "1920");
            assert.equal(lastM1StreamParams.maxHeight, "1080");
            assert.equal(lastM1StreamParams.SubtitleMethod, "Encode");
            assert.equal(lastM1StreamParams.alwaysBurnInSubtitleWhenTranscoding, "true");
            assert.equal(lastM1StreamParams.allowVideoStreamCopy, "false");
            assert.equal(lastM1StreamParams.enableAutoStreamCopy, "false");

            // 6. Verify seekable HLS flow WITHOUT WebUI cookies: master.m3u8 -> main.m3u8 -> segment 10.ts
            const masterRes = await httpRequest(`http://127.0.0.1:${webPort}${hlsPath}`);
            assert.equal(masterRes.status, 200);
            assert.equal(lastM1MasterParams.videoBitrate, "7500000");
            assert.equal(lastM1MasterParams.maxWidth, "1920");
            assert.equal(lastM1MasterParams.maxHeight, "1080");
            assert.equal(lastM1MasterParams.subtitleMethod, "Encode");
            assert.equal(lastM1MasterParams.subtitleStreamIndex, "4");
            assert.equal(lastM1MasterParams.alwaysBurnInSubtitleWhenTranscoding, "true");
            assert.equal(lastM1MasterParams.allowVideoStreamCopy, "false");
            assert.equal(lastM1MasterParams.enableAutoStreamCopy, "false");
            assert.equal(lastM1MasterParams.enableSubtitlesInManifest, "false");
            assert.equal(masterRes.body.includes("tok-1"), false, "master.m3u8 must not leak api_key");
            const variantLine = masterRes.body.split("\n").find((l) => l.startsWith("main.m3u8"));
            assert.ok(variantLine, "master.m3u8 should reference main.m3u8");
            assert.match(variantLine, /MediaSourceId=ms-m1/);
            assert.match(variantLine, /AudioStreamIndex=2/);
            assert.match(variantLine, /SubtitleStreamIndex=4/);

            // Verify non-baked (Embed) subtitles on HLS safely downgrade to Drop (omitting subtitleStreamIndex)
            // so Jellyfin never emits bare `-map 0:<subIdx>` into fMP4/TS segments (FFmpeg exit 234)
            const mintedEmbed = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: JSON.stringify({ subtitleStreamIndex: 4, bakeSubtitles: false }),
            });
            assert.equal(mintedEmbed.status, 200);
            const embedData = JSON.parse(mintedEmbed.body);
            const embedMasterRes = await httpRequest(`http://127.0.0.1:${webPort}${embedData.hlsPath}`);
            assert.equal(embedMasterRes.status, 200);
            assert.equal(lastM1MasterParams.subtitleMethod, "Drop");
            assert.equal(lastM1MasterParams.subtitleStreamIndex, undefined);
            assert.equal(lastM1MasterParams.enableSubtitlesInManifest, "false");
            assert.equal(lastM1MasterParams.allowVideoStreamCopy, "true");
            assert.equal(lastM1MasterParams.alwaysBurnInSubtitleWhenTranscoding, undefined);

            // Verify directPlay is automatically disabled when baking subtitles
            const mintedBakeDirect = await httpRequest(`http://127.0.0.1:${webPort}/i/m1`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Cookie: authCookie },
                body: JSON.stringify({ subtitleStreamIndex: 4, bakeSubtitles: true, directPlay: true }),
            });
            assert.equal(mintedBakeDirect.status, 200);
            const bakeDirectData = JSON.parse(mintedBakeDirect.body);
            const bakeDirectRes = await httpRequest(`http://127.0.0.1:${webPort}${bakeDirectData.streamPath}`);
            assert.equal(bakeDirectRes.status, 200);
            assert.equal(lastM1StreamParams.static, "false");
            assert.equal(lastM1StreamParams.mediaSourceId, "ms-m1");
            assert.ok(lastM1StreamParams.playSessionId);
            assert.ok(lastM1StreamParams.deviceId);
            assert.equal(lastM1StreamParams.SubtitleMethod, "Encode");
            assert.equal(lastM1StreamParams.alwaysBurnInSubtitleWhenTranscoding, "true");

            const mainRes = await httpRequest(`http://127.0.0.1:${webPort}/v/${id}/${variantLine}`);
            assert.equal(mainRes.status, 200);
            assert.equal(mainRes.body.includes("tok-1"), false, "main.m3u8 must not leak api_key");
            assert.match(mainRes.body, /#EXT-X-PLAYLIST-TYPE:VOD/);
            const seg10Line = mainRes.body.split("\n").find((l) => l.startsWith("hls1/main/10.ts"));
            assert.ok(seg10Line, "main.m3u8 should list seekable segment 10.ts");

            const segRes = await httpRequest(`http://127.0.0.1:${webPort}/v/${id}/${seg10Line}`);
            assert.equal(segRes.status, 200);
            assert.equal(segRes.body, "ts-segment-10:key=tok-1:ticks=600000000");

            // Invalid segment path should be rejected with 400 when IP is whitelisted/authenticated
            const badSegAuth = await httpRequest(`http://127.0.0.1:${webPort}/v/${id}/hls1/main/bad.exe`, {
                headers: { Cookie: authCookie },
            });
            assert.equal(badSegAuth.status, 400);

            // 7. Verify Direct Play MP4 preserves HTTP 206 Partial Content for Range seeking WITHOUT WebUI cookie
            const directRange = await httpRequest(`http://127.0.0.1:${webPort}/v/${id}/direct.mp4`, {
                headers: { Range: "bytes=0-3" },
            });
            assert.equal(directRange.status, 206);
            assert.equal(directRange.headers["content-range"], "bytes 0-3/12");
            assert.equal(directRange.body, "mp4!");

            // 8. Verify multi-episode Queue minting & stitched HLS playback (public under /v/q/*)
            // Also verify 24h IP whitelist allows status/API access without a Cookie header
            const queueRes = await httpRequest(`http://127.0.0.1:${webPort}/queues`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    segmentContainer: "ts",
                    items: [
                        { itemId: "m1", name: "Episode 1", audioStreamIndex: 2, subtitleStreamIndex: 4 },
                        { itemId: "m2", name: "Episode 2", audioStreamIndex: 1, subtitleStreamIndex: null },
                    ],
                }),
            });
            assert.equal(queueRes.status, 200);
            const queueData = JSON.parse(queueRes.body);
            assert.equal(queueData.items.length, 2);
            assert.match(queueData.playlistPath, /^\/v\/q\/[A-Za-z0-9_-]+\/Episode_1_Queue\.m3u8$/);

            // Legacy /v/q/:queueId/playlist.m3u8 route must remain backwards-compatible
            const legacyQueueRes = await httpRequest(
                `http://127.0.0.1:${webPort}/v/q/${queueData.id}/playlist.m3u8`,
            );
            assert.equal(legacyQueueRes.status, 200);

            const stitchedRes = await httpRequest(`http://127.0.0.1:${webPort}${queueData.playlistPath}`);
            assert.equal(stitchedRes.status, 200);
            assert.equal(stitchedRes.body.includes("tok-1"), false, "queue playlist must not leak api_key");
            assert.match(stitchedRes.body, /^#EXT-X-DISCONTINUITY$/m);
            // Constant PlaySessionId should be factored out of compacted segment URIs
            assert.equal(stitchedRes.body.includes("PlaySessionId="), false, "repeated PlaySessionId should be compacted");
            const ep2SegLine = stitchedRes.body.split("\n").find((l) => l.includes(`${queueData.items[1].proxyId}/hls1/main/0.ts`));
            assert.ok(ep2SegLine, "stitched playlist should include Episode 2 segment URI");

            // Queue status endpoint works for whitelisted IP, and returns 401 after logout
            const authStatus = await httpRequest(`http://127.0.0.1:${webPort}/queues/${queueData.id}/status`);
            assert.equal(authStatus.status, 200);
            const statusJson = JSON.parse(authStatus.body);
            assert.equal(statusJson.state, "ready");
            assert.equal(statusJson.episodeCount, 2);

            // Logout revokes session + 24h IP whitelist; WebUI/API returns 401 while /v/* stream links stay public
            const logoutRes = await httpRequest(`http://127.0.0.1:${webPort}/auth/logout`, {
                method: "POST",
                headers: { Cookie: authCookie },
            });
            assert.equal(logoutRes.status, 200);
            const statusAfterLogout = await httpRequest(`http://127.0.0.1:${webPort}/queues/${queueData.id}/status`);
            assert.equal(statusAfterLogout.status, 401);
            const badSegAfterLogout = await httpRequest(`http://127.0.0.1:${webPort}/v/${id}/hls1/main/bad.exe`);
            assert.equal(badSegAfterLogout.status, 401);

            // Gzip-encoded queue playlist delivery works cleanly when client accepts gzip
            const gzRes = await new Promise((resolve, reject) => {
                http.get(
                    `http://127.0.0.1:${webPort}${queueData.playlistPath}`,
                    { headers: { "Accept-Encoding": "gzip" } },
                    (res) => {
                        const chunks = [];
                        res.on("data", (c) => chunks.push(c));
                        res.on("end", () =>
                            resolve({
                                status: res.statusCode,
                                headers: res.headers,
                                buffer: Buffer.concat(chunks),
                            }),
                        );
                        res.on("error", reject);
                    },
                ).on("error", reject);
            });
            assert.equal(gzRes.status, 200);
            assert.equal(gzRes.headers["content-encoding"], "gzip");
            assert.equal(zlib.gunzipSync(gzRes.buffer).toString("utf8"), stitchedRes.body);

            // Resolve relative URI from /v/q/:queueId/playlist.m3u8 and fetch Episode 2 segment
            // Server must restore the factored PlaySessionId back onto the upstream Jellyfin request!
            const resolvedSegUrl = new URL(ep2SegLine, `http://127.0.0.1:${webPort}${queueData.playlistPath}`);
            const ep2SegRes = await httpRequest(resolvedSegUrl.toString());
            assert.equal(ep2SegRes.status, 200);
            assert.equal(ep2SegRes.body, "ep2-seg0:key=tok-1:hasPs=true");
        } finally {
            child.kill();
            if (jfServer) jfServer.close();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

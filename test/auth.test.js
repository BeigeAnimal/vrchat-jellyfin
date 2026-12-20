// Comprehensive WebUI authentication, lockout, and anti-bypass tests (run after `npx tsc`)
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const {
    COOKIE_NAME,
    MAX_FAILED_ATTEMPTS,
    LOCKOUT_DURATION_MS,
    WHITELIST_DURATION_MS,
    normalizeClientIp,
    normalizeExactClientIp,
    hasDangerousPathSyntax,
    isPublicStreamRequest,
    LockoutStore,
    LockoutManager,
    IpWhitelistStore,
    IpWhitelistManager,
    SessionManager,
    WebUiAuth,
} = require("../dist/webserver/auth");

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

function rawPathRequest(port, rawPath, options = {}) {
    return httpRequest({
        hostname: "127.0.0.1",
        port,
        path: rawPath,
        method: options.method || "GET",
        headers: options.headers || {},
        body: options.body,
    });
}

function extractSessionCookie(headers) {
    const setCookie = headers["set-cookie"];
    if (!setCookie) return null;
    const list = Array.isArray(setCookie) ? setCookie : [setCookie];
    for (const entry of list) {
        const pair = entry.split(";")[0];
        if (pair.startsWith(`${COOKIE_NAME}=`)) {
            return pair;
        }
    }
    return null;
}

describe("WebUI Auth helpers & anti-bypass rules", () => {
    it("normalizes IPv4, IPv4-mapped IPv6, and IPv6 /64 prefixes to prevent IP rotation bypasses", () => {
        assert.equal(normalizeClientIp("192.168.1.42"), "192.168.1.42");
        assert.equal(normalizeClientIp("::ffff:192.168.1.42"), "192.168.1.42");
        assert.equal(normalizeClientIp("::FFFF:c0a8:012a"), "192.168.1.42");
        assert.equal(normalizeClientIp("::1"), "::1");
        assert.equal(
            normalizeClientIp("2001:db8:abcd:0012::1"),
            normalizeClientIp("2001:db8:abcd:12:ffff:eeee:dddd:cccc"),
        );
        // Exact whitelist IP normalization collapses IPv4-mapped IPv6 but keeps distinct IPv6 hosts separate
        assert.equal(normalizeExactClientIp("::ffff:192.168.1.42"), "192.168.1.42");
        assert.notEqual(
            normalizeExactClientIp("2001:db8:abcd:0012::1"),
            normalizeExactClientIp("2001:db8:abcd:12:ffff:eeee:dddd:cccc"),
        );
        assert.equal(normalizeClientIp("[fe80::1%eth0]"), "ipv6:fe80:0000:0000:0000::/64");
        assert.equal(normalizeClientIp(undefined), "unknown");
    });

    it("rejects path traversal, encoding tricks, case tricks, and non-stream routes", () => {
        const validId = "AbCdEfGhIjKlMnOpQrStUvWx12345678";

        // Valid stream links MUST be allowed on GET and HEAD
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}`), true);
        assert.equal(isPublicStreamRequest("HEAD", `/v/${validId}`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/direct.mp4`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/master.m3u8`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/main.m3u8`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/hls1/main/-1.mp4`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/hls1/main/363.ts`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/q/${validId}/playlist.m3u8`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/Black_Lagoon-E01.m3u8`), true);
        assert.equal(isPublicStreamRequest("HEAD", `/v/${validId}/Black_Lagoon-E01.m3u8`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/Backrooms.mp4`), true);
        assert.equal(isPublicStreamRequest("GET", `/v/q/${validId}/Black_Lagoon_Season_1.m3u8`), true);

        // Method tampering on valid stream paths MUST be rejected
        assert.equal(isPublicStreamRequest("POST", `/v/${validId}`), false);
        assert.equal(isPublicStreamRequest("DELETE", `/v/${validId}/master.m3u8`), false);
        assert.equal(isPublicStreamRequest("POST", `/v/${validId}/Black_Lagoon-E01.m3u8`), false);
        assert.equal(isPublicStreamRequest("PUT", `/v/${validId}`), false);

        // Case tricks, short IDs, non-stream paths, and traversals MUST be rejected
        assert.equal(isPublicStreamRequest("GET", `/V/${validId}`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/short`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/bad.exe`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/-bad.m3u8`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/hls1/main/bad.exe`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/${validId}/../../libraries`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/../libraries`), false);
        assert.equal(isPublicStreamRequest("GET", `/v/%2e%2e/libraries`), false);
        assert.equal(isPublicStreamRequest("GET", `//v/${validId}`), false);

        // Dangerous syntax checks
        assert.equal(hasDangerousPathSyntax("/v/../libraries"), true);
        assert.equal(hasDangerousPathSyntax("/v/%2e%2e/libraries"), true);
        assert.equal(hasDangerousPathSyntax("/v/%2flibraries"), true);
        assert.equal(hasDangerousPathSyntax("/v/%5clibraries"), true);
        assert.equal(hasDangerousPathSyntax("/v\\libraries"), true);
        assert.equal(hasDangerousPathSyntax("//libraries"), true);
        assert.equal(hasDangerousPathSyntax("/libraries%00"), true);
        assert.equal(hasDangerousPathSyntax("/libraries"), false);
    });

    it("enforces exact 5-attempt / 10-minute lockout, persists across restarts, and trips global breaker", () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-lockout-"));
        const storePath = path.join(tmpDir, "auth-lockouts.json");
        let now = 1_700_000_000_000;

        try {
            const manager1 = new LockoutManager({
                store: new LockoutStore(storePath),
                now: () => now,
            });
            assert.equal(manager1.maxAttempts, MAX_FAILED_ATTEMPTS);
            assert.equal(manager1.lockoutDurationMs, LOCKOUT_DURATION_MS);

            // Attempts 1..4 fail without locking yet
            for (let i = 1; i <= 4; i++) {
                const st = manager1.recordFailure("10.0.0.5");
                assert.equal(st.locked, false);
                assert.equal(st.remainingAttempts, 5 - i);
            }

            // 5th failure locks for exactly 10 minutes
            const lockedStatus = manager1.recordFailure("10.0.0.5");
            assert.equal(lockedStatus.locked, true);
            assert.equal(lockedStatus.retryAfterMs, 10 * 60 * 1000);
            assert.equal(lockedStatus.retryAfterSeconds, 600);

            // Simulate container restart by creating a brand-new LockoutManager from disk
            const manager2 = new LockoutManager({
                store: new LockoutStore(storePath),
                now: () => now,
            });
            now += 9 * 60 * 1000 + 59 * 1000; // 9m 59s later -> STILL locked
            const stillLocked = manager2.getStatus("10.0.0.5");
            assert.equal(stillLocked.locked, true);
            assert.equal(stillLocked.retryAfterSeconds, 1);

            // 1 second later (10m 00s elapsed) -> unlocked with full 5 attempts
            now += 1000;
            const unlocked = manager2.getStatus("10.0.0.5");
            assert.equal(unlocked.locked, false);
            assert.equal(unlocked.remainingAttempts, 5);

            // Global distributed brute-force circuit breaker (25 failures across different IPs)
            for (let i = 0; i < 25; i++) {
                manager2.recordFailure(`203.0.113.${i + 1}`);
            }
            const globalLocked = manager2.getStatus("198.51.100.99");
            assert.equal(globalLocked.locked, true);
            assert.equal(globalLocked.scope, "global");
            assert.equal(globalLocked.retryAfterSeconds, 600);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it("manages sessions with expiry and instant revocation", () => {
        let now = 1_700_000_000_000;
        const sessions = new SessionManager(60_000, () => now);

        const tok = sessions.create();
        assert.ok(tok.length >= 40);
        assert.equal(sessions.isValid(tok), true);
        assert.equal(sessions.isValid("forged-token-00000000000000000000000000000000"), false);

        sessions.revoke(tok);
        assert.equal(sessions.isValid(tok), false);

        const tok2 = sessions.create();
        now += 60_000;
        assert.equal(sessions.isValid(tok2), false);
    });

    it("whitelists an IP for 24 hours, persists across restarts, and invalidates on password change", () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-wl-"));
        const wlPath = path.join(tmpDir, "auth-whitelist.json");
        let now = 1_700_000_000_000;

        try {
            const wl1 = new IpWhitelistManager("fp-pass-1", {
                store: new IpWhitelistStore(wlPath),
                now: () => now,
            });
            assert.equal(wl1.ttlMs, WHITELIST_DURATION_MS);
            assert.equal(wl1.whitelist("unknown"), null);
            assert.equal(wl1.isWhitelisted("unknown"), false);

            wl1.whitelist("192.168.0.55");
            assert.equal(wl1.isWhitelisted("192.168.0.55"), true);
            assert.equal(wl1.isWhitelisted("192.168.0.99"), false);

            // Reload with same password fingerprint -> still whitelisted at 23h59m59s
            now += 24 * 60 * 60 * 1000 - 1000;
            const wl2 = new IpWhitelistManager("fp-pass-1", {
                store: new IpWhitelistStore(wlPath),
                now: () => now,
            });
            assert.equal(wl2.isWhitelisted("192.168.0.55"), true);

            // Reload with DIFFERENT password fingerprint -> immediately invalidated!
            const wlNewPass = new IpWhitelistManager("fp-pass-2", {
                store: new IpWhitelistStore(wlPath),
                now: () => now,
            });
            assert.equal(wlNewPass.isWhitelisted("192.168.0.55"), false);

            // Advance final 1 second (24h elapsed) -> expires cleanly
            now += 1000;
            assert.equal(wl2.isWhitelisted("192.168.0.55"), false);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe("WebUiAuth Express middleware security", () => {
    it("blocks all non-stream routes, enforces 5-strike 10-min lockout without bypasses, and leaves /v/* open", async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vj-auth-http-"));
        const storePath = path.join(tmpDir, "auth-lockouts.json");
        const wlPath = path.join(tmpDir, "auth-whitelist.json");
        let now = 1_700_000_000_000;

        const auth = new WebUiAuth({
            password: "CorrectHorseBatteryStaple!",
            trustProxy: false,
            lockoutOptions: {
                store: new LockoutStore(storePath),
                now: () => now,
            },
            whitelistOptions: {
                store: new IpWhitelistStore(wlPath),
                now: () => now,
            },
            now: () => now,
        });

        const app = express();
        app.disable("x-powered-by");
        app.set("case sensitive routing", true);
        app.use(auth.middleware);
        app.use(express.json());

        app.get("/", (_req, res) => res.send("APP-SHELL"));
        app.get("/healthz", (_req, res) => res.json({ ok: true }));
        app.get("/libraries", (_req, res) => res.json([{ id: "lib-1" }]));
        app.get("/assets/index.js", (_req, res) => res.send("console.log('app')"));
        app.get("/img/123", (_req, res) => res.send("IMG-BYTES"));
        app.post("/i/m1", (_req, res) => res.json({ minted: true }));
        app.get("/v/:id/master.m3u8", (req, res) => res.send(`HLS-${req.params.id}`));
        app.get("/v/q/:queueId/playlist.m3u8", (req, res) => res.send(`QUEUE-${req.params.queueId}`));

        const server = http.createServer(app);
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const port = server.address().port;
        const base = `http://127.0.0.1:${port}`;
        const validStreamId = "AbCdEfGhIjKlMnOpQrStUvWx12345678";

        try {
            // 1. All non-stream routes MUST be blocked when unauthenticated
            for (const p of [
                "/libraries",
                "/healthz",
                "/assets/index.js",
                "/img/123",
                "/",
                "/v/short",
                `/V/${validStreamId}/master.m3u8`,
            ]) {
                const res = await httpRequest(`${base}${p}`);
                assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${p}, got ${res.status}`);
            }

            // Browser HTML navigation on API/asset paths MUST STILL return 401 (never redirect or leak)
            const htmlApi = await httpRequest(`${base}/libraries`, {
                headers: { Accept: "text/html,application/xhtml+xml" },
            });
            assert.equal(htmlApi.status, 401);

            // Browser HTML navigation on / and /collections redirects cleanly to /login
            const htmlHome = await httpRequest(`${base}/`, {
                headers: { Accept: "text/html,application/xhtml+xml" },
            });
            assert.equal(htmlHome.status, 302);
            assert.equal(htmlHome.headers.location, "/login");

            const htmlCollections = await httpRequest(`${base}/collections`, {
                headers: { Accept: "text/html,application/xhtml+xml" },
            });
            assert.equal(htmlCollections.status, 302);
            assert.equal(htmlCollections.headers.location, "/login");

            const unauthCollectionsApi = await httpRequest(`${base}/api/collections`);
            assert.equal(unauthCollectionsApi.status, 401);

            // Traversal / smuggling attempts sent literally over the wire (like `curl --path-as-is`) MUST be rejected with 400
            for (const bad of ["/v/../libraries", "/v/%2e%2e/libraries", "//libraries", "/v/%2f/libraries"]) {
                const res = await rawPathRequest(port, bad);
                assert.equal(res.status, 400, `Expected 400 for dangerous path ${bad}, got ${res.status}`);
            }

            // Mutating unauthenticated stream route MUST be blocked
            const postStream = await httpRequest(`${base}/v/${validStreamId}/master.m3u8`, { method: "POST" });
            assert.equal(postStream.status, 401);

            // Public stream links MUST work with zero cookies / zero password
            const streamRes = await httpRequest(`${base}/v/${validStreamId}/master.m3u8`);
            assert.equal(streamRes.status, 200);
            assert.equal(streamRes.body, `HLS-${validStreamId}`);

            const queueRes = await httpRequest(`${base}/v/q/${validStreamId}/playlist.m3u8`);
            assert.equal(queueRes.status, 200);
            assert.equal(queueRes.body, `QUEUE-${validStreamId}`);

            // GET /login returns standalone HTML page with strict security headers
            const loginPage = await httpRequest(`${base}/login`);
            assert.equal(loginPage.status, 200);
            assert.match(loginPage.headers["content-type"], /text\/html/);
            assert.equal(loginPage.headers["x-frame-options"], "DENY");
            assert.equal(loginPage.headers["cache-control"], "no-store");
            assert.ok(loginPage.headers["content-security-policy"]);

            // Cross-origin CSRF on /auth/login MUST be blocked with 403
            const csrfLogin = await httpRequest(`${base}/auth/login`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Origin: "https://evil.example",
                },
                body: JSON.stringify({ password: "CorrectHorseBatteryStaple!" }),
            });
            assert.equal(csrfLogin.status, 403);

            // 2. Five wrong attempts (with spoofed X-Forwarded-For / X-Real-IP headers AND non-string payload!)
            for (let i = 1; i <= 4; i++) {
                const payload =
                    i === 3
                        ? JSON.stringify({ password: { $ne: "" } }) // type-coercion attack counts as failure
                        : JSON.stringify({ password: `wrong-${i}` });
                const res = await httpRequest(`${base}/auth/login`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Forwarded-For": `198.51.100.${i}`,
                        "X-Real-IP": `203.0.113.${i}`,
                    },
                    body: payload,
                });
                assert.equal(res.status, 401);
                const data = JSON.parse(res.body);
                assert.equal(data.remainingAttempts, 5 - i);
            }

            // 5th wrong attempt triggers 10-minute lockout immediately (429 + Retry-After: 600)
            const fifth = await httpRequest(`${base}/auth/login`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Forwarded-For": "198.51.100.99",
                },
                body: JSON.stringify({ password: "wrong-5" }),
            });
            assert.equal(fifth.status, 429);
            assert.equal(fifth.headers["retry-after"], "600");
            assert.equal(JSON.parse(fifth.body).locked, true);

            // Even the CORRECT password + spoofed headers MUST be rejected during the 10-minute lockout!
            const correctWhileLocked = await httpRequest(`${base}/auth/login`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Forwarded-For": "1.2.3.4",
                    "CF-Connecting-IP": "5.6.7.8",
                },
                body: JSON.stringify({ password: "CorrectHorseBatteryStaple!" }),
            });
            assert.equal(correctWhileLocked.status, 429);
            assert.equal(extractSessionCookie(correctWhileLocked.headers), null);

            // Stream links MUST STILL work even while the client's IP is locked out from WebUI!
            const streamWhileLocked = await httpRequest(`${base}/v/${validStreamId}/master.m3u8`);
            assert.equal(streamWhileLocked.status, 200);

            // 3. Advance clock 9m59s -> STILL locked
            now += 9 * 60 * 1000 + 59 * 1000;
            const stillLocked = await httpRequest(`${base}/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password: "CorrectHorseBatteryStaple!" }),
            });
            assert.equal(stillLocked.status, 429);

            // 4. Advance final 1 second (10m 00s total) -> correct password succeeds!
            now += 1000;
            const loginOk = await httpRequest(`${base}/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password: "CorrectHorseBatteryStaple!" }),
            });
            assert.equal(loginOk.status, 200);
            const rawSetCookie = Array.isArray(loginOk.headers["set-cookie"])
                ? loginOk.headers["set-cookie"][0]
                : loginOk.headers["set-cookie"];
            assert.match(rawSetCookie, /HttpOnly/i);
            assert.match(rawSetCookie, /SameSite=Strict/i);
            const cookie = extractSessionCookie(loginOk.headers);
            assert.ok(cookie);

            // Authenticated session accesses /, /libraries, /assets/index.js, /healthz, POST /i/m1
            const libsOk = await httpRequest(`${base}/libraries`, { headers: { Cookie: cookie } });
            assert.equal(libsOk.status, 200);
            assert.equal(libsOk.headers["cross-origin-resource-policy"], "same-origin");

            // 24-hour IP whitelist: accessing /libraries and /assets/index.js WITHOUT any Cookie header succeeds!
            const libsWhitelistedNoCookie = await httpRequest(`${base}/libraries`);
            assert.equal(libsWhitelistedNoCookie.status, 200);
            const loginWhileWhitelisted = await httpRequest(`${base}/login`);
            assert.equal(loginWhileWhitelisted.status, 302);
            assert.equal(loginWhileWhitelisted.headers.location, "/");

            const assetOk = await httpRequest(`${base}/assets/index.js`, { headers: { Cookie: cookie } });
            assert.equal(assetOk.status, 200);
            assert.equal(assetOk.headers["cache-control"], "private, no-cache");

            // Authenticated cross-origin CSRF POST MUST STILL be blocked with 403 (even when IP is whitelisted)
            const csrfMint = await httpRequest(`${base}/i/m1`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Origin: "https://attacker.invalid",
                },
                body: JSON.stringify({}),
            });
            assert.equal(csrfMint.status, 403);

            // Same-origin authenticated POST succeeds
            const mintOk = await httpRequest(`${base}/i/m1`, {
                method: "POST",
                headers: {
                    Cookie: cookie,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({}),
            });
            assert.equal(mintOk.status, 200);

            // 5. Logout immediately revokes BOTH session cookie AND 24-hour IP whitelist
            const logoutRes = await httpRequest(`${base}/auth/logout`, {
                method: "POST",
                headers: { Cookie: cookie },
            });
            assert.equal(logoutRes.status, 200);

            const afterLogout = await httpRequest(`${base}/libraries`, { headers: { Cookie: cookie } });
            assert.equal(afterLogout.status, 401);
            const afterLogoutNoCookie = await httpRequest(`${base}/libraries`);
            assert.equal(afterLogoutNoCookie.status, 401);

            // 5b. Re-login and verify 24-hour IP whitelist expires cleanly after 24h
            const relogin = await httpRequest(`${base}/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password: "CorrectHorseBatteryStaple!" }),
            });
            assert.equal(relogin.status, 200);
            now += 24 * 60 * 60 * 1000 - 1000; // 23h 59m 59s -> still whitelisted
            assert.equal((await httpRequest(`${base}/libraries`)).status, 200);
            now += 1000; // 24h 00m 00s -> expired!
            assert.equal((await httpRequest(`${base}/libraries`)).status, 401);

            // 6. Parallel concurrent burst cannot bypass the 5-attempt cap
            const burstResponses = await Promise.all(
                Array.from({ length: 12 }, (_, idx) =>
                    httpRequest(`${base}/auth/login`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ password: `burst-${idx}` }),
                    }),
                ),
            );
            const okCount = burstResponses.filter((r) => r.status === 200).length;
            const unauthCount = burstResponses.filter((r) => r.status === 401).length;
            const tooManyCount = burstResponses.filter((r) => r.status === 429).length;
            assert.equal(okCount, 0);
            assert.ok(unauthCount <= 4, `Expected at most 4 non-locked 401 responses, got ${unauthCount}`);
            assert.ok(tooManyCount >= 8, `Expected concurrent burst to be throttled with 429, got ${tooManyCount}`);
        } finally {
            server.close();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

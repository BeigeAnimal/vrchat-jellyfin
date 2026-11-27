// Stream proxy resilience tests (run after `npx tsc`)
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Readable } = require("node:stream");
const express = require("express");

const { pipeUpstreamResponse, isAbortOrDisconnectError } = require("../dist/webserver/streamProxy");

function startServer(app) {
    return new Promise((resolve) => {
        const server = http.createServer(app);
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({ server, port: addr.port });
        });
    });
}

describe("streamProxy resilience", () => {
    it("identifies expected client disconnect and abort errors", () => {
        assert.equal(isAbortOrDisconnectError({ name: "AbortError" }), true);
        assert.equal(isAbortOrDisconnectError({ code: "ERR_STREAM_PREMATURE_CLOSE" }), true);
        assert.equal(isAbortOrDisconnectError({ code: "ECONNRESET" }), true);
        assert.equal(isAbortOrDisconnectError(new Error("boom")), false);
    });

    it("pipes a normal upstream stream to completion", async () => {
        const app = express();
        app.get("/ok", async (req, res) => {
            const ac = new AbortController();
            const upstream = Readable.from(["chunk-1-", "chunk-2"]);
            res.setHeader("Content-Type", "video/mp4");
            await pipeUpstreamResponse(req, res, upstream, ac, "/ok");
        });

        const { server, port } = await startServer(app);
        try {
            const body = await new Promise((resolve, reject) => {
                http.get(`http://127.0.0.1:${port}/ok`, (res) => {
                    let data = "";
                    res.on("data", (c) => (data += c));
                    res.on("end", () => resolve({ status: res.statusCode, data }));
                    res.on("error", reject);
                }).on("error", reject);
            });
            assert.equal(body.status, 200);
            assert.equal(body.data, "chunk-1-chunk-2");
        } finally {
            server.close();
        }
    });

    it("survives an upstream stream error mid-transfer without crashing Node", async () => {
        const app = express();
        let completed = false;

        app.get("/upstream-error", async (req, res) => {
            const ac = new AbortController();
            let sent = false;
            const upstream = new Readable({
                read() {
                    if (!sent) {
                        sent = true;
                        this.push("partial-video-bytes");
                    } else {
                        this.destroy(new Error("Simulated Jellyfin/Arc A380 transcode failure"));
                    }
                },
            });
            res.setHeader("Content-Type", "video/mp4");
            await pipeUpstreamResponse(req, res, upstream, ac, "/upstream-error");
            completed = true;
        });

        const { server, port } = await startServer(app);
        try {
            await new Promise((resolve) => {
                const req = http.get(`http://127.0.0.1:${port}/upstream-error`, (res) => {
                    res.on("data", () => {});
                    res.on("end", resolve);
                    res.on("error", resolve);
                    res.on("close", resolve);
                });
                req.on("error", resolve);
            });
            // Allow pipeline callback to settle
            await new Promise((r) => setTimeout(r, 50));
            assert.equal(completed, true);
        } finally {
            server.close();
        }
    });

    it("aborts upstream controller and destroys stream when client disconnects early", async () => {
        const app = express();
        let upstreamAborted = false;
        let upstreamDestroyed = false;

        let loggedError = false;
        const origConsoleError = console.error;
        console.error = (...args) => {
            loggedError = true;
            origConsoleError(...args);
        };

        app.get("/slow", async (req, res) => {
            const ac = new AbortController();
            const timer = setInterval(() => {
                if (!upstream.destroyed) {
                    upstream.push("frame-data-");
                }
            }, 25);

            const upstream = new Readable({
                read() {},
                destroy(err, cb) {
                    clearInterval(timer);
                    upstreamDestroyed = true;
                    cb(err);
                },
            });

            // Simulate node-fetch emitting AbortError synchronously on abort
            ac.signal.addEventListener("abort", () => {
                upstreamAborted = true;
                const abortErr = Object.assign(new Error("The user aborted a request."), {
                    name: "AbortError",
                    type: "aborted",
                });
                upstream.destroy(abortErr);
            });

            res.setHeader("Content-Type", "video/mp4");
            await pipeUpstreamResponse(req, res, upstream, ac, "/slow");
            clearInterval(timer);
        });

        const { server, port } = await startServer(app);
        try {
            await new Promise((resolve) => {
                const clientReq = http.get(`http://127.0.0.1:${port}/slow`, (res) => {
                    res.once("data", () => {
                        // Simulate VRChat client closing the stream abruptly on seek
                        clientReq.destroy();
                        resolve();
                    });
                });
                clientReq.on("error", () => resolve());
            });

            await new Promise((r) => setTimeout(r, 100));
            assert.equal(upstreamAborted, true, "AbortController should abort when client disconnects");
            assert.equal(upstreamDestroyed, true, "Upstream stream should be destroyed on disconnect");
            assert.equal(loggedError, false, "Client seek AbortError should not log as an upstream error");
        } finally {
            console.error = origConsoleError;
            server.close();
        }
    });
});

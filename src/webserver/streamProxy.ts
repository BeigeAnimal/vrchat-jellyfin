// src/webserver/streamProxy.ts

import type express from "express";
import { pipeline, Readable } from "stream";

const CLIENT_DISCONNECT_CODES = new Set([
    "ERR_STREAM_PREMATURE_CLOSE",
    "ECONNRESET",
    "EPIPE",
    "ABORT_ERR",
]);

export function isAbortOrDisconnectError(err: unknown): boolean {
    if (!err || typeof err !== "object") {
        return false;
    }
    const e = err as { name?: string; code?: string };
    if (e.name === "AbortError") {
        return true;
    }
    if (e.code && CLIENT_DISCONNECT_CODES.has(e.code)) {
        return true;
    }
    return false;
}

/**
 * Safely pipes an upstream Node readable stream into an Express response:
 * - Catches stream errors on both sides so Node never crashes on upstream drops.
 * - Aborts the upstream fetch & destroys the upstream stream when the client disconnects,
 *   preventing orphaned Jellyfin transcode jobs (e.g. on an Arc A380).
 */
export function pipeUpstreamResponse(
    req: express.Request,
    res: express.Response,
    upstreamBody: NodeJS.ReadableStream,
    abortController: AbortController,
    label: string,
): Promise<void> {
    return new Promise((resolve) => {
        let settled = false;
        let upstreamErrored = false;
        let clientDisconnected = false;

        const onUpstreamError = (err: unknown) => {
            if (!clientDisconnected && !abortController.signal.aborted && !isAbortOrDisconnectError(err)) {
                upstreamErrored = true;
            }
        };

        const destroyUpstream = () => {
            if (!abortController.signal.aborted) {
                abortController.abort();
            }
            const readable = upstreamBody as Readable;
            if (typeof readable.destroy === "function" && !readable.destroyed) {
                readable.destroy();
            }
        };

        const onClientClose = () => {
            if (!res.writableEnded && !upstreamErrored) {
                clientDisconnected = true;
                destroyUpstream();
            }
        };

        const finish = () => {
            if (settled) return;
            settled = true;
            res.off("close", onClientClose);
            upstreamBody.off("error", onUpstreamError);
            resolve();
        };

        upstreamBody.on("error", onUpstreamError);

        // `res.on("close")` fires reliably in Node 16+ when the underlying socket
        // closes (both normal completion and premature client disconnect).
        res.on("close", onClientClose);

        // If the client already disconnected before piping started, abort immediately.
        if (req.destroyed || res.destroyed) {
            clientDisconnected = true;
            destroyUpstream();
            finish();
            return;
        }

        pipeline(upstreamBody, res, (err) => {
            if (err) {
                if (!upstreamErrored && (clientDisconnected || isAbortOrDisconnectError(err))) {
                    console.log(`${label}: stream closed by client`);
                } else {
                    console.error(`${label}: upstream stream error:`, err);
                    if (!res.headersSent) {
                        res.removeHeader("content-length");
                        res.removeHeader("content-encoding");
                        res.type("text/plain").status(502).send("Upstream stream interrupted.");
                    } else if (!res.writableEnded) {
                        res.destroy();
                    }
                }
            }
            finish();
        });
    });
}

// src/jellyfin/httpFetch.ts
// Lightweight native Node http/https fetch wrapper that returns a real Node Readable
// (`IncomingMessage`) body with Keep-Alive pooling and AbortSignal support — avoiding
// legacy `node-fetch@2` -> `whatwg-url@5` -> `tr46` -> deprecated `punycode` (DEP0040).

import http from "http";
import https from "https";

export interface HttpFetchHeaders {
    get(name: string): string | null;
    entries(): IterableIterator<[string, string]>;
}

export interface HttpFetchResponse {
    ok: boolean;
    status: number;
    statusText: string;
    headers: HttpFetchHeaders;
    body: http.IncomingMessage;
    text(): Promise<string>;
    json(): Promise<any>;
    buffer(): Promise<Buffer>;
}

export interface HttpFetchOptions {
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    agent?: http.Agent | https.Agent | ((parsedUrl: URL) => http.Agent | https.Agent);
    maxRedirects?: number;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function makeAbortError(): Error {
    const err = new Error("The operation was aborted.");
    err.name = "AbortError";
    return err;
}

function wrapHeaders(raw: http.IncomingHttpHeaders): HttpFetchHeaders {
    const normalized = new Map<string, string>();
    for (const [key, value] of Object.entries(raw)) {
        if (value === undefined) continue;
        normalized.set(key.toLowerCase(), Array.isArray(value) ? value.join(", ") : value);
    }
    return {
        get(name: string): string | null {
            return normalized.get(name.toLowerCase()) ?? null;
        },
        entries(): IterableIterator<[string, string]> {
            return normalized.entries();
        },
    };
}

function readStreamToBuffer(stream: http.IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        stream.on("end", () => resolve(Buffer.concat(chunks)));
        stream.on("error", reject);
    });
}

export function httpFetch(
    input: string | URL,
    options: HttpFetchOptions = {},
): Promise<HttpFetchResponse> {
    const maxRedirects = options.maxRedirects ?? 5;

    const execute = (
        targetUrl: URL,
        method: string,
        headers: Record<string, string>,
        redirectsLeft: number,
    ): Promise<HttpFetchResponse> => {
        if (options.signal?.aborted) {
            return Promise.reject(makeAbortError());
        }

        const isHttps = targetUrl.protocol === "https:";
        const transport = isHttps ? https : http;
        const resolvedAgent =
            typeof options.agent === "function" ? options.agent(targetUrl) : options.agent;

        return new Promise<HttpFetchResponse>((resolve, reject) => {
            const req = transport.request(
                targetUrl,
                {
                    method,
                    headers,
                    agent: resolvedAgent,
                    signal: options.signal,
                },
                (res) => {
                    const status = res.statusCode ?? 0;
                    const location = res.headers.location;

                    if (REDIRECT_STATUSES.has(status) && location && redirectsLeft > 0) {
                        res.resume();
                        try {
                            const nextUrl = new URL(location, targetUrl);
                            const nextMethod = status === 303 ? "GET" : method;
                            const nextHeaders = { ...headers };
                            if (nextUrl.origin !== targetUrl.origin) {
                                for (const k of Object.keys(nextHeaders)) {
                                    if (k.toLowerCase() === "authorization") {
                                        delete nextHeaders[k];
                                    }
                                }
                            }
                            execute(nextUrl, nextMethod, nextHeaders, redirectsLeft - 1).then(resolve, reject);
                        } catch (err) {
                            reject(err);
                        }
                        return;
                    }

                    let bodyPromise: Promise<Buffer> | null = null;
                    const readBuffer = () => {
                        if (!bodyPromise) {
                            bodyPromise = readStreamToBuffer(res);
                        }
                        return bodyPromise;
                    };

                    resolve({
                        ok: status >= 200 && status < 300,
                        status,
                        statusText: res.statusMessage ?? "",
                        headers: wrapHeaders(res.headers),
                        body: res,
                        buffer: readBuffer,
                        text: async () => (await readBuffer()).toString("utf8"),
                        json: async () => JSON.parse((await readBuffer()).toString("utf8")),
                    });
                },
            );

            req.on("error", (err: NodeJS.ErrnoException) => {
                if (options.signal?.aborted || err.code === "ABORT_ERR") {
                    reject(makeAbortError());
                } else {
                    reject(err);
                }
            });

            req.end();
        });
    };

    const parsed = input instanceof URL ? input : new URL(input);
    return execute(parsed, (options.method || "GET").toUpperCase(), options.headers || {}, maxRedirects);
}

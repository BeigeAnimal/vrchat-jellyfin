import JellyfinClient from "./client";

function requireEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) {
        console.error(
            `Missing required environment variable: ${name}. ` +
            `Set JELLYFIN_HOST, JELLYFIN_USERNAME, and JELLYFIN_PASSWORD in your container settings or .env file.`,
        );
        process.exit(1);
    }
    return value;
}

const host = requireEnv("JELLYFIN_HOST");
const username = requireEnv("JELLYFIN_USERNAME");
const password = requireEnv("JELLYFIN_PASSWORD");

try {
    const parsed = new URL(host);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Unsupported protocol "${parsed.protocol}"`);
    }
} catch (err) {
    console.error(
        `Invalid JELLYFIN_HOST "${host}": must be a valid http:// or https:// URL (e.g. http://192.168.1.100:8096).`,
        err instanceof Error ? err.message : err,
    );
    process.exit(1);
}

export const client = new JellyfinClient(host, username, password);

// Authentication is handled with retry in webserver startup so port 4000 binds immediately.
console.log(`Jellyfin client initialized for ${client.serverUrl} - authentication will be handled by webserver`);

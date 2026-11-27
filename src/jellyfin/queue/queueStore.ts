// src/jellyfin/queue/queueStore.ts

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "fs";
import { dirname, join } from "path";

export interface QueuedStreamEntry {
    proxyId: string;
    itemId: string;
    name: string;
    subtitle?: string;
}

export interface PersistedQueue {
    id: string;
    name?: string;
    createdAt: string;
    items: QueuedStreamEntry[];
}

export default class QueueStore {
    constructor(public readonly filePath: string) {}

    static fromEnv(): QueueStore {
        if (process.env.QUEUE_STORE_PATH) {
            return new QueueStore(process.env.QUEUE_STORE_PATH);
        }
        const proxyPath = process.env.PROXY_STORE_PATH || "./data/proxies.json";
        return new QueueStore(join(dirname(proxyPath), "queues.json"));
    }

    load(): PersistedQueue[] {
        if (!existsSync(this.filePath)) {
            return [];
        }
        try {
            const raw = readFileSync(this.filePath, "utf8");
            const parsed = JSON.parse(raw) as unknown;
            if (!Array.isArray(parsed)) {
                console.error("Queue store is not an array; starting empty:", this.filePath);
                return [];
            }
            return parsed as PersistedQueue[];
        } catch (err) {
            console.error("Failed to load queue store; starting empty:", err);
            return [];
        }
    }

    save(entries: PersistedQueue[]): void {
        const dir = dirname(this.filePath);
        mkdirSync(dir, { recursive: true });
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(entries, null, 0), "utf8");
        renameSync(tmp, this.filePath);
    }
}

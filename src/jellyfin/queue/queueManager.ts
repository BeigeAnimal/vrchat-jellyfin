// src/jellyfin/queue/queueManager.ts

import { randomBytes } from "crypto";
import ProxyManager from "../proxy/proxyManager";
import QueueStore, { PersistedQueue, QueuedStreamEntry } from "./queueStore";

const QUEUE_ID_BYTES = 24;

export interface StreamQueue {
    id: string;
    name?: string;
    createdAt: Date;
    items: QueuedStreamEntry[];
}

export default class QueueManager {
    public static queues: Map<string, StreamQueue> = new Map();
    private static store: QueueStore | null = null;
    private static cleanTimer: NodeJS.Timeout | null = null;

    public static init(store?: QueueStore) {
        QueueManager.store = store ?? QueueStore.fromEnv();
        QueueManager.queues = new Map();

        for (const entry of QueueManager.store.load()) {
            const queue = QueueManager.fromPersisted(entry);
            if (queue && !QueueManager.isExpired(queue)) {
                QueueManager.queues.set(queue.id, queue);
            }
        }

        if (QueueManager.cleanTimer) {
            clearInterval(QueueManager.cleanTimer);
        }
        QueueManager.cleanTimer = setInterval(QueueManager.cleanQueues, 1000 * 60 * 60);
        QueueManager.cleanTimer.unref?.();

        QueueManager.persist();
        console.log(`QueueManager loaded ${QueueManager.queues.size} active queue(s)`);
    }

    public static createQueue(items: QueuedStreamEntry[], name?: string): StreamQueue {
        const queue: StreamQueue = {
            id: randomBytes(QUEUE_ID_BYTES).toString("base64url"),
            name: name?.trim() || undefined,
            createdAt: new Date(),
            items,
        };
        QueueManager.queues.set(queue.id, queue);
        QueueManager.persist();
        return queue;
    }

    public static getQueue(id: string): StreamQueue | undefined {
        const queue = QueueManager.queues.get(id);
        if (!queue) return undefined;
        if (QueueManager.isExpired(queue)) {
            QueueManager.deleteQueue(id);
            return undefined;
        }
        return queue;
    }

    public static deleteQueue(id: string): boolean {
        const deleted = QueueManager.queues.delete(id);
        if (deleted) {
            QueueManager.persist();
        }
        return deleted;
    }

    public static cleanQueues() {
        let removed = 0;
        QueueManager.queues.forEach((queue) => {
            if (QueueManager.isExpired(queue)) {
                QueueManager.queues.delete(queue.id);
                removed++;
            }
        });
        if (removed > 0) {
            QueueManager.persist();
        }
    }

    public static isExpired(queue: StreamQueue, now: Date = new Date()): boolean {
        return now.getTime() - queue.createdAt.getTime() > ProxyManager.PROXY_TIMEOUT;
    }

    private static persist() {
        if (!QueueManager.store) return;
        const entries: PersistedQueue[] = Array.from(QueueManager.queues.values()).map((q) => ({
            id: q.id,
            name: q.name,
            createdAt: q.createdAt.toISOString(),
            items: q.items,
        }));
        try {
            QueueManager.store.save(entries);
        } catch (err) {
            console.error("Failed to persist queue store:", err);
        }
    }

    private static fromPersisted(entry: PersistedQueue): StreamQueue | null {
        if (!entry?.id || !entry?.createdAt || !Array.isArray(entry.items)) {
            return null;
        }
        const createdAt = new Date(entry.createdAt);
        if (Number.isNaN(createdAt.getTime())) {
            return null;
        }
        return {
            id: entry.id,
            name: entry.name,
            createdAt,
            items: entry.items,
        };
    }
}

export interface RateLimitHit {
  count: number;
  resetAt: number;
}

export interface RateLimitStore {
  hit(key: string, windowMs: number, now: number): Promise<RateLimitHit>;
  prune?(now: number): number | void | Promise<void>;
}

export interface RedisRateLimitClient {
  incr(key: string): Promise<number>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  pttl(key: string): Promise<number>;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface MemoryRateLimitStoreOptions {
  cleanupIntervalMs?: number;
}

const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, RateLimitEntry>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options: MemoryRateLimitStoreOptions = {}) {
    const cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    if (cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(() => {
        this.prune(Date.now());
      }, cleanupIntervalMs);
      this.cleanupTimer.unref();
    }
  }

  async hit(key: string, windowMs: number, now: number): Promise<RateLimitHit> {
    const existing = this.entries.get(key);
    if (!existing || now >= existing.resetAt) {
      const entry = { count: 1, resetAt: now + windowMs };
      this.entries.set(key, entry);
      return { ...entry };
    }
    existing.count += 1;
    return { count: existing.count, resetAt: existing.resetAt };
  }

  prune(now: number): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= now) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  dispose(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

export class RedisRateLimitStore implements RateLimitStore {
  constructor(private readonly client: RedisRateLimitClient) {}

  async hit(key: string, windowMs: number, now: number): Promise<RateLimitHit> {
    const redisKey = key.startsWith("rl:") ? key : `rl:${key}`;
    const count = await this.client.incr(redisKey);
    const currentTtl = await this.client.pttl(redisKey);
    if (count === 1 || currentTtl < 0) {
      await this.client.pexpire(redisKey, windowMs);
      return { count, resetAt: now + windowMs };
    }
    return { count, resetAt: now + currentTtl };
  }
}

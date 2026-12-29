export interface Limiter {
  allow(key: string): Promise<boolean>;
}

/** Fixed-window limiter. Single-instance only; use RedisRateLimiter when running multiple replicas. */
export class RateLimiter implements Limiter {
  private readonly hits = new Map<string, { count: number; windowStart: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async allow(key: string): Promise<boolean> {
    const now = this.now();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (now - v.windowStart >= this.windowMs) this.hits.delete(k);
    }
    const entry = this.hits.get(key);
    if (!entry || now - entry.windowStart >= this.windowMs) {
      this.hits.set(key, { count: 1, windowStart: now });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }
}

export interface RedisCounter {
  /** INCR key, setting a TTL only when the key is new; resolves the new count. */
  incrWithTtl(key: string, ttlSeconds: number): Promise<number>;
}

/** Fixed-window limiter shared across replicas. */
export class RedisRateLimiter implements Limiter {
  constructor(
    private readonly redis: RedisCounter,
    private readonly limit: number,
    private readonly windowSeconds = 60,
    private readonly prefix = "mincoin:rl:",
  ) {}

  async allow(key: string): Promise<boolean> {
    const window = Math.floor(Date.now() / 1000 / this.windowSeconds);
    return (await this.redis.incrWithTtl(`${this.prefix}${window}:${key}`, this.windowSeconds * 2)) <= this.limit;
  }
}

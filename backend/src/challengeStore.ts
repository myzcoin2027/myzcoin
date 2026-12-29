import type { Challenge } from "./types";

export interface ChallengeStore {
  put(challenge: Challenge, ttlSeconds: number): Promise<void>;
  /** Atomically fetch-and-delete. Returns undefined if missing or expired. */
  consume(challengeId: string): Promise<Challenge | undefined>;
}

/** Single-instance store. JS is single-threaded, so get+delete in one tick is atomic. */
export class InMemoryChallengeStore implements ChallengeStore {
  private readonly entries = new Map<string, { challenge: Challenge; expiresAtMs: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async put(challenge: Challenge, ttlSeconds: number): Promise<void> {
    this.sweep();
    this.entries.set(challenge.challengeId, { challenge, expiresAtMs: this.now() + ttlSeconds * 1000 });
  }

  async consume(challengeId: string): Promise<Challenge | undefined> {
    const entry = this.entries.get(challengeId);
    this.entries.delete(challengeId);
    if (!entry || entry.expiresAtMs <= this.now()) return undefined;
    return entry.challenge;
  }

  get size(): number {
    return this.entries.size;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.entries) if (entry.expiresAtMs <= now) this.entries.delete(id);
  }
}

/** Subset of a Redis client (node-redis v4 / ioredis compatible via adapter). */
export interface RedisLike {
  set(key: string, value: string, options: { EX: number; NX: true }): Promise<unknown>;
  getDel(key: string): Promise<string | null>;
}

/** Multi-instance store: SET with TTL + atomic GETDEL guarantees single use across replicas. */
export class RedisChallengeStore implements ChallengeStore {
  constructor(
    private readonly redis: RedisLike,
    private readonly prefix = "mincoin:challenge:",
  ) {}

  async put(challenge: Challenge, ttlSeconds: number): Promise<void> {
    const ok = await this.redis.set(this.prefix + challenge.challengeId, JSON.stringify(challenge), {
      EX: ttlSeconds,
      NX: true,
    });
    if (ok === null) throw new Error("Challenge id collision");
  }

  async consume(challengeId: string): Promise<Challenge | undefined> {
    const raw = await this.redis.getDel(this.prefix + challengeId);
    return raw ? (JSON.parse(raw) as Challenge) : undefined;
  }
}

import { createClient } from "redis";
import type { RedisLike } from "./challengeStore";
import type { RedisCounter } from "./rateLimiter";

export type MincoinRedis = RedisLike & RedisCounter & { ping(): Promise<boolean>; quit(): Promise<void> };

/** Connects node-redis and adapts it to the narrow interfaces the app uses. */
export async function connectRedis(url: string): Promise<MincoinRedis> {
  const client = createClient({ url });
  client.on("error", (err) => console.error("[mincoin-backend] redis error:", err.message));
  await client.connect();
  return {
    async setNxEx(key, value, ttlSeconds) {
      const res = await client.set(key, value, { expiration: { type: "EX", value: ttlSeconds }, condition: "NX" });
      return res === "OK";
    },
    async getDel(key) {
      const res = await client.getDel(key);
      return typeof res === "string" ? res : null;
    },
    async incrWithTtl(key, ttlSeconds) {
      const [count] = await client.multi().incr(key).expire(key, ttlSeconds, "NX").exec();
      return Number(count);
    },
    async ping() {
      return (await client.ping()) === "PONG";
    },
    async quit() {
      await client.close();
    },
  };
}

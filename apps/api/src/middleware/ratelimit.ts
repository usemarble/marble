import { Ratelimit } from "@upstash/ratelimit";
import type { Context, MiddlewareHandler, Next } from "hono";
import { createRedisClient } from "@/lib/redis";

export interface RateLimit {
  limit: number;
  remaining: number;
  reset: number;
  success: boolean;
}

const cache = new Map();

type RateLimitMode = "apiKey" | "health";

/**
 * Rate limiting middleware using Upstash Redis
 * @param mode - "apiKey" for API key routes, "health" for the public /health
 * check (10 per minute per IP)
 */
export const ratelimit =
  (mode: RateLimitMode): MiddlewareHandler =>
  async (c: Context, next: Next) => {
    try {
      const redisClient = createRedisClient(c.env.REDIS_URL, c.env.REDIS_TOKEN);

      const clientIp =
        c.req.header("x-forwarded-for") ||
        c.req.header("cf-connecting-ip") ||
        "anonymous";

      let identifier: string;
      let limitConfig: ReturnType<typeof Ratelimit.slidingWindow>;

      if (mode === "health") {
        identifier = `health:${clientIp}`;
        limitConfig = Ratelimit.slidingWindow(10, "60 s");
      } else {
        // For API key routes, we rate limit by IP initially
        // After keyAuthorization runs, we could enhance this
        // For now: IP-based with higher limits since API keys are trusted
        identifier = `apikey:${clientIp}`;
        limitConfig = Ratelimit.slidingWindow(200, "10 s");
      }

      const rateLimiter = new Ratelimit({
        redis: redisClient,
        limiter: limitConfig,
        ephemeralCache: cache,
      });

      const result = await rateLimiter.limit(identifier);
      c.executionCtx.waitUntil(result.pending);

      c.header("X-RateLimit-Limit", String(result.limit));
      c.header("X-RateLimit-Remaining", String(result.remaining));
      c.header("X-RateLimit-Reset", String(result.reset));

      if (!result.success) {
        return c.json({ error: "Too many requests" }, 429);
      }

      await next();
    } catch (error) {
      console.error("Rate limiting error:", error);
      await next();
    }
  };

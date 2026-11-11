import rateLimit, { ipKeyGenerator, type RateLimitRequestHandler } from "express-rate-limit";
import { clientIp } from "./client-ip";

/**
 * Every limiter keys on clientIp(), so a forged X-Forwarded-For or CF-Connecting-IP can
 * never open a fresh bucket. IPv6 clients share their /56, as express-rate-limit advises.
 */
export function createRateLimiter(options: {
  windowMs: number;
  limit: number;
  message: Record<string, unknown>;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: options.message,
    keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
  });
}

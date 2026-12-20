const crypto = require('crypto');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Defence-in-depth response headers (this API only returns JSON).
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  next();
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

// Requires an API key (X-API-Key header) for anything that changes data. Reads stay public.
// Fails closed: if no key is configured on the server, writes are refused rather than left open.
function requireApiKeyForWrites(getKey = () => process.env.API_KEY) {
  return function apiKeyGate(req, res, next) {
    if (SAFE_METHODS.has(req.method)) return next();

    const expected = getKey();
    if (!expected) {
      return res
        .status(503)
        .json({ error: 'Write operations are disabled: API_KEY is not configured on the server' });
    }

    const supplied = req.get ? req.get('X-API-Key') : (req.headers || {})['x-api-key'];
    // Compare fixed-length digests in constant time so the key length and content don't leak.
    if (!supplied || !crypto.timingSafeEqual(digest(supplied), digest(expected))) {
      return res.status(401).json({ error: 'Invalid or missing API key' });
    }
    return next();
  };
}

// Small in-memory fixed-window rate limiter keyed by client IP (no extra dependency).
// State is per process, which is fine for a single-instance deployment.
function createRateLimiter({ windowMs, max, now = Date.now, message = 'Too many requests, slow down' }) {
  const hits = new Map(); // ip -> { count, resetAt }

  const sweep = setInterval(() => {
    const t = now();
    for (const [key, entry] of hits) if (entry.resetAt <= t) hits.delete(key);
  }, windowMs);
  if (sweep.unref) sweep.unref();

  function limiter(req, res, next) {
    const key = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    const t = now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - t) / 1000))));
      return res.status(429).json({ error: message });
    }
    return next();
  }
  limiter.stop = () => clearInterval(sweep);
  return limiter;
}

module.exports = { securityHeaders, requireApiKeyForWrites, createRateLimiter, SAFE_METHODS };

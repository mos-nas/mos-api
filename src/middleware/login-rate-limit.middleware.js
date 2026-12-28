// In-memory login attempt tracker with per-user counters plus per-IP ceilings
// User counters are only reset after a fully successful login of that user
// IP ceilings use a 3x higher limit, never reset, and guard against distributed guessing
// Resets on API restart (by design)
// Cleanup happens lazily: expired entries are removed when the same key tries again
const jwt = require('jsonwebtoken');

const passwordAttempts = new Map();
const mfaAttempts = new Map();
const passwordIpCeiling = new Map();
const mfaIpCeiling = new Map();

const IP_CEILING_MULTIPLIER = 3;

const getLimits = (multiplier = 1) => ({
  maxAttempts: (parseInt(process.env.RATE_LIMIT_MAX_LOGIN) || 5) * multiplier,
  windowMs: (parseInt(process.env.RATE_LIMIT_LOGIN_WINDOW) || 15) * 60 * 1000,
  blockDurationMs: (parseInt(process.env.RATE_LIMIT_LOGIN_BLOCK) || 30) * 60 * 1000
});

const trackAttempt = (store, key, limits) => {
  const now = Date.now();
  let record = store.get(key);

  if (!record) {
    record = { attempts: [], blockedUntil: null };
    store.set(key, record);
  }

  // Check if key is currently blocked
  if (record.blockedUntil && now < record.blockedUntil) {
    return { retryAfter: Math.ceil((record.blockedUntil - now) / 1000) };
  }

  // If block has expired, reset record
  if (record.blockedUntil && now >= record.blockedUntil) {
    record = { attempts: [], blockedUntil: null };
    store.set(key, record);
  }

  // Remove attempts outside the current window
  record.attempts = record.attempts.filter(t => now - t < limits.windowMs);

  // Check if max attempts reached within window
  if (record.attempts.length >= limits.maxAttempts) {
    record.blockedUntil = now + limits.blockDurationMs;
    store.set(key, record);
    console.warn(`Login rate limit exceeded for ${key} - blocked for ${limits.blockDurationMs / 60000} minutes`);
    return { retryAfter: Math.ceil(limits.blockDurationMs / 1000) };
  }

  // Track this attempt
  record.attempts.push(now);
  return { remaining: limits.maxAttempts - record.attempts.length };
};

const sendBlocked = (res, retryAfter) => {
  res.set('Retry-After', String(retryAfter));
  return res.status(429).json({
    error: 'Too many login attempts. Please try again later.',
    retryAfter
  });
};

const loginRateLimiter = (req, res, next) => {
  const username = req.body && req.body.username ? String(req.body.username) : null;
  const ip = req.headers['x-real-ip'] || req.ip;

  if (username) {
    const userResult = trackAttempt(passwordAttempts, username, getLimits());
    if (userResult.retryAfter) {
      return sendBlocked(res, userResult.retryAfter);
    }
    res.locals.remainingLoginAttempts = userResult.remaining;
  }

  const ipResult = trackAttempt(passwordIpCeiling, ip, getLimits(IP_CEILING_MULTIPLIER));
  if (ipResult.retryAfter) {
    return sendBlocked(res, ipResult.retryAfter);
  }
  if (res.locals.remainingLoginAttempts === undefined) {
    res.locals.remainingLoginAttempts = ipResult.remaining;
  }

  next();
};

const mfaRateLimiter = (req, res, next) => {
  const ip = req.headers['x-real-ip'] || req.ip;
  const payload = req.body && req.body.mfa_token ? jwt.decode(req.body.mfa_token) : null;
  const userId = payload && payload.id ? String(payload.id) : null;

  if (userId) {
    const userResult = trackAttempt(mfaAttempts, userId, getLimits());
    if (userResult.retryAfter) {
      return sendBlocked(res, userResult.retryAfter);
    }
  }

  const ipResult = trackAttempt(mfaIpCeiling, ip, getLimits(IP_CEILING_MULTIPLIER));
  if (ipResult.retryAfter) {
    return sendBlocked(res, ipResult.retryAfter);
  }

  next();
};

const resetUserAttempts = (username, userId) => {
  if (username) {
    passwordAttempts.delete(username);
  }
  if (userId !== undefined && userId !== null) {
    mfaAttempts.delete(String(userId));
  }
};

module.exports = { loginRateLimiter, mfaRateLimiter, resetUserAttempts };

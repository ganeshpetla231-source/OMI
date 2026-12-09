const rateLimit = require("express-rate-limit");

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const tooManyRequests = {
  success: false,
  message: "Too many requests, please try again later",
  errors: []
};

// OMI runs on the user's own machine: every page load, dashboard refresh and health check
// arrives from this computer through the local Vite proxy, so they all share one address.
// Counting them together locked the app out of its own session check, so outside production
// requests from this machine and health checks are not limited. Remote clients still are.
function skipGeneralLimit(req) {
  if (/^\/api\/health(?:\/|$)/u.test(req.path)) return true;
  return process.env.NODE_ENV !== "production" && LOOPBACK_ADDRESSES.has(req.ip);
}

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: skipGeneralLimit,
  message: tooManyRequests
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === "test" ? 1000 : 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: tooManyRequests
});

module.exports = { generalLimiter, authLimiter, skipGeneralLimit };

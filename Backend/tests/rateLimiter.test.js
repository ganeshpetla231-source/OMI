const { skipGeneralLimit } = require("../middleware/rateLimiter");

describe("general rate limiter", () => {
  const originalEnv = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it("does not limit the local app's own requests outside production", () => {
    process.env.NODE_ENV = "development";
    for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      expect(skipGeneralLimit({ ip, path: "/api/auth/me" })).toBe(true);
    }
  });

  it("still limits remote clients and local clients in production", () => {
    process.env.NODE_ENV = "development";
    expect(skipGeneralLimit({ ip: "192.168.1.20", path: "/api/auth/me" })).toBe(false);
    process.env.NODE_ENV = "production";
    expect(skipGeneralLimit({ ip: "127.0.0.1", path: "/api/auth/me" })).toBe(false);
  });

  it("never limits health checks", () => {
    process.env.NODE_ENV = "production";
    expect(skipGeneralLimit({ ip: "192.168.1.20", path: "/api/health" })).toBe(true);
    expect(skipGeneralLimit({ ip: "192.168.1.20", path: "/api/health/database" })).toBe(true);
    expect(skipGeneralLimit({ ip: "192.168.1.20", path: "/api/healthz" })).toBe(false);
  });
});

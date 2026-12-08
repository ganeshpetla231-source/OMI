const dns = require("node:dns");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");

const originalFetch = globalThis.fetch;
const allowedHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "::ffff:127.0.0.1"]);

function isLocalHost(host) {
  return allowedHosts.has(String(host || "").toLowerCase().replace(/\.$/u, ""));
}

function blocked(target, layer) {
  const error = new Error(`Offline test blocked non-local ${layer} connection to ${target}`);
  error.code = "OFFLINE_NETWORK_BLOCKED";
  process.stderr.write(`[offline-network-blocked] ${error.message}\n`);
  return error;
}

function assertLocalHost(host, target, layer) {
  if (!isLocalHost(host)) throw blocked(target || host || "unknown", layer);
}

if (typeof originalFetch === "function") {
  globalThis.fetch = function offlineFetch(input, init) {
    const target = input instanceof URL ? input.href : input?.url || String(input);
    let url;
    try {
      url = new URL(target);
    } catch {
      return Promise.reject(blocked(target, "fetch"));
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      return Promise.reject(blocked(target, "fetch"));
    }
    try {
      assertLocalHost(url.hostname, target, "fetch");
    } catch (error) {
      return Promise.reject(error);
    }
    return originalFetch.call(this, input, init);
  };
}

function getRequestTarget(args) {
  const input = args[0];
  const options = typeof input === "object" && !(input instanceof URL)
    ? input
    : (typeof args[1] === "object" ? args[1] : {});
  if (input instanceof URL) return { host: input.hostname, target: input.href };
  if (typeof input === "string" && /^https?:\/\//iu.test(input)) {
    const url = new URL(input);
    return { host: url.hostname, target: input };
  }
  const host = options.hostname || options.host || "localhost";
  const target = options.href || `${options.protocol || ""}//${host}${options.port ? `:${options.port}` : ""}${options.path || ""}`;
  return { host: String(host).replace(/^\[|\]$/gu, ""), target };
}

for (const client of [http, https]) {
  for (const method of ["request", "get"]) {
    const original = client[method];
    client[method] = function offlineHttpRequest(...args) {
      const { host, target } = getRequestTarget(args);
      assertLocalHost(host, target, method === "get" ? "HTTP GET" : "HTTP");
      return original.apply(this, args);
    };
  }
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function offlineSocketConnect(...args) {
  const address = args[0];
  if (typeof address === "string") {
    if (!/^[\\/.]/u.test(address)) assertLocalHost("non-local", address, "socket");
  } else if (address && typeof address === "object" && !address.path && !address.ipc) {
    assertLocalHost(address.host || address.hostname || "localhost", JSON.stringify(address), "socket");
  } else if (typeof address === "number") {
    const host = typeof args[1] === "string" ? args[1] : "localhost";
    assertLocalHost(host, `${host}:${address}`, "socket");
  }
  return originalConnect.apply(this, args);
};

const originalNetConnect = net.connect;
net.connect = function offlineNetConnect(...args) {
  const address = args[0];
  if (address && typeof address === "object") {
    if (!address.path && !address.ipc) {
      assertLocalHost(address.host || address.hostname || "localhost", JSON.stringify(address), "socket");
    }
  } else if (typeof address === "number") {
    const host = typeof args[1] === "string" ? args[1] : "localhost";
    assertLocalHost(host, `${host}:${address}`, "socket");
  } else if (typeof address === "string" && !/^[\\/.]/u.test(address)) {
    assertLocalHost("non-local", address, "socket");
  }
  return originalNetConnect.apply(this, args);
};
net.createConnection = net.connect;

const originalLookup = dns.lookup;
dns.lookup = function offlineDnsLookup(hostname, ...args) {
  if (!isLocalHost(hostname)) {
    const callback = args.find((argument) => typeof argument === "function");
    const error = blocked(hostname, "DNS");
    if (callback) {
      process.nextTick(callback, error);
      return undefined;
    }
    throw error;
  }
  return originalLookup.call(this, hostname, ...args);
};

const originalPromiseLookup = dns.promises.lookup.bind(dns.promises);
dns.promises.lookup = function offlinePromiseLookup(hostname, ...args) {
  if (!isLocalHost(hostname)) return Promise.reject(blocked(hostname, "DNS"));
  return originalPromiseLookup(hostname, ...args);
};

for (const method of [
  "resolve",
  "resolve4",
  "resolve6",
  "resolveAny",
  "resolveCname",
  "resolveMx",
  "resolveNaptr",
  "resolveNs",
  "resolvePtr",
  "resolveSoa",
  "resolveSrv",
  "resolveTxt",
  "reverse",
  "lookupService"
]) {
  const original = dns[method];
  if (typeof original === "function") {
    dns[method] = function offlineDnsResolve(hostname, ...args) {
      if (isLocalHost(hostname)) return original.call(this, hostname, ...args);
      const error = blocked(hostname, "DNS");
      const callback = args.find((argument) => typeof argument === "function");
      if (callback) {
        process.nextTick(callback, error);
        return undefined;
      }
      throw error;
    };
  }

  const originalPromise = dns.promises[method];
  if (typeof originalPromise === "function") {
    dns.promises[method] = function offlinePromiseResolve(hostname, ...args) {
      if (isLocalHost(hostname)) return originalPromise.call(this, hostname, ...args);
      return Promise.reject(blocked(hostname, "DNS"));
    };
  }
}

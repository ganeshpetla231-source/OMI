// A small Express-compatible router that runs inside the WebView. It lets the unmodified OMI coach
// server (project/server/app.js) answer requests that the app makes to its local services, without
// any network socket: fetch() calls are handed to `app.handle(request)` and receive a real Response.

function compilePath(pattern, prefixOnly) {
  if (pattern instanceof RegExp) return { regex: pattern, keys: [] };
  const keys = [];
  const source = String(pattern)
    .replace(/\/+$/u, '')
    .replace(/[.+*?^${}()[\]\\]/gu, (character) => `\\${character}`)
    .replace(/:(\w+)/gu, (_match, key) => {
      keys.push(key);
      return '([^/]+)';
    });
  return {
    regex: new RegExp(prefixOnly ? `^${source}(?=/|$)` : `^${source}/?$`, 'u'),
    keys,
  };
}

function matchLayer(layer, method, pathname) {
  if (layer.method && layer.method !== method && !(layer.method === 'GET' && method === 'HEAD')) return null;
  const match = layer.matcher.regex.exec(pathname);
  if (!match) return null;
  const params = {};
  layer.matcher.keys.forEach((key, index) => {
    params[key] = decodeURIComponent(match[index + 1]);
  });
  return { params, matched: match[0] };
}

function createEmitter(target) {
  const listeners = new Map();
  target.on = (event, listener) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(listener);
    return target;
  };
  target.once = (event, listener) => {
    const wrapper = (...args) => {
      target.off(event, wrapper);
      listener(...args);
    };
    wrapper.original = listener;
    return target.on(event, wrapper);
  };
  target.off = (event, listener) => {
    const set = listeners.get(event);
    if (!set) return target;
    for (const item of set) if (item === listener || item.original === listener) set.delete(item);
    return target;
  };
  target.removeListener = target.off;
  target.emit = (event, ...args) => {
    for (const listener of [...(listeners.get(event) || [])]) {
      try {
        listener(...args);
      } catch (error) {
        console.error(error);
      }
    }
  };
  return target;
}

const STATUS_TEXT = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 404: 'Not Found', 413: 'Payload Too Large', 415: 'Unsupported Media Type', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };

function createResponse(signal) {
  let resolveResponse;
  const ready = new Promise((resolve) => { resolveResponse = resolve; });
  let controller;
  const stream = new ReadableStream({
    start(streamController) { controller = streamController; },
    cancel() { abort(); },
  });
  const encoder = new TextEncoder();
  const headers = new Headers();
  const response = createEmitter({
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    locals: {},
  });

  function sendHeaders() {
    if (response.headersSent) return;
    response.headersSent = true;
    const noBody = response.statusCode === 204 || response.statusCode === 304;
    resolveResponse(new Response(noBody ? null : stream, {
      status: response.statusCode,
      statusText: STATUS_TEXT[response.statusCode] || '',
      headers,
    }));
  }

  function abort() {
    if (response.destroyed) return;
    response.destroyed = true;
    response.emit('close');
  }
  signal?.addEventListener('abort', abort, { once: true });

  function toBytes(chunk) {
    if (chunk === undefined || chunk === null) return null;
    if (typeof chunk === 'string') return encoder.encode(chunk);
    if (chunk instanceof Uint8Array) return chunk;
    if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
    if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return encoder.encode(String(chunk));
  }

  Object.assign(response, {
    status(code) {
      response.statusCode = code;
      return response;
    },
    set(name, value) {
      if (typeof name === 'object') {
        for (const [key, item] of Object.entries(name)) headers.set(key, String(item));
      } else {
        headers.set(name, String(value));
      }
      return response;
    },
    setHeader(name, value) {
      headers.set(name, String(value));
      return response;
    },
    getHeader(name) {
      return headers.get(name);
    },
    append(name, value) {
      // Cookies are meaningless inside the app: the owner comes from the signed-in account.
      if (String(name).toLowerCase() !== 'set-cookie') headers.append(name, String(value));
      return response;
    },
    type(value) {
      headers.set('content-type', value.includes('/') ? value : `application/${value}`);
      return response;
    },
    flushHeaders() {
      sendHeaders();
    },
    write(chunk) {
      if (response.writableEnded || response.destroyed) return false;
      sendHeaders();
      const bytes = toBytes(chunk);
      if (bytes) {
        try {
          controller.enqueue(bytes);
        } catch {
          abort();
          return false;
        }
      }
      return true;
    },
    end(chunk) {
      if (response.writableEnded) return response;
      if (chunk !== undefined && chunk !== null && !response.headersSent && !headers.has('content-length')) {
        const bytes = toBytes(chunk);
        if (bytes) headers.set('content-length', String(bytes.length));
      }
      if (chunk !== undefined && chunk !== null) response.write(chunk);
      sendHeaders();
      response.writableEnded = true;
      try {
        controller.close();
      } catch {
        // The reader already went away.
      }
      response.emit('finish');
      response.emit('close');
      return response;
    },
    json(value) {
      if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8');
      return response.end(JSON.stringify(value));
    },
    send(value) {
      if (value === undefined || value === null) return response.end();
      if (typeof value === 'object' && !(value instanceof Uint8Array) && !(value instanceof ArrayBuffer) && !ArrayBuffer.isView(value)) {
        return response.json(value);
      }
      if (typeof value === 'string' && !headers.has('content-type')) headers.set('content-type', 'text/html; charset=utf-8');
      if (typeof value !== 'string' && !headers.has('content-type')) headers.set('content-type', 'application/octet-stream');
      return response.end(value);
    },
    sendStatus(code) {
      response.statusCode = code;
      return response.end(STATUS_TEXT[code] || String(code));
    },
    sendFile() {
      response.statusCode = 404;
      return response.end();
    },
  });

  return { response, ready };
}

export function isFormDataLike(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.entries === 'function' && typeof value.getAll === 'function';
}

function createRequest({ method, url, headers, body, signal }) {
  const parsed = new URL(url, 'https://localhost');
  const headerObject = {};
  new Headers(headers || {}).forEach((value, key) => { headerObject[key] = value; });
  if (isFormDataLike(body) && !/multipart/iu.test(headerObject['content-type'] || '')) headerObject['content-type'] = 'multipart/form-data';
  const request = createEmitter({
    method: String(method || 'GET').toUpperCase(),
    url: parsed.pathname + parsed.search,
    originalUrl: parsed.pathname + parsed.search,
    path: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams),
    headers: headerObject,
    params: {},
    body: undefined,
    rawBody: body,
    secure: true,
    ip: '127.0.0.1',
    signal,
  });
  request.get = (name) => headerObject[String(name).toLowerCase()];
  request.header = request.get;
  request.is = (type) => {
    const contentType = String(headerObject['content-type'] || '').toLowerCase();
    return contentType.includes(String(type).toLowerCase().replace(/^\*\//u, '')) ? type : false;
  };
  return request;
}

async function bodyText(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw?.text === 'function' && typeof raw?.size === 'number') return raw.text();
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) return new TextDecoder().decode(raw);
  if (raw instanceof URLSearchParams) return raw.toString();
  return String(raw);
}

function jsonParser() {
  return async (request, _response, next) => {
    if (request.body !== undefined || !request.is('json')) {
      next();
      return;
    }
    try {
      const text = await bodyText(request.rawBody);
      request.body = text ? JSON.parse(text) : {};
      next();
    } catch {
      const error = new SyntaxError('Request body is not valid JSON.');
      error.status = 400;
      error.type = 'entity.parse.failed';
      next(error);
    }
  };
}

function urlencodedParser() {
  return async (request, _response, next) => {
    if (request.body === undefined && request.is('application/x-www-form-urlencoded')) {
      request.body = Object.fromEntries(new URLSearchParams(await bodyText(request.rawBody)));
    }
    next();
  };
}

function createApplication() {
  const layers = [];
  const app = {
    locals: {},
    settings: {},
    set(key, value) {
      app.settings[key] = value;
      return app;
    },
    use(...args) {
      const path = typeof args[0] === 'string' || args[0] instanceof RegExp ? args.shift() : '/';
      for (const handler of args.flat()) {
        layers.push({ method: null, matcher: compilePath(path === '/' ? '' : path, true), handler, isUse: true });
      }
      return app;
    },
    listen() {
      throw new Error('The on-device runtime does not open network ports.');
    },
    async handle({ method = 'GET', url, headers, body, signal }) {
      const request = createRequest({ method, url, headers, body, signal });
      const { response, ready } = createResponse(signal);
      request.res = response;
      response.req = request;
      let index = 0;

      const next = (error) => {
        if (response.writableEnded) return;
        while (index < layers.length) {
          const layer = layers[index];
          index += 1;
          const match = matchLayer(layer, request.method, request.path);
          if (!match) continue;
          const isErrorHandler = layer.handler.length === 4;
          if (error && !isErrorHandler) continue;
          if (!error && isErrorHandler) continue;
          request.params = { ...request.params, ...match.params };
          try {
            const result = error
              ? layer.handler(error, request, response, next)
              : layer.handler(request, response, next);
            if (result && typeof result.then === 'function') result.catch(next);
          } catch (thrown) {
            next(thrown);
          }
          return;
        }
        if (error) {
          console.error(error);
          if (!response.headersSent) response.status(error.status || 500).json({ error: { code: 'INTERNAL_ERROR', message: error.message } });
          else response.end();
          return;
        }
        if (!response.headersSent) response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
      };

      next();
      return ready;
    },
  };
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
    app[method] = (path, ...handlers) => {
      if (method === 'get' && handlers.length === 0) return app.settings[path];
      for (const handler of handlers.flat()) {
        layers.push({ method: method.toUpperCase(), matcher: compilePath(path, false), handler });
      }
      return app;
    };
  }
  app.delete = app.delete.bind(app);
  return app;
}

function express() {
  return createApplication();
}

express.json = jsonParser;
express.urlencoded = urlencodedParser;
express.static = () => (_request, _response, next) => next();
express.Router = () => createApplication();

export default express;

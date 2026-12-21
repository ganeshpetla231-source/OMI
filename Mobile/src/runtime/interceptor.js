// Routes the app's local-service traffic into the in-app runtime instead of the network:
//   /coach-api/*            -> on-device coach server (the main app's Ask Omi, speech, PDF library)
//   /api/* (same origin)    -> on-device coach server (the embedded Offline PDF Coach)
//   http://127.0.0.1:11434  -> on-device Ollama-compatible model bridge
// Everything else (the OMI cloud API) uses the real network as before.

const LOCAL_MODEL_HOSTS = new Set(['127.0.0.1:11434', 'localhost:11434']);

export function routeFor(rawUrl, baseHref = globalThis.location?.href || 'https://localhost/') {
  let url;
  try {
    url = new URL(rawUrl, baseHref);
  } catch {
    return null;
  }
  if (LOCAL_MODEL_HOSTS.has(url.host)) return { kind: 'model', url: url.toString() };
  const base = new URL(baseHref);
  if (url.origin !== base.origin) return null;
  if (url.pathname === '/coach-api' || url.pathname.startsWith('/coach-api/')) {
    return { kind: 'coach', url: `/api${url.pathname.slice('/coach-api'.length)}${url.search}` };
  }
  if (url.pathname.startsWith('/api/')) return { kind: 'coach', url: `${url.pathname}${url.search}` };
  return null;
}

function isBlobLike(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.arrayBuffer === 'function' && typeof value.size === 'number';
}

function isFormDataLike(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.entries === 'function' && typeof value.append === 'function' && typeof value.getAll === 'function';
}

async function requestParts(input, init = {}) {
  const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
  const method = String(init.method || request?.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || request?.headers || {});
  let body = init.body;
  if (body === undefined && request && !['GET', 'HEAD'].includes(method)) {
    body = /multipart\/form-data/iu.test(headers.get('content-type') || '')
      ? await request.formData()
      : await request.text();
  }
  return { method, headers, body, signal: init.signal || request?.signal };
}

/**
 * Installs the fetch and XMLHttpRequest hooks. `dispatch({ kind, method, url, headers, body, signal })`
 * must resolve to a Response.
 */
export function installInterceptor(targetWindow, dispatch) {
  if (targetWindow.__omiInterceptorInstalled) return;
  targetWindow.__omiInterceptorInstalled = true;
  const originalFetch = targetWindow.fetch.bind(targetWindow);
  targetWindow.__omiOriginalFetch = originalFetch;

  targetWindow.fetch = async function omiFetch(input, init) {
    const rawUrl = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    const route = routeFor(rawUrl, targetWindow.location.href);
    if (!route) return originalFetch(input, init);
    const parts = await requestParts(input, init);
    return dispatch({ kind: route.kind, url: route.url, ...parts });
  };

  const NativeXHR = targetWindow.XMLHttpRequest;
  class OmiXMLHttpRequest extends NativeXHR {
    open(method, url, ...rest) {
      const route = routeFor(String(url), targetWindow.location.href);
      if (!route) {
        this.omiRoute = null;
        return super.open(method, url, ...rest);
      }
      this.omiRoute = route;
      this.omiMethod = String(method).toUpperCase();
      this.omiHeaders = new Headers();
      this.omiController = new AbortController();
      this.omiState = { readyState: 1, status: 0, statusText: '', responseText: '', response: null, headers: new Headers() };
      this.omiDefine();
      this.dispatchEvent(new Event('readystatechange'));
      return undefined;
    }

    omiDefine() {
      const state = this.omiState;
      const values = {
        readyState: () => state.readyState,
        status: () => state.status,
        statusText: () => state.statusText,
        responseText: () => state.responseText,
        response: () => state.response,
        responseURL: () => this.omiRoute.url,
      };
      for (const [name, getter] of Object.entries(values)) {
        Object.defineProperty(this, name, { configurable: true, get: getter });
      }
    }

    setRequestHeader(name, value) {
      if (!this.omiRoute) return super.setRequestHeader(name, value);
      this.omiHeaders.set(name, value);
      return undefined;
    }

    getResponseHeader(name) {
      if (!this.omiRoute) return super.getResponseHeader(name);
      return this.omiState.headers.get(name);
    }

    getAllResponseHeaders() {
      if (!this.omiRoute) return super.getAllResponseHeaders();
      let text = '';
      this.omiState.headers.forEach((value, key) => { text += `${key}: ${value}\r\n`; });
      return text;
    }

    abort() {
      if (!this.omiRoute) return super.abort();
      this.omiController.abort();
      this.omiState.readyState = 4;
      this.dispatchEvent(new ProgressEvent('abort'));
      this.dispatchEvent(new ProgressEvent('loadend'));
      return undefined;
    }

    send(body) {
      if (!this.omiRoute) return super.send(body);
      const state = this.omiState;
      const total = isBlobLike(body) ? body.size : 0;
      const formTotal = isFormDataLike(body)
        ? [...body.entries()].reduce((sum, [, value]) => sum + (isBlobLike(value) ? value.size : String(value).length), 0)
        : total;
      const fire = (target, type, loaded = 0, size = 0) => {
        target.dispatchEvent(new ProgressEvent(type, { lengthComputable: size > 0, loaded, total: size }));
      };
      void (async () => {
        try {
          fire(this.upload, 'loadstart', 0, formTotal);
          fire(this.upload, 'progress', formTotal, formTotal);
          fire(this.upload, 'load', formTotal, formTotal);
          fire(this.upload, 'loadend', formTotal, formTotal);
          const response = await dispatch({
            kind: this.omiRoute.kind,
            url: this.omiRoute.url,
            method: this.omiMethod,
            headers: this.omiHeaders,
            body,
            signal: this.omiController.signal,
          });
          state.status = response.status;
          state.statusText = response.statusText;
          state.headers = response.headers;
          state.readyState = 2;
          this.dispatchEvent(new Event('readystatechange'));
          const text = await response.text();
          state.responseText = text;
          if (this.responseType === 'json') {
            try {
              state.response = text ? JSON.parse(text) : null;
            } catch {
              state.response = null;
            }
          } else if (this.responseType === 'blob') {
            state.response = new Blob([text], { type: response.headers.get('content-type') || '' });
          } else {
            state.response = text;
          }
          state.readyState = 4;
          this.dispatchEvent(new Event('readystatechange'));
          fire(this, 'load', text.length, text.length);
          fire(this, 'loadend', text.length, text.length);
        } catch (error) {
          if (this.omiController.signal.aborted) return;
          console.error('[omi-runtime] Local request failed:', error);
          state.readyState = 4;
          state.status = 0;
          this.dispatchEvent(new Event('readystatechange'));
          fire(this, 'error');
          fire(this, 'loadend');
        }
      })();
      return undefined;
    }
  }
  targetWindow.XMLHttpRequest = OmiXMLHttpRequest;
  return originalFetch;
}

/** Re-creates a request body in the runtime window's realm (used by the embedded coach frame). */
export function adoptBody(body, runtimeWindow) {
  if (!isFormDataLike(body)) {
    if (isBlobLike(body)) return new runtimeWindow.Blob([body], { type: body.type });
    return body;
  }
  const form = new runtimeWindow.FormData();
  for (const [key, value] of body.entries()) {
    if (isBlobLike(value)) form.append(key, new runtimeWindow.File([value], value.name || 'upload', { type: value.type }));
    else form.append(key, value);
  }
  return form;
}

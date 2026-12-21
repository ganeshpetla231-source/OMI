// Offline PDF Coach entry (shown inside the OMI app in a frame). Its requests are handled by the
// app's on-device runtime in the parent window, so PDF processing keeps going when the coach closes.
import './runtime/polyfills.js';
import { adoptBody, installInterceptor } from './runtime/interceptor.js';

const host = window.parent !== window && window.parent.__omiRuntime ? window.parent : null;

installInterceptor(window, async (request) => {
  if (host) {
    return host.__omiRuntime.dispatch({
      ...request,
      headers: new host.Headers(request.headers),
      body: adoptBody(request.body, host),
    });
  }
  const { dispatch } = await import('./runtime/bootstrap.js');
  return dispatch(request);
});

document.documentElement.classList.add('omi-android');
await import('../../project/client/src/main.jsx');
await import('./coach-mobile.css');

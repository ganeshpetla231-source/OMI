// Newer web platform APIs used by pdf.js 6, the coach server, and the app, for phones whose Android
// System WebView is older (it may never update on a phone that is mostly offline). Loaded first in the
// page and inside the pdf.js worker.
import 'core-js/actual/promise/with-resolvers';
import 'core-js/actual/promise/try';
import 'core-js/actual/array/from-async';
import 'core-js/actual/array/find-last';
import 'core-js/actual/array/to-sorted';
import 'core-js/actual/array/to-reversed';
import 'core-js/actual/array/to-spliced';
import 'core-js/actual/array/with';
import 'core-js/actual/object/group-by';
import 'core-js/actual/map/group-by';
import 'core-js/actual/set';
import 'core-js/actual/iterator';
import 'core-js/actual/typed-array/from-base64';
import 'core-js/actual/typed-array/from-hex';
import 'core-js/actual/typed-array/to-base64';
import 'core-js/actual/typed-array/to-hex';
import 'core-js/actual/array-buffer/transfer';
import 'core-js/actual/string/is-well-formed';
import 'core-js/actual/string/to-well-formed';
import 'core-js/actual/regexp/escape';
import 'core-js/actual/math/sum-precise';
import 'core-js/actual/url/can-parse';
import 'core-js/actual/url/parse';
import 'core-js/actual/structured-clone';

if (typeof AbortSignal !== 'undefined') {
  if (typeof AbortSignal.any !== 'function') {
    AbortSignal.any = function any(signals) {
      const controller = new AbortController();
      const list = [...signals];
      const aborted = list.find((signal) => signal.aborted);
      if (aborted) {
        controller.abort(aborted.reason);
        return controller.signal;
      }
      const onAbort = (event) => {
        for (const signal of list) signal.removeEventListener('abort', onAbort);
        controller.abort(event.target.reason);
      };
      for (const signal of list) signal.addEventListener('abort', onAbort);
      return controller.signal;
    };
  }
  if (typeof AbortSignal.timeout !== 'function') {
    AbortSignal.timeout = function timeout(milliseconds) {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), milliseconds);
      return controller.signal;
    };
  }
}

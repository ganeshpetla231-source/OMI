import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadPdf } from '../client/src/uploadPdf.js';

function installFakeRequest() {
  let currentRequest;
  class FakeRequest {
    constructor() {
      currentRequest = this;
      this.events = new Map();
      this.upload = {
        addEventListener: (name, handler) => this.events.set(`upload:${name}`, handler)
      };
    }

    addEventListener(name, handler) {
      this.events.set(name, handler);
    }

    open(method, url) {
      this.method = method;
      this.url = url;
    }

    send(body) {
      this.body = body;
    }
  }
  const original = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FakeRequest;
  return {
    get request() { return currentRequest; },
    restore() {
      if (original === undefined) delete globalThis.XMLHttpRequest;
      else globalThis.XMLHttpRequest = original;
    }
  };
}

test('PDF upload reports numeric progress and surfaces server errors', async () => {
  const fake = installFakeRequest();
  try {
    const progress = [];
    const form = {};
    const result = uploadPdf(form, (percentage) => progress.push(percentage));
    const request = fake.request;

    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/api/documents/upload');
    assert.equal(request.body, form);
    request.events.get('upload:progress')({ lengthComputable: true, loaded: 25, total: 100 });
    request.events.get('upload:progress')({ lengthComputable: true, loaded: 75, total: 100 });
    request.status = 202;
    request.responseText = JSON.stringify({ id: 'local-document' });
    request.events.get('load')();

    assert.deepEqual(progress, [25, 75]);
    assert.deepEqual(await result, { id: 'local-document' });

    const rejected = uploadPdf(form, () => {});
    fake.request.status = 413;
    fake.request.responseText = JSON.stringify({ error: { message: 'PDF exceeds the 500 MB limit.' } });
    fake.request.events.get('load')();
    await assert.rejects(rejected, /500 MB limit/u);
  } finally {
    fake.restore();
  }
});

// Node-style globals some shared OMI modules expect.
import './modernApis.js';
import { Buffer } from 'buffer';

globalThis.Buffer ??= Buffer;
globalThis.global ??= globalThis;
globalThis.process ??= {
  env: {},
  platform: 'android',
  versions: {},
  nextTick: (callback, ...args) => queueMicrotask(() => callback(...args)),
  cwd: () => '/',
};

import { describe, expect, it } from 'vitest';
import { localServiceUrl } from './localServiceUrl';

describe('localServiceUrl', () => {
  it('accepts same-origin paths and loopback URLs', () => {
    expect(localServiceUrl('/coach-api')).toBe('/coach-api');
    expect(localServiceUrl('http://127.0.0.1:4174/')).toBe('http://127.0.0.1:4174/');
    expect(localServiceUrl('http://localhost:5000/api')).toBe('http://localhost:5000/api');
  });

  it('rejects cloud hosts, protocol-relative URLs, and embedded credentials', () => {
    expect(() => localServiceUrl('https://api.example.com')).toThrow(/remote services are disabled/u);
    expect(() => localServiceUrl('//api.example.com')).toThrow(/loopback host/u);
    expect(() => localServiceUrl('http://user:pass@127.0.0.1:5000/api')).toThrow(/remote services are disabled/u);
  });
});

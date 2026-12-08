const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function localServiceUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('//')) {
    throw new Error('Local service URLs must use a loopback host or a same-origin path.');
  }
  if (value.startsWith('/')) return value;

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Local service URLs must use a loopback host or a same-origin path.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol)
    || !LOCAL_HOSTS.has(url.hostname.toLowerCase())
    || url.username
    || url.password
  ) {
    throw new Error('OMI only supports local service URLs; remote services are disabled.');
  }
  return value;
}

/**
 * Reference-fetch destination policy (plan §8.1). Pure string policy: it performs no
 * DNS lookup, opens no socket and follows no redirect. A trusted adapter must still
 * re-resolve the admitted host immediately before connecting (DNS rebinding), apply
 * its own size/type caps, and never attach user credentials.
 */
const MAX_REDIRECTS = 2;
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet'];
const isDottedQuad = name => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(name)
  && name.split('.').every(part => Number(part) <= 255);
const deny = reason => Object.freeze({ allowed: false, reason });

/**
 * `allowedHosts` is the explicit public allow-list supplied by the caller's capability
 * config. An empty or absent list admits nothing: this never falls back to "any host".
 */
export function admitReference(target, { allowedHosts, allowedPorts = [] } = {}) {
  if (typeof target !== 'string' || target.length === 0 || target.length > 2048) return deny('invalid_url');
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0
    || !allowedHosts.every(host => typeof host === 'string' && host.trim() !== '')
    || !Array.isArray(allowedPorts) || !allowedPorts.every(port => Number.isInteger(port) && port > 0 && port < 65536)) {
    return deny('invalid_policy');
  }
  let url;
  try { url = new URL(target); } catch { return deny('invalid_url'); }
  if (url.protocol !== 'https:') return deny('insecure_scheme');
  if (url.username !== '' || url.password !== '') return deny('userinfo');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === '' || host.startsWith('[') || host.includes(':') || host.includes('[') || host.includes(']')) return deny('ip_literal');
  if (isDottedQuad(host)) return deny('ip_literal');
  // Single-label names cover `localhost`, `metadata`, and container/service aliases.
  if (!host.includes('.')) return deny('private_hostname');
  if (LOCAL_SUFFIXES.some(suffix => host === suffix.slice(1) || host.endsWith(suffix))) return deny('private_hostname');
  const allow = allowedHosts.map(entry => entry.trim().toLowerCase().replace(/\.$/, ''));
  if (!allow.includes(host)) return deny('host_not_allowed');
  const port = url.port === '' ? 443 : Number(url.port);
  if (port !== 443 && !allowedPorts.includes(port)) return deny('port_not_allowed');
  return Object.freeze({ allowed: true, host, port, href: url.href });
}

/**
 * Each hop is re-admitted from scratch: a redirect can never inherit the previous
 * destination's approval, and exceeding the hop limit stops the chain outright.
 */
export function admitRedirectChain(start, locations, options) {
  if (!Array.isArray(locations)) return deny('invalid_chain');
  if (locations.length > MAX_REDIRECTS) return deny('too_many_redirects');
  const hops = [];
  let current = admitReference(start, options);
  if (!current.allowed) return current;
  hops.push(current.href);
  for (const location of locations) {
    if (typeof location !== 'string' || location.length === 0 || location.length > 2048) return deny('invalid_url');
    let next;
    try { next = new URL(location, current.href).href; } catch { return deny('invalid_url'); }
    current = admitReference(next, options);
    if (!current.allowed) return current;
    hops.push(current.href);
  }
  return Object.freeze({ allowed: true, hops: Object.freeze(hops) });
}

export const MAX_REFERENCE_REDIRECTS = MAX_REDIRECTS;

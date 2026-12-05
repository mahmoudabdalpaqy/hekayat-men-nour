/**
 * Guard for every outbound URL the server builds from user input (book discovery, imports).
 *
 * The rule the mandate sets is narrow and absolute: a discovery request must never become a request to
 * something the user could not otherwise reach. So a URL is only fetched when it is https, its host is on the
 * adapter's own allowlist, it carries no credentials, and every DNS answer is a public address. Redirects are
 * followed by hand, one hop at a time, and each hop goes through the same checks - a 302 to 127.0.0.1 or to a
 * different host is refused rather than followed.
 */
import dns from 'node:dns/promises';
import net from 'node:net';

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export type LookupFn = (host: string) => Promise<Array<{ address: string }>>;

const defaultLookup: LookupFn = async (host) => dns.lookup(host, { all: true });

/** Loopback, link-local, private, CGNAT and their IPv6 equivalents. */
export function isPrivateAddress(address: string): boolean {
  const v = net.isIP(address);
  if (v === 4) {
    const parts = address.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true; // multicast and reserved
    return false;
  }
  if (v === 6) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
    // IPv4-mapped IPv6 (::ffff:127.0.0.1) must be judged by its IPv4 part.
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return false;
  }
  return true; // not an IP at all: treat as unsafe here, callers pass hostnames through DNS checks
}

function hostAllowed(host: string, allowedHosts: string[]): boolean {
  const h = host.toLowerCase();
  return allowedHosts.some((allowed) => {
    const a = allowed.toLowerCase();
    return h === a || h.endsWith(`.${a}`);
  });
}

/**
 * Validates one URL. Throws UnsafeUrlError with a reason the route can log (never the raw URL back to the user).
 * `lookup` is injectable so tests never touch DNS.
 */
export async function assertSafeUrl(raw: string, allowedHosts: string[], lookup: LookupFn = defaultLookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('malformed url');
  }
  if (url.protocol !== 'https:') throw new UnsafeUrlError('only https is allowed');
  if (url.username || url.password) throw new UnsafeUrlError('credentials in url');
  if (url.port && url.port !== '443') throw new UnsafeUrlError('non-standard port');
  const host = url.hostname.toLowerCase();
  if (!host) throw new UnsafeUrlError('missing host');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new UnsafeUrlError('local host');
  }
  if (net.isIP(host) && isPrivateAddress(host)) throw new UnsafeUrlError('private address literal');
  if (!hostAllowed(host, allowedHosts)) throw new UnsafeUrlError(`host not allowed: ${host}`);
  // A hostname that resolves to a private address is the same attack as a private literal.
  let answers: Array<{ address: string }>;
  try {
    answers = await lookup(host);
  } catch {
    throw new UnsafeUrlError(`dns lookup failed: ${host}`);
  }
  if (!answers.length) throw new UnsafeUrlError(`dns returned nothing: ${host}`);
  if (answers.some((a) => isPrivateAddress(a.address))) throw new UnsafeUrlError(`private address behind ${host}`);
  return url;
}

export interface SafeFetchOptions {
  allowedHosts: string[];
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  fetchImpl?: typeof fetch;
  lookup?: LookupFn;
}

export interface SafeFetchResult {
  text: string;
  finalUrl: string;
}

/**
 * Fetches text with every hop validated. Redirects are followed manually so an allowlisted host cannot hand the
 * request to a host that is not on the list. The body is read up to maxBytes and then refused, not truncated.
 */
export async function safeFetchText(raw: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const { allowedHosts, maxBytes = 2_000_000, timeoutMs = 8000, maxRedirects = 3, fetchImpl = fetch, lookup = defaultLookup } = opts;
  let current = raw;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const url = await assertSafeUrl(current, allowedHosts, lookup);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(url.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': 'HekayatMenNour/1.0 (offline-first studio; book discovery)', accept: 'application/json, text/plain;q=0.9' },
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new UnsafeUrlError('redirect without location');
      current = new URL(location, url).toString();
      continue; // the next loop validates the new host before it is fetched
    }
    if (!res.ok) throw new UnsafeUrlError(`upstream status ${res.status}`);
    const length = Number(res.headers.get('content-length') ?? '0');
    if (length && length > maxBytes) throw new UnsafeUrlError('response too large');
    const text = await res.text();
    if (text.length > maxBytes) throw new UnsafeUrlError('response too large');
    return { text, finalUrl: url.toString() };
  }
  throw new UnsafeUrlError('too many redirects');
}

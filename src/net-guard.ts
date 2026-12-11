import { lookup as dnsLookup } from 'node:dns/promises';

/**
 * Which addresses a live scan may connect to.
 *
 * A deployed site decides which URLs the scanner requests next (its script tags, source maps and redirects), so a
 * public site could otherwise point the scanner at the cloud metadata address, a router or a service on your own
 * machine. Every request is checked first: its host name is resolved, and the request is refused unless every
 * address it resolves to is public.
 *
 * Alternate spellings of an IPv4 address (2130706433, 0x7f000001, 0177.0.0.1, 127.1) need no extra handling here:
 * the URL parser turns them all into "127.0.0.1" before this code sees the host.
 *
 * The check returns the addresses it approved, and the live scan connects only to those (see pinned-http.ts), so a
 * DNS server that answers with a public address to the check and a private one to the connection (DNS rebinding)
 * gets nowhere: the name is never resolved a second time.
 */

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type Lookup = (host: string) => Promise<ResolvedAddress[]>;

export const defaultLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

function parseIPv4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** The 8 groups of an IPv6 address (a trailing dotted IPv4 part included), or null if it isn't one. */
function parseIPv6(text: string): number[] | null {
  let s = text.replace(/^\[|\]$/g, '').toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(':')) return null;
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) {
    const v4 = parseIPv4(s.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const group = (h: string) => (h ? h.split(':') : []);
  const head = group(halves[0]!);
  const rest = halves.length === 2 ? group(halves[1]!) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  const out: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(Number.parseInt(g, 16));
  }
  if (tail.length) out.splice(6, 2, ...tail);
  return out;
}

function isPublicIPv4([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return false; // "this network", private, loopback
  if (a === 100 && b! >= 64 && b! <= 127) return false; // carrier-grade NAT (100.64.0.0/10)
  if (a === 169 && b === 254) return false; // link-local, including the cloud metadata address
  if (a === 172 && b! >= 16 && b! <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  if (a! >= 224) return false; // multicast, reserved, broadcast
  return true;
}

function isPublicIPv6(g: number[]): boolean {
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  if (g.every((x) => x === 0)) return false; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPublicIPv4(v4(g[6]!, g[7]!)); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return isPublicIPv4(v4(g[6]!, g[7]!)); // ::a.b.c.d (deprecated)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicIPv4(v4(g[6]!, g[7]!)); // NAT64
  if (g[0] === 0x2002) return isPublicIPv4(v4(g[1]!, g[2]!)); // 6to4
  if ((g[0]! & 0xfe00) === 0xfc00) return false; // unique local (fc00::/7)
  if ((g[0]! & 0xffc0) === 0xfe80) return false; // link-local
  if ((g[0]! & 0xffc0) === 0xfec0) return false; // site-local (deprecated)
  if ((g[0]! & 0xff00) === 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0xdb8) return false; // documentation
  if (g[0] === 0x100 && g.slice(1, 4).every((x) => x === 0)) return false; // discard-only
  return true;
}

/** Is this literal IP address one anyone on the internet could reach? Null when `text` isn't an IP address. */
export function isPublicAddress(text: string): boolean | null {
  const v4 = parseIPv4(text);
  if (v4) return isPublicIPv4(v4);
  const v6 = parseIPv6(text);
  if (v6) return isPublicIPv6(v6);
  return null;
}

/** Names that always mean this machine, whatever DNS says. */
function isLocalName(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === 'localhost.localdomain';
}

export type HostCheck =
  /** `addresses` are the ones that were checked: a request must connect to one of them and nothing else. */
  | { kind: 'public'; addresses: ResolvedAddress[] }
  /** `addresses` is missing for names that always mean this computer (localhost), which are not looked up. */
  | { kind: 'private'; reason: string; addresses?: ResolvedAddress[] }
  /** The name doesn't resolve, so no request can reach it. */
  | { kind: 'unresolved'; reason: string };

/** Is `url`'s host public (every address it resolves to is public), private, or not resolvable? Never throws. */
export async function checkHost(url: URL, lookup: Lookup = defaultLookup): Promise<HostCheck> {
  const host = url.hostname;
  if (isLocalName(host)) return { kind: 'private', reason: `${host} is this computer` };
  const literal = isPublicAddress(host);
  if (literal !== null) {
    const bare = host.replace(/^\[|\]$/g, '');
    const addresses = [{ address: bare, family: bare.includes(':') ? 6 : 4 }];
    return literal
      ? { kind: 'public', addresses }
      : { kind: 'private', reason: `${host} is a private or local network address`, addresses };
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(host);
  } catch {
    return { kind: 'unresolved', reason: `${host} could not be resolved` };
  }
  if (!addresses.length) return { kind: 'unresolved', reason: `${host} could not be resolved` };
  const bad = addresses.find((a) => isPublicAddress(a.address) !== true);
  return bad
    ? { kind: 'private', reason: `${host} resolves to ${bad.address}, a private or local network address`, addresses }
    : { kind: 'public', addresses };
}

import * as dns from "node:dns/promises";
import * as net from "node:net";
import {
  Agent,
  fetch as undiciFetch,
  type RequestInit as UndiciRequestInit,
} from "undici";

/**
 * Error thrown when a user-supplied URL fails SSRF validation (disallowed
 * scheme, invalid syntax, private/loopback/link-local/metadata target, or
 * fail-closed DNS error).
 */
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

/**
 * Error thrown when a public hostname fails DNS resolution with `ENOTFOUND`,
 * allowing callers to surface a `FETCH_FAILED` fallback instead of an SSRF 400.
 */
export class DnsNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DnsNotFoundError";
  }
}

export interface ValidatedAddress {
  address: string;
  family: 4 | 6;
}

export interface ValidatedExternalTarget {
  url: URL;
  addresses: ValidatedAddress[];
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
]);

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number.parseInt(part, 10));
  if (
    parts.length !== 4 ||
    parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b, c] = parts;

  // 0.0.0.0/8 (current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT / RFC 6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.168.0.0/16 (RFC 1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;

  return false;
}

/**
 * Expands an IPv6 address (including compressed `::` and embedded IPv4
 * suffixes) into 8 16-bit hextets. Returns `null` if malformed.
 */
function parseIpv6Hextets(ip: string): number[] | null {
  const withoutZone = ip.toLowerCase().split("%")[0];
  if (!withoutZone) return null;

  let normalized = withoutZone;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split(".").map((o) => Number.parseInt(o, 10));
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];

  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;

  const missingCount =
    halves.length === 2 ? 8 - (left.length + right.length) : 0;
  const fullParts = [
    ...left,
    ...Array.from({ length: missingCount }, () => "0"),
    ...right,
  ];
  if (fullParts.length !== 8) return null;

  const hextets: number[] = [];
  for (const part of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    hextets.push(Number.parseInt(part, 16));
  }
  return hextets;
}

function isBlockedIpv6(ip: string): boolean {
  const hextets = parseIpv6Hextets(ip);
  if (!hextets) return true;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;

  // ::/96 (unspecified ::, loopback ::1, and deprecated IPv4-compatible IPv6)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) — check embedded IPv4 address
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0xffff
  ) {
    const ipv4 = `${(h6 >> 8) & 0xff}.${h6 & 0xff}.${(h7 >> 8) & 0xff}.${h7 & 0xff}`;
    return isBlockedIpv4(ipv4);
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (
    h0 === 0x0064 &&
    h1 === 0xff9b &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0
  ) {
    return true;
  }

  // 64:ff9b:1::/48 (NAT64 local-use)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
    return true;
  }

  // 100::/64 (Discard-Only)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
    return true;
  }

  // 2001::/32 (Teredo tunneling)
  if (h0 === 0x2001 && h1 === 0x0000) {
    return true;
  }

  // 2001:db8::/32 (Documentation)
  if (h0 === 0x2001 && h1 === 0x0db8) {
    return true;
  }

  // 2002::/16 (6to4 tunneling)
  if (h0 === 0x2002) {
    return true;
  }

  // fc00::/7 (Unique Local Addresses: fc00:: - fdff::)
  if ((h0 & 0xfe00) === 0xfc00) return true;

  // fe80::/10 (Link-Local: fe80:: - febf::)
  if ((h0 & 0xffc0) === 0xfe80) return true;

  // ff00::/8 (Multicast)
  if ((h0 & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Returns `true` if `ip` belongs to a loopback, private, link-local,
 * tunneling/translation, multicast, or otherwise reserved IPv4/IPv6 range.
 */
export function isBlockedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return true;
}

/**
 * Creates an `undici` `Agent` whose socket lookup is pinned to the
 * pre-validated IP addresses, preventing DNS rebinding (TOCTOU) between
 * validation and connection.
 */
export function createPinnedAgent(
  expectedHostname: string,
  addresses: ValidatedAddress[],
): Agent {
  const normalizedExpected = expectedHostname.toLowerCase();
  return new Agent({
    connect: {
      lookup(hostname, options, callback) {
        if (hostname.toLowerCase() !== normalizedExpected) {
          callback(
            new UnsafeUrlError(`Unexpected DNS lookup for ${hostname}`),
            "",
            4,
          );
          return;
        }
        if (options && typeof options === "object" && options.all) {
          callback(null, addresses);
          return;
        }
        const first = addresses[0];
        callback(null, first.address, first.family);
      },
    },
  });
}

/**
 * Performs an HTTP fetch using `undici`'s `fetch` when a pinned `undici` `Agent`
 * `dispatcher` is supplied (Node's global `fetch` uses an internal bundled `undici`
 * and throws `InvalidArgumentError: invalid onRequestStart method` if given an
 * `Agent` from the `undici` package). Falls back to `globalThis.fetch` otherwise.
 */
export async function pinnedFetch(
  url: string,
  init: RequestInit & { dispatcher?: Agent },
): Promise<Response> {
  if (init.dispatcher) {
    return undiciFetch(
      url,
      init as unknown as UndiciRequestInit,
    ) as unknown as Promise<Response>;
  }
  return fetch(url, init);
}

/**
 * Validates that `rawUrl` is a public HTTP(S) URL and does not resolve to
 * loopback, private, link-local, or cloud metadata IP addresses. Returns the
 * parsed URL along with its validated IP addresses for DNS pinning.
 *
 * @throws {UnsafeUrlError} when the URL is invalid, uses a disallowed scheme,
 *   targets a blocked hostname/IP, or fails DNS validation.
 * @throws {DnsNotFoundError} when DNS returns `ENOTFOUND`.
 */
export async function assertSafeExternalUrl(
  rawUrl: string,
): Promise<ValidatedExternalTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsafeUrlError("Please enter a valid URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeUrlError("URL must use http:// or https://");
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError("URLs with embedded credentials are not allowed");
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const unbracketedHost =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1)
      : rawHost;

  if (
    !unbracketedHost ||
    BLOCKED_HOSTNAMES.has(unbracketedHost) ||
    unbracketedHost.endsWith(".localhost") ||
    unbracketedHost.endsWith(".local") ||
    unbracketedHost.endsWith(".internal")
  ) {
    throw new UnsafeUrlError(
      "Access to local or internal hosts is not allowed",
    );
  }

  const ipFamily = net.isIP(unbracketedHost);
  if (ipFamily !== 0) {
    if (isBlockedIp(unbracketedHost)) {
      throw new UnsafeUrlError(
        "Access to private or loopback IP addresses is not allowed",
      );
    }
    return {
      url: parsed,
      addresses: [{ address: unbracketedHost, family: ipFamily as 4 | 6 }],
    };
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dns.lookup(unbracketedHost, { all: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOTFOUND") {
      throw new DnsNotFoundError("Target hostname could not be resolved");
    }
    throw new UnsafeUrlError("Unable to safely resolve target hostname");
  }

  if (!resolved || resolved.length === 0) {
    throw new UnsafeUrlError("Target hostname returned no DNS addresses");
  }

  const addresses: ValidatedAddress[] = [];
  for (const entry of resolved) {
    if (isBlockedIp(entry.address)) {
      throw new UnsafeUrlError(
        "URL resolves to a private or loopback IP address",
      );
    }
    addresses.push({
      address: entry.address,
      family: entry.family === 6 ? 6 : 4,
    });
  }

  return { url: parsed, addresses };
}

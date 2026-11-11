import { isIP } from 'node:net';

/**
 * Which IP addresses a webhook may be sent to. Anything that is not a plain public unicast address is refused:
 * loopback, private (RFC 1918), link-local (incl. the 169.254.169.254 cloud metadata address), CGNAT, multicast,
 * unspecified, reserved and documentation ranges, and the IPv6 equivalents. IPv6 forms that carry an IPv4 address
 * (IPv4-mapped `::ffff:a.b.c.d`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`) are judged by the IPv4 address inside.
 * Anything that cannot be parsed is refused.
 */
export interface AddressPolicyOptions {
  /** Development only: let loopback (127.0.0.0/8, ::1) through. Everything else stays refused. */
  allowLoopback?: boolean;
}

/** Returns why the address is refused, or null when it may be used. */
export function blockedAddressReason(address: string, options: AddressPolicyOptions = {}): string | null {
  const family = isIP(address);
  const reason =
    family === 4 ? blockedIpv4(parseIpv4(address)) : family === 6 ? blockedIpv6(parseIpv6(address)) : 'invalid_address';
  if (reason === 'loopback' && options.allowLoopback) return null;
  return reason;
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return octets.some((octet) => Number.isNaN(octet) || octet > 255) ? null : octets;
}

function blockedIpv4(octets: number[] | null): string | null {
  if (!octets) return 'invalid_address';
  const [a, b, c] = octets;
  if (a === 0) return 'unspecified';
  if (a === 10) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
  if (a === 127) return 'loopback';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return 'reserved';
  if (a === 192 && b === 88 && c === 99) return 'reserved';
  if (a === 192 && b === 168) return 'private';
  if (a === 198 && (b === 18 || b === 19)) return 'reserved';
  if (a === 198 && b === 51 && c === 100) return 'reserved';
  if (a === 203 && b === 0 && c === 113) return 'reserved';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  return null;
}

/** Expands any IPv6 text form (`::`, embedded dotted IPv4) to its 8 groups, or null if it is malformed. */
function parseIpv6(address: string): number[] | null {
  let text = address.toLowerCase();
  if (text.includes('%')) return null; // zone ids make no sense for a remote host
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    text = `${text.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groupsOf = (part: string) => (part === '' ? [] : part.split(':'));
  const head = groupsOf(halves[0]);
  const rest = halves.length === 2 ? groupsOf(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  const values = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN));
  return values.length === 8 && !values.some(Number.isNaN) ? values : null;
}

function embeddedIpv4(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function blockedIpv6(g: number[] | null): string | null {
  if (!g) return 'invalid_address';
  const zeros = (from: number, to: number) => g.slice(from, to).every((group) => group === 0);

  if (zeros(0, 8)) return 'unspecified';
  if (zeros(0, 7) && g[7] === 1) return 'loopback';
  if (zeros(0, 5) && g[5] === 0xffff) return blockedIpv4(embeddedIpv4(g[6], g[7])); // ::ffff:a.b.c.d
  if (zeros(0, 6)) return 'reserved'; // ::a.b.c.d (deprecated IPv4-compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b) {
    // 64:ff9b::/96 translates to the IPv4 address inside; 64:ff9b:1::/48 is local-use.
    return zeros(2, 6) ? blockedIpv4(embeddedIpv4(g[6], g[7])) : 'reserved';
  }
  if (g[0] === 0x100 && zeros(1, 4)) return 'reserved'; // 100::/64 discard-only
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return 'reserved'; // Teredo, documentation
  if (g[0] === 0x2002) return blockedIpv4(embeddedIpv4(g[1], g[2])); // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return 'private'; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return 'link_local';
  if ((g[0] & 0xffc0) === 0xfec0) return 'private'; // deprecated site-local
  if ((g[0] & 0xff00) === 0xff00) return 'multicast';
  return null;
}

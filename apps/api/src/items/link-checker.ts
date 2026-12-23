/**
 * US-903: does an outside link (a design file) answer? The platform asks
 * once, with a HEAD request, and keeps only whether it answered. It never
 * signs in, follows a redirect, reads the content or stores the file.
 *
 * The address is typed by a person, so the request is guarded: https on the
 * standard port only, and only to public addresses. The host is resolved
 * once, every address it resolves to is checked, and the request goes to the
 * address that was checked, so a second lookup can't point it elsewhere.
 */
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

export interface LinkAnswer {
  ok: boolean;
  /** NOT_HTTPS, PRIVATE_ADDRESS, NOT_FOUND, TIMEOUT, NO_ANSWER or HTTP_<status>. */
  reason?: string;
  status?: number;
}

export interface LinkChecker {
  check(url: string): Promise<LinkAnswer>;
}

/** Addresses the platform never calls: private, loopback, link-local, reserved. */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  // An IPv4 address written as IPv6 (::ffff:10.0.0.1 or ::ffff:a00:1) is judged as IPv4.
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (dotted) return isPublicAddress(dotted[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex) {
    const [hi, lo] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
    return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return !BLOCKED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Only https, on the standard port, with a host name or public address. */
export function parseCheckable(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password) return null;
  return url;
}

/** Any answer below 400 counts, and so does "sign in first": the address is there. */
function answer(status: number): LinkAnswer {
  return status < 400 || status === 401 || status === 403 ? { ok: true, status } : { ok: false, reason: `HTTP_${status}`, status };
}

export class HttpLinkChecker implements LinkChecker {
  constructor(private readonly timeoutMs = 5000) {}

  async check(raw: string): Promise<LinkAnswer> {
    const url = parseCheckable(raw);
    if (!url) return { ok: false, reason: 'NOT_HTTPS' };
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let addresses: { address: string; family: number }[];
    try {
      addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
    } catch {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return { ok: false, reason: 'PRIVATE_ADDRESS' };
    const pinned = addresses[0];

    return new Promise<LinkAnswer>((resolve) => {
      const req = request(
        {
          method: 'HEAD',
          host,
          servername: isIP(host) ? undefined : host,
          port: 443,
          path: `${url.pathname}${url.search}`,
          headers: { 'user-agent': 'DeliveryPlatform-LinkCheck/1' },
          timeout: this.timeoutMs,
          // The request goes to the address checked above, never a new lookup.
          lookup: (_h, options, callback) => {
            if ((options as { all?: boolean }).all) {
              (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [pinned]);
            } else {
              callback(null, pinned.address, pinned.family);
            }
          },
        },
        (res) => {
          res.resume();
          resolve(answer(res.statusCode ?? 0));
        },
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, reason: 'TIMEOUT' });
      });
      req.on('error', () => resolve({ ok: false, reason: 'NO_ANSWER' }));
      req.end();
    });
  }
}

/**
 * Stand-in for tests and local development: calls nothing. Hosts ending in
 * .invalid or .test don't answer; others do.
 */
export class FakeLinkChecker implements LinkChecker {
  readonly asked: string[] = [];

  async check(raw: string): Promise<LinkAnswer> {
    this.asked.push(raw);
    const url = parseCheckable(raw);
    if (!url) return { ok: false, reason: 'NOT_HTTPS' };
    if (!isIP(url.hostname) && /\.(invalid|test)$/i.test(url.hostname)) return { ok: false, reason: 'NOT_FOUND' };
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')) && !isPublicAddress(url.hostname.replace(/^\[|\]$/g, ''))) {
      return { ok: false, reason: 'PRIVATE_ADDRESS' };
    }
    return { ok: true, status: 200 };
  }
}

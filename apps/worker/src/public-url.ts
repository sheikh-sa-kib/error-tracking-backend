import { lookup } from 'node:dns/promises';
import { BlockList, isIPv6 } from 'node:net';

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const) {
  blocked.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  blocked.addSubnet(net, bits, 'ipv6');
}

/** True for an https URL whose host resolves only to public addresses. */
// shortcut: fetch resolves the name again (DNS rebinding); pin the address if this ever guards real secrets
export async function isPublicHttpsUrl(raw: string): Promise<boolean> {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
    return addresses.every((a) => !blocked.check(a.address, isIPv6(a.address) ? 'ipv6' : 'ipv4'));
  } catch {
    return false;
  }
}

import { lookup } from 'node:dns'
import { BlockList, isIP, type LookupFunction } from 'node:net'

/**
 * Customers choose the URLs we call, so without a guard an endpoint such as
 * http://169.254.169.254/ would make our server fetch its own cloud credentials.
 */
const blocked = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4')

// For IPv6, allow only global unicast, then carve out ranges that can embed or tunnel IPv4.
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  blocked.addSubnet(net, bits, 'ipv6')
}

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip)
  if (family === 4) return !blocked.check(ip, 'ipv4')
  if (family === 6) return globalV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6')
  return false
}

export class BlockedTargetError extends Error {
  override name = 'BlockedTargetError'
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '')
const portOf = (url: URL) => url.port || (url.protocol === 'https:' ? '443' : '80')

export function isAllowlisted(url: URL, allowlist: ReadonlySet<string>): boolean {
  return allowlist.has(`${hostOf(url)}:${portOf(url)}`)
}

/** Cheap check when an endpoint is saved. DNS is checked at connect time, below. */
export function assertTargetUrl(url: URL, allowlist: ReadonlySet<string>): void {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BlockedTargetError('URL must be http or https')
  if (url.username || url.password) throw new BlockedTargetError('URL must not contain credentials')
  if (isAllowlisted(url, allowlist)) return
  const host = hostOf(url)
  if (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && !isPublicAddress(host))) {
    throw new BlockedTargetError('URL points to a private network address')
  }
}

/**
 * Passed to the socket as its resolver, so the address checked is the address
 * connected to. Resolving first and connecting after would leave a gap for DNS
 * rebinding: public on the first lookup, 127.0.0.1 on the second.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0)
    const bad = addresses.find((a) => !isPublicAddress(a.address))
    const first = addresses[0]
    if (bad || !first) {
      return callback(new BlockedTargetError(`${hostname} resolves to a private network address`), '', 0)
    }
    if (options.all) callback(null, addresses)
    else callback(null, first.address, first.family)
  })
}

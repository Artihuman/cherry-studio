/**
 * L4: device-side minimal hardening, with exact restore.
 *
 * The guard needs the guest to send traffic to the host proxy, and that means writing global
 * settings. Whatever was there before must come back exactly: leaving `http_proxy` pointing at a
 * closed port turns the emulator into "offline" until someone notices, which is a worse outage
 * than the one the guard is preventing.
 *
 * Private DNS is only touched in strict mode; default runs leave it alone.
 */

export interface DeviceGuardSnapshot {
  /** `settings get global http_proxy` verbatim: `null`, `:0`, or `host:port`. */
  httpProxy: string | null
  privateDnsMode: string | null
  privateDnsSpecifier: string | null
  /** Package that resolved the VIEW intent at open time; force-stopped when a hop escapes. */
  browserPackage: string | null
}

/** The guest's alias for the host loopback. 127.0.0.1 inside the guest is the guest itself. */
export const EMULATOR_HOST_ALIAS = '10.0.2.2'

export function planProxyEnable(port: number): string {
  return `settings put global http_proxy ${EMULATOR_HOST_ALIAS}:${port}`
}

/**
 * `settings delete` is the only faithful restore for an unset value. Writing `:0` is the "no
 * proxy" marker Android itself uses, and is correct when that is what was there.
 */
export function planProxyRestore(original: string | null): string {
  const value = original?.trim() ?? ''
  if (!value || value === 'null') return 'settings delete global http_proxy'
  return `settings put global http_proxy ${value}`
}

export function planPrivateDnsEnable(specifier: string): string[] {
  return [`settings put global private_dns_mode hostname`, `settings put global private_dns_specifier ${specifier}`]
}

export function planPrivateDnsRestore(mode: string | null, specifier: string | null): string[] {
  const commands: string[] = []
  const restoreValue = (key: string, value: string | null) => {
    const trimmed = value?.trim() ?? ''
    if (!trimmed || trimmed === 'null') commands.push(`settings delete global ${key}`)
    else commands.push(`settings put global ${key} ${trimmed}`)
  }
  restoreValue('private_dns_mode', mode)
  restoreValue('private_dns_specifier', specifier)
  return commands
}

/** `settings get` prints the literal string `null` for an unset key. */
export function normalizeSettingsValue(raw: string | null | undefined): string | null {
  const value = raw?.trim() ?? ''
  if (!value || value === 'null') return null
  return value
}

export function isProxyRestored(current: string | null, snapshot: string | null): boolean {
  return normalizeSettingsValue(current) === normalizeSettingsValue(snapshot)
}

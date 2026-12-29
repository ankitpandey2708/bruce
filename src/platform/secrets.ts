// Secrets in the system's own store: the Keychain on macOS, Credential Manager on Windows. A secret is named
// "service/account" (TOKEN_KEYCHAIN in config.env); its value is never logged, never written to a file, and never put
// in a program's arguments (on macOS it goes to `security` on its input, which `ps` cannot see).
//
// macOS keeps using /usr/bin/security: an item it made is read again without a password window (the item trusts
// `security`), an item saved by the person with `security add-generic-password` reads the same way, and a keychain file
// can be named (a sandbox whose HOME cannot find the login keychain). Windows uses @napi-rs/keyring.

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

export type SecretRef = { service: string; account: string; file?: string }

const WIN = process.platform === 'win32'

/** "service/account" (and the keychain file, macOS only), or null when it is not plain letters, digits and . @ - _ */
export function secretRef(spec: string | undefined, file?: string): SecretRef | null {
  const m = (spec ?? '').match(/^([\w.@-]{1,80})\/([\w.@-]{1,80})$/)
  return m ? { service: m[1]!, account: m[2]!, ...(file ? { file } : {}) } : null
}

type Entry = { getPassword(): string | null; setPassword(v: string): void; deletePassword(): boolean }
let keyring: { Entry: new (service: string, account: string) => Entry } | undefined
const entry = (r: SecretRef): Entry => {
  keyring ??= createRequire(import.meta.url)('@napi-rs/keyring')
  return new keyring!.Entry(r.service, r.account)
}

const security = (args: string[], input?: string): string | null => {
  try {
    return execFileSync('/usr/bin/security', args, { encoding: 'utf8', timeout: 10_000, input, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'ignore'] })
  } catch { return null }
}

/** The secret's value, or null when there is none (or the store could not be read). */
export function readSecret(r: SecretRef): string | null {
  if (WIN) { try { return entry(r).getPassword() ?? null } catch { return null } }
  const out = security(['find-generic-password', '-s', r.service, '-a', r.account, '-w', ...(r.file ? [r.file] : [])])
  return out == null ? null : out.replace(/\n$/, '')
}

/** Saves (or replaces) a secret. Values are one line of printable characters, no quotes or backslashes. */
export function saveSecret(r: SecretRef, value: string): boolean {
  if (!/^[\x20-\x7e]+$/.test(value) || /["\\]/.test(value) || !secretRef(`${r.service}/${r.account}`)) return false
  if (WIN) { try { entry(r).setPassword(value); return true } catch { return false } }
  // security's own command mode, on its input: the value never shows in the process list
  return security(['-i'], `add-generic-password -U -s "${r.service}" -a "${r.account}" -w "${value}"${r.file ? ` "${r.file.replace(/["\\]/g, '')}"` : ''}\n`) != null
    && readSecret(r) === value
}

/** Deletes a secret; true = there was one. */
export function deleteSecret(r: SecretRef): boolean {
  if (WIN) { try { return entry(r).deletePassword() } catch { return false } }
  return security(['delete-generic-password', '-s', r.service, '-a', r.account, ...(r.file ? [r.file] : [])]) != null
}

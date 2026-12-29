// Old chats on Windows. WhatsApp for Windows keeps its messages encrypted on disk, and only its own code reads them,
// so they are read through the app itself: its debugging port (127.0.0.1, turned on by the old-chats step, see
// checklist task 54) lets us ask the running app for its chats, contacts and messages, loading older ones the way
// scrolling up in a chat does. What it hands over is written as the same database WhatsApp for Mac keeps
// (ChatStorage.sqlite: ZWACHATSESSION, ZWAMESSAGE, ...), so src/lib/history.ts answers every question the same way
// on both systems. Files (photos, voice notes, documents) are downloaded by the bridge's own WhatsApp link with the
// key and server path the app holds, as on the Mac.
//
// Nothing here sends a message, marks anything read, or changes the app: it only reads what the app has loaded.

import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import type { Copier } from './history.ts'

export const WA_DEBUG_PORT = 9250

export const POLICY_KEY = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'
export const POLICY_NAME = 'WhatsApp.Root.exe'
export const POLICY_VALUE = `--remote-debugging-port=${WA_DEBUG_PORT} --remote-allow-origins=http://127.0.0.1:${WA_DEBUG_PORT}`

const ps = (command: string): { status: number; out: string } => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  return { status: r.status ?? 1, out: (r.stdout ?? '').trim() }
}

/** WhatsApp for Windows's package family name (from the Microsoft Store), or null when it is not installed. */
export function whatsAppPackage(): string | null {
  const r = ps("(Get-AppxPackage -Name '5319275A.WhatsAppDesktop' | Select-Object -First 1).PackageFamilyName")
  return r.status === 0 && r.out ? r.out : null
}

/** The policy value as it stands (null = not set). reg.exe: quick enough to ask often. */
export function policyValue(): string | null {
  const r = spawnSync('reg.exe', ['query', POLICY_KEY.replace(/^HKLM:\\/, 'HKLM\\'), '/v', POLICY_NAME], { encoding: 'utf8', windowsHide: true, timeout: 10_000 })
  const m = r.status === 0 ? /REG_SZ\s+(.+?)\s*$/m.exec(r.stdout ?? '') : null
  return m ? m[1]! : null
}

/** Does WhatsApp's page answer on its debugging port? */
export async function appAnswers(port = WA_DEBUG_PORT): Promise<boolean> {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json() as { type: string; url: string }[]
    return list.some(t => t.type === 'page' && t.url.startsWith('https://web.whatsapp.com'))
  } catch { return false }
}
const APPLE_EPOCH = 978307200

/**
 * WhatsApp for Windows opened, if its page is not up, and minimized at once: the app only loads its chats with a
 * window (its sign-in start runs it windowless), and minimized it keeps them and stays connected. true = its page answers.
 */
export async function openWhatsAppMinimized(o: { family?: string | null; waitMs?: number } = {}): Promise<boolean> {
  if (await appAnswers()) return true
  const family = o.family ?? whatsAppPackage()
  if (!family) return false
  spawnSync('explorer.exe', [`shell:AppsFolder\\${family}!App`], { windowsHide: true })
  const minimize = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);'
    for ($i = 0; $i -lt 40; $i++) {
      $p = Get-Process -Name 'WhatsApp.Root' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
      if ($p) { [W.U]::ShowWindow($p.MainWindowHandle, 6) | Out-Null; exit 0 }
      Start-Sleep -Milliseconds 250
    }
    exit 1`
  ps(minimize)
  const until = Date.now() + (o.waitMs ?? 60_000)
  while (Date.now() < until) {
    if (await appAnswers()) return true
    await new Promise(r => setTimeout(r, 2000))
  }
  return false
}

/** Reads through the app; when WhatsApp is closed, opens it minimized first (at most once every `gapMs`). */
export function appReader(o: { gapMs?: number; open?: () => Promise<boolean>; read?: () => Promise<AppExport> } = {}): () => Promise<AppExport> {
  let triedAt = 0
  const read = o.read ?? (() => appExport()), open = o.open ?? (() => openWhatsAppMinimized())
  return async () => {
    try { return await read() } catch (e) {
      if (!/ECONNREFUSED|fetch failed|no WhatsApp page/i.test(String((e as Error)?.message ?? e)) || Date.now() - triedAt < (o.gapMs ?? 5 * 60_000)) throw e
      triedAt = Date.now()
      if (!await open()) throw e
      return read()
    }
  }
}

export type AppExport = {
  chats: { jid: string; name: string; kind: 'person' | 'group' | 'community'; t?: number; unread?: number; archived?: boolean }[]
  members: { chat: string; jid: string; name?: string; push?: string; active?: boolean }[]
  pushNames: { jid: string; name: string }[]
  msgs: {
    chat: string; id: string; fromMe: boolean; t: number; type: string; text?: string; author?: string; push?: string; gif?: boolean
    media?: { key: string; path?: string; url?: string; mime?: string; size?: number; sha?: string; name?: string }
  }[]
}

/** The app's message types as WhatsApp for Mac numbers them (src/lib/history.ts TYPE_LABEL, MEDIA_KIND). */
const TYPE: Record<string, number> = {
  chat: 0, image: 1, video: 2, ptt: 3, audio: 3, vcard: 4, multi_vcard: 4, location: 5, document: 8,
  gp2: 10, notification: 10, notification_template: 10, e2e_notification: 10, call_log: 10, revoked: 14, sticker: 15,
}
const SESSION = { person: 0, group: 1, community: 4 } as const

/** A length-delimited protobuf field: WhatsApp for Mac keeps the media key (field 1) and server path (field 4) this way. */
const pbField = (n: number, bytes: Buffer): Buffer => {
  const len: number[] = []
  let v = bytes.length
  do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; len.push(b) } while (v)
  return Buffer.concat([Buffer.from([(n << 3) | 2, ...len]), bytes])
}

/** Writes what the app handed over as a ChatStorage.sqlite at `file` (replaced if there). */
export function writeChatStorage(exp: AppExport, file: string): void {
  rmSync(file, { force: true })
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER,
        ZREMOVED INTEGER, ZARCHIVED INTEGER, ZUNREADCOUNT INTEGER, ZLASTMESSAGE INTEGER, ZLASTMESSAGEDATE REAL, ZLASTMESSAGETEXT TEXT);
      CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZMEMBERJID TEXT, ZCONTACTNAME TEXT,
        ZFIRSTNAME TEXT, ZISACTIVE INTEGER);
      CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT);
      CREATE TABLE ZWAMEDIAITEM (Z_PK INTEGER PRIMARY KEY, ZMEDIALOCALPATH TEXT, ZTITLE TEXT, ZMEDIAKEY BLOB, ZMEDIAURL TEXT,
        ZMETADATA BLOB, ZVCARDNAME TEXT, ZVCARDSTRING TEXT, ZFILESIZE INTEGER);
      CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZMESSAGEDATE REAL, ZTEXT TEXT, ZISFROMME INTEGER,
        ZMESSAGETYPE INTEGER, ZSTANZAID TEXT, ZGROUPMEMBER INTEGER, ZMEDIAITEM INTEGER, ZPUSHNAME TEXT);
      CREATE INDEX msg_chat ON ZWAMESSAGE (ZCHATSESSION, ZMESSAGEDATE);
      CREATE INDEX msg_stanza ON ZWAMESSAGE (ZSTANZAID);`)
    db.exec('BEGIN')
    const chatPk = new Map<string, number>()
    const addChat = db.prepare('INSERT INTO ZWACHATSESSION (ZCONTACTJID, ZPARTNERNAME, ZSESSIONTYPE, ZREMOVED, ZARCHIVED, ZUNREADCOUNT) VALUES (?,?,?,0,?,?)')
    for (const c of exp.chats) {
      if (chatPk.has(c.jid)) continue
      chatPk.set(c.jid, Number(addChat.run(c.jid, c.name || null, SESSION[c.kind] ?? 0, c.archived ? 1 : 0, c.unread ?? 0).lastInsertRowid))
    }
    const memberPk = new Map<string, number>()
    const addMember = db.prepare('INSERT INTO ZWAGROUPMEMBER (ZCHATSESSION, ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME, ZISACTIVE) VALUES (?,?,?,?,?)')
    const member = (chat: string, jid: string, name?: string | null, active = true): number | null => {
      const pk = chatPk.get(chat)
      if (pk == null) return null
      const k = `${chat} ${jid}`
      if (!memberPk.has(k)) memberPk.set(k, Number(addMember.run(pk, jid, name || null, null, active ? 1 : 0).lastInsertRowid))
      return memberPk.get(k)!
    }
    for (const m of exp.members) member(m.chat, m.jid, m.name, m.active !== false)
    const addPush = db.prepare('INSERT INTO ZWAPROFILEPUSHNAME (ZJID, ZPUSHNAME) VALUES (?,?)')
    const pushed = new Set<string>()
    for (const p of [...exp.pushNames, ...exp.members.filter(m => m.push).map(m => ({ jid: m.jid, name: m.push! }))]) {
      if (!p.name || pushed.has(p.jid)) continue
      pushed.add(p.jid)
      addPush.run(p.jid, p.name)
    }
    const addMedia = db.prepare('INSERT INTO ZWAMEDIAITEM (ZTITLE, ZMEDIAKEY, ZMEDIAURL, ZMETADATA, ZVCARDNAME, ZVCARDSTRING, ZFILESIZE) VALUES (?,?,?,?,?,?,?)')
    const addMsg = db.prepare('INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZMESSAGEDATE, ZTEXT, ZISFROMME, ZMESSAGETYPE, ZSTANZAID, ZGROUPMEMBER, ZMEDIAITEM, ZPUSHNAME) VALUES (?,?,?,?,?,?,?,?,?)')
    const seen = new Set<string>()
    for (const m of [...exp.msgs].sort((a, b) => a.t - b.t)) {
      const chat = chatPk.get(m.chat)
      if (chat == null || seen.has(`${m.chat} ${m.id}`)) continue
      seen.add(`${m.chat} ${m.id}`)
      const type = m.type === 'video' && m.gif ? 11 : TYPE[m.type] ?? 0
      let media: number | null = null
      if (m.media?.key) {
        const key = Buffer.from(m.media.key, 'base64')
        addMedia.run(m.media.name ?? null, pbField(1, key), m.media.url ?? null,
          m.media.path ? pbField(4, Buffer.from(m.media.path, 'utf8')) : null, m.media.sha ?? null, m.media.mime ?? null, m.media.size ?? null)
        media = Number((db.prepare('SELECT last_insert_rowid() id').get() as any).id)
      }
      const gm = m.author && !m.fromMe ? member(m.chat, m.author) : null
      addMsg.run(chat, m.t - APPLE_EPOCH, m.text || null, m.fromMe ? 1 : 0, type, m.id, gm, media, m.push ?? null)
    }
    db.exec(`UPDATE ZWACHATSESSION SET
      ZLASTMESSAGE = (SELECT Z_PK FROM ZWAMESSAGE m WHERE m.ZCHATSESSION = ZWACHATSESSION.Z_PK ORDER BY ZMESSAGEDATE DESC, Z_PK DESC LIMIT 1),
      ZLASTMESSAGEDATE = (SELECT MAX(ZMESSAGEDATE) FROM ZWAMESSAGE m WHERE m.ZCHATSESSION = ZWACHATSESSION.Z_PK)`)
    // a chat the app knows but has no loaded message of keeps the app's own last-activity time
    const late = db.prepare('UPDATE ZWACHATSESSION SET ZLASTMESSAGEDATE = ? WHERE Z_PK = ? AND ZLASTMESSAGEDATE IS NULL')
    for (const c of exp.chats) if (c.t) late.run(c.t - APPLE_EPOCH, chatPk.get(c.jid)!)
    db.exec('COMMIT')
  } finally { db.close() }
}

export const APP_NOT_OPEN = 'WhatsApp for Windows is not open on the PC (old chats are read through it). He opens WhatsApp on his PC, then it works. Replies to him still work. Tell him in one line'

/** A history copier (src/lib/history.ts) that builds the database from an export; same export as last time = unchanged. */
export const exportCopier = (read: () => Promise<AppExport>): Copier => async (_src, tmp, prevStamp) => {
  let exp: AppExport
  try { exp = await read() } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    return { error: /ECONNREFUSED|fetch failed|no WhatsApp page/i.test(msg) ? APP_NOT_OPEN : `WhatsApp for Windows did not answer: ${msg.slice(0, 160)}` }
  }
  const stamp = createHash('sha256').update(JSON.stringify(exp)).digest('hex')
  if (prevStamp && stamp === prevStamp) return { stamp, unchanged: true }
  try { writeChatStorage(exp, tmp) } catch (e) { return { error: `could not write the chats: ${(e as Error).message}` } }
  return { stamp }
}

/**
 * Runs in the WhatsApp app's page. Loads older messages of the chats with the most recent activity until each holds
 * `depth` messages (or has no older ones), within `budgetMs`, then hands back chats, members, names and messages.
 */
const PAGE_EXPORT = (depth: number, budgetMs: number, maxChats: number) => `(async () => {
  const C = window.require('WAWebCollections'), L = window.require('WAWebChatLoadMessages')
  const ser = x => x?._serialized ?? (typeof x === 'string' ? x : undefined)
  const contacts = new Map(C.Contact._models.map(c => [ser(c.id), c]))
  const nameOf = jid => { const c = contacts.get(jid); return c?.name || c?.verifiedName || undefined }
  const chats = C.Chat._models.filter(c => { const j = ser(c.id) ?? ''; return !/@(broadcast|newsletter)$/.test(j) && j !== 'status@broadcast' })
    .sort((a, b) => (b.t ?? 0) - (a.t ?? 0)).slice(0, ${maxChats})
  const until = Date.now() + ${budgetMs}
  for (const chat of chats) {
    for (let i = 0; i < 20 && Date.now() < until; i++) {
      if (chat.noEarlierMsgs || (chat.msgs?._models?.length ?? 0) >= ${depth}) break
      try { const got = await L.loadEarlierMsgs({ chat }); if (!got || !got.length) break } catch { break }
    }
  }
  const out = { chats: [], members: [], pushNames: [], msgs: [] }
  for (const chat of chats) {
    const jid = ser(chat.id), g = chat.groupMetadata
    const kind = chat.id?.server === 'g.us' ? (g?.isParentGroup ? 'community' : 'group') : 'person'
    const c = contacts.get(jid)
    out.chats.push({ jid, kind, t: chat.t, unread: chat.unreadCount ?? 0, archived: !!chat.archive,
      name: chat.name || chat.formattedTitle || c?.name || c?.pushname || jid.split('@')[0] })
    for (const p of g?.participants?._models ?? []) { const pj = ser(p.id); out.members.push({ chat: jid, jid: pj, name: nameOf(pj), push: contacts.get(pj)?.pushname || undefined }) }
    for (const m of chat.msgs?._models ?? []) {
      const media = m.mediaKey ? { key: m.mediaKey, path: m.directPath || undefined, url: m.deprecatedMms3Url || undefined, mime: m.mimetype || undefined,
        size: m.size || undefined, sha: m.filehash || undefined, name: m.filename || undefined } : undefined
      const text = m.type === 'chat' ? m.body : m.caption
      out.msgs.push({ chat: jid, id: m.id?.id, fromMe: !!m.id?.fromMe, t: m.t, type: m.type, gif: !!m.isGif || undefined,
        text: typeof text === 'string' && text ? text : undefined, author: ser(m.author), push: m.notifyName || undefined, media })
    }
  }
  for (const c of C.Contact._models) if (c.pushname) out.pushNames.push({ jid: ser(c.id), name: c.pushname })
  return out
})()`

/** Asks the running WhatsApp app (its debugging port on 127.0.0.1) for its chats; see PAGE_EXPORT. */
export async function appExport(o: { port?: number; depth?: number; budgetMs?: number; maxChats?: number; timeoutMs?: number } = {}): Promise<AppExport> {
  const port = o.port ?? WA_DEBUG_PORT
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json() as { type: string; url: string; webSocketDebuggerUrl: string }[]
  const page = list.find(t => t.type === 'page' && t.url.startsWith('https://web.whatsapp.com'))
  if (!page) throw new Error('no WhatsApp page (the app is running in the background only)')
  if (!/^ws:\/\/127\.0\.0\.1:\d+\//.test(page.webSocketDebuggerUrl)) throw new Error('unexpected debugging address')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try {
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('could not connect to the WhatsApp page')) })
    const expression = PAGE_EXPORT(o.depth ?? 200, o.budgetMs ?? 20_000, o.maxChats ?? 400)
    return await new Promise<AppExport>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the WhatsApp page took too long')), o.timeoutMs ?? 60_000)
      ws.onmessage = e => {
        const m = JSON.parse(String(e.data))
        if (m.id !== 1) return
        clearTimeout(timer)
        if (m.result?.exceptionDetails) reject(new Error(`the WhatsApp page refused: ${String(m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text).split('\n')[0]!.slice(0, 160)}`))
        else resolve(m.result.result.value as AppExport)
      }
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    })
  } finally { ws.close() }
}

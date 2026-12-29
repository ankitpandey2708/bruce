// Closing a Chromium browser the way it saves what it holds (cookies, the session): DevTools' Browser.close on its
// loopback debugging port. macOS also lets SIGTERM do this; on Windows a signal ends the process at once, so this is
// the only clean way to close a headless one (a windowed one also closes cleanly on taskkill without /F).

/** Asks the browser on 127.0.0.1:port to close; true = it took the request. */
export async function closeChrome(port: number, timeoutMs = 5000): Promise<boolean> {
  let ws: WebSocket | undefined
  try {
    const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })).json() as { webSocketDebuggerUrl?: string }
    const url = v.webSocketDebuggerUrl
    if (!url || !/^ws:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return false
    const sock = new WebSocket(url)
    ws = sock
    return await new Promise<boolean>(resolve => {
      const t = setTimeout(() => resolve(false), timeoutMs)
      sock.onopen = () => sock.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
      sock.onmessage = e => { if (JSON.parse(String(e.data)).id === 1) { clearTimeout(t); resolve(true) } }
      sock.onclose = () => { clearTimeout(t); resolve(true) } // it closed before answering: that is a yes too
      sock.onerror = () => { clearTimeout(t); resolve(false) }
    })
  } catch { return false } finally { try { ws?.close() } catch {} }
}

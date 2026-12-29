// The same words on both systems, with this computer's name in them: "this Mac" on macOS, "this PC" on Windows.
// Text written for the Mac (the session's rules, the bridge's own notices) goes through pcWords on Windows; a part
// only one system has sits between <!-- os: mac --> (or windows) and <!-- /os --> in a template.

/** On Windows: Mac → PC (WhatsApp for Mac → WhatsApp for Windows). macOS: the text as it is. */
export function pcWords(text: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return text
  return text.replace(/\bWhatsApp for Mac\b/g, 'WhatsApp for Windows').replace(/\bMacs\b/g, 'PCs').replace(/\bMac\b/g, 'PC')
}

/** A template for this system: the other system's marked parts out, the marks out, then pcWords. */
export function forOs(text: string, platform: NodeJS.Platform = process.platform): string {
  const mine = platform === 'win32' ? 'windows' : 'mac'
  const kept = text.replace(/<!-- os: (mac|windows) -->\n?([\s\S]*?)<!-- \/os -->\n?/g, (_, os: string, body: string) => (os === mine ? body : ''))
  return pcWords(kept, platform)
}

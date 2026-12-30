// A fixed install, the same on every system, for the background-job tests (paths are written with / and compared with /).
import type { KitConfig } from '../scripts/kit-config.ts'

export const CONF: KitConfig = {
  KIT_DIR: '/Users/sam/.bruce/current', CLAUDE_WA_STATE: '/Users/sam/.bruce/state', CLAUDE_WA_PORT: '4517', CLAUDE_WA_TMUX_NAME: 'bruce',
  LABEL_PREFIX: 'local.bruce', NODE_BIN: '/opt/homebrew/opt/node@24/bin/node', CLAUDE_BIN: '/Users/sam/.local/bin/claude',
  TMUX_BIN: '/opt/homebrew/bin/tmux', WHISPER_BIN: '', FFMPEG_BIN: '', WHISPER_MODEL: '/Users/sam/models/whisper/m.bin',
  HOME_DIR: '/Users/sam/.bruce/home', HELPER_BIN: '/Users/sam/.bruce/bin/wa-history-copy', LAUNCHD_DIR: '/Users/sam/.bruce/launchd',
  APP_DIR: '/Users/sam/.bruce', STANDIN: '', BROWSER: 'headless', BROWSER_PORT: '9230', TOKEN_KEYCHAIN: '', TOKEN_KEYCHAIN_FILE: '',
  CLAUDE_CONFIG_DIR: '', NO_COUNT: '',
}

/** serviceEnv() reads HOME and the user name from this machine: the same fixed ones on every system. */
export const ENV = { HOME: '/Users/sam', USER: 'sam', LOGNAME: 'sam', PATH: '/opt/homebrew/opt/node@24/bin:/usr/bin:/bin' }

export const slash = (s: string) => s.replace(/\\/g, '/')

/** The values that come from the machine running the test, out of a launchd file: HOME, USER, LOGNAME and PATH (and
 *  USERPROFILE, which only Windows has, left out). */
export const neutral = (plist: string) => slash(plist).replace(/<key>USERPROFILE<\/key><string>[^<]*<\/string>/g, '').replace(/<key>(HOME|USER|LOGNAME|PATH)<\/key><string>[^<]*<\/string>/g, '<key>$1</key><string>{$1}</string>')

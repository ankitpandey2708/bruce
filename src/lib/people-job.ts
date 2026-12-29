// People notes: the nightly background job, in the shape scripts/kit-config.ts writes its other jobs.
// It runs `node scripts/people.ts refresh` once a night (and on wake, if the computer slept through the time).
// With the part switched off the script does nothing at all, so the job can stay loaded either way.
//
// Only types are imported from kit-config.ts: kit-config.ts calls peopleJob() and hands in its own
// serviceEnv(c), so there is no import loop.

import { join } from 'node:path'
import type { KitConfig } from '../../scripts/kit-config.ts'
import type { ServiceJob } from '../platform/services.ts'

/** The label is `<LABEL_PREFIX>.people`. 02:30 local time: the first read can take a few hours and should be done by morning. */
export const PEOPLE_JOB = { suffix: 'people', hour: 2, minute: 30, log: 'people.log' } as const

export const peopleLabel = (c: Pick<KitConfig, 'LABEL_PREFIX'>): string => `${c.LABEL_PREFIX}.${PEOPLE_JOB.suffix}`

/** The job. `env` = kit-config's serviceEnv(c) (the same environment as the bridge and the keeper). */
export function peopleJob(c: KitConfig, env: Record<string, string>): ServiceJob {
  const { CLAUDE_WA_SERVICE: _, ...jobEnv } = env
  return { label: peopleLabel(c), note: 'People notes: once a night, the pages about the people in his chats (does nothing while the part is off).',
    program: [c.NODE_BIN, 'scripts/people.ts', 'refresh'], cwd: c.KIT_DIR, env: jobEnv, log: join(c.CLAUDE_WA_STATE, PEOPLE_JOB.log),
    daily: { hour: PEOPLE_JOB.hour, minute: PEOPLE_JOB.minute }, background: true, lowIO: true }
}

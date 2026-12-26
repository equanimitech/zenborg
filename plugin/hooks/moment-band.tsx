// The moment band: the dive, above the prompt. In a moment, it shows what the
// moment holds (who and where, the season's intention, the habit's guidance,
// its links) with Surface, Switch and Fold. With none, or one the phase left
// behind, it offers this phase's moments to tend or habits to plant. "Areas"
// and Switch go one level up: area, then habit, then moment.
// It also proposes, never switching on its own: when the session's working
// directory is in another area than the active moment, or an oliba study run
// (review or learn, topic read into a habit by Haiku) names another habit, the
// band offers moments of that area or habit to tend. A study signal beats and
// silences the directory one. Later on a proposal holds until the active moment
// changes. No timer here: a dive ends when the gardener surfaces or the phase
// turns. The prompt hint's tail carries the active moment. Writes go only
// through zenborg's MCP tools, so the vault keeps one writer.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Tap } from '../types'
import { wakingDayKey } from '../domain/attention/ActiveMoment.ts'
import { currentPhase, levelOf, reading, searchTaps } from './garden.ts'
import { HAIKU } from './phase-pane.tsx'
import { STUDY_SYSTEM, parseStudy, studyPrompt } from './suggest.ts'
import { call, loadVault, toolNamed } from './vault-io.ts'

const band = atom({ plugin: 'zenborg', key: 'band' } as const, null)
// "<day> <phase>" the gardener set aside with Later.
const later = atom({ plugin: 'zenborg', key: 'later' } as const, null)
// The moment the gardener is in, the level of the dive on screen, and the
// moment whose dive is folded away until `/dive`.
const dive = atom({ plugin: 'zenborg', key: 'dive' } as const, null)
const level = atom({ plugin: 'zenborg', key: 'level' } as const, null)
const folded = atom({ plugin: 'zenborg', key: 'folded' } as const, null)

// What oliba is teaching right now, read into a habit; null until Haiku answers.
const study = atom({ plugin: 'zenborg', key: 'study' } as const, null)
const studyAsked = atom({ plugin: 'zenborg', key: 'studyAsked' } as const, [] as string[])

// The reading's status text, drawn as the prompt hint's tail.
const status = atom({ plugin: 'zenborg', key: 'status' } as const, null)

// What the gardener has typed in the band's search field.
const query = atom({ plugin: 'zenborg', key: 'query' } as const, '')

export const createdId = (text: string | undefined) => {
  try {
    return text ? ((JSON.parse(text).id ?? JSON.parse(text).created?.id) as string | undefined) : undefined
  } catch {
    return undefined
  }
}

export async function refresh($: EngineInterface) {
  const r = reading(await loadVault($), new Date(await $.clock.now()), await $.session.cwd(), await read($, study))
  await update($, status, () => r?.status ?? null)
  const canWrite = (await toolNamed($, 'set_active_moment')) !== undefined
  const next = canWrite ? (r?.band ?? null) : null
  // A new day or phase starts a fresh search.
  const cur = await read($, band)
  if (cur?.day !== next?.day || cur?.phase !== next?.phase) await update($, query, () => '')
  await update($, band, () => next)
  await update($, dive, () => (canWrite ? (r?.dive ?? null) : null))
}

// One set_active_moment, or the toast that says why not. `null` surfaces.
async function setActive($: EngineInterface, momentIdOrName: string | null) {
  const set = await call($, 'set_active_moment', { momentIdOrName })
  if (!set.ok) $.ui.toast(`zenborg: not saved (${set.why})`)
}

// A press while another write is in flight is dropped, so a double press plants once.
let busy = false

async function tap($: EngineInterface, t: Tap) {
  if (t.kind === 'area') {
    await update($, query, () => '')
    await update($, level, () => ({ areaId: t.areaId }))
    return
  }
  if (busy) return
  busy = true
  try {
    let momentId: string | undefined = t.kind === 'tend' ? t.momentId : undefined
    if (t.kind === 'plant') {
      // Read at the press: a level left open across a phase plants into the phase it is.
      const now = new Date(await $.clock.now())
      const phase = currentPhase(Object.values((await loadVault($)).phases), now)
      if (!phase) return
      const added = await call($, 'add_moment', { habitId: t.habitId, day: wakingDayKey(now), phase: phase.phase })
      momentId = added.ok ? createdId(added.text) : undefined
      if (momentId === undefined) $.ui.toast(`zenborg: not saved (${added.ok ? 'no moment id returned' : added.why})`)
    }
    if (momentId !== undefined) {
      // Untimed: a dive has no end set on the way in.
      await setActive($, momentId)
      await update($, folded, () => null)
      await update($, level, () => null)
      await update($, query, () => '')
    }
    await refresh($)
  } finally {
    busy = false
  }
}

async function surface($: EngineInterface) {
  await setActive($, null)
  await refresh($)
}

export async function registerDive($: EngineInterface) {
  await $.command.register({ name: 'dive', description: 'Open the dive: the moment you are in, or the areas to pick one' })
}

// The gardener's study skills, from the oliba plugin.
const STUDY_SKILLS = ['oliba:review', 'oliba:learn']

// Not awaited by the hook: Haiku reads the topic into one habit, once per topic per
// (day, phase) per session; the key is marked first, so a failure never asks again.
async function noteStudy($: EngineInterface, args: string) {
  // ponytail: no topic in the args (a bare /review) means no study signal; reading oliba's own state would lift it
  const topic = args.trim()
  const v = await loadVault($)
  const now = new Date(await $.clock.now())
  const phase = currentPhase(Object.values(v.phases), now)
  if (!topic || !phase) return
  const day = wakingDayKey(now)
  const asked = `${day} ${phase.phase} ${topic}`
  let first = false
  await update($, studyAsked, a => ((first = !a.includes(asked)), first ? [...a, asked] : a))
  if (first) mapStudy($, v, topic, day, phase.phase).catch(() => {})
}

async function mapStudy($: EngineInterface, v: Awaited<ReturnType<typeof loadVault>>, topic: string, day: string, phase: string) {
  const r = await $.model.complete({ model: HAIKU, system: STUDY_SYSTEM, prompt: studyPrompt(v, topic), effort: 'low', timeoutMs: 15_000 })
  const habitId = r.isAnswered ? parseStudy(v, r.text) : null
  if (!habitId) return
  await update($, study, () => ({ day, phase, topic, habitId }))
  await refresh($)
}

// The session's start and each main-loop turn call `refresh` from index.ts,
// which owns those hooks: the engine takes one unmatched hook per event.
export const register: Register = on => {
  // The typed slash command carries its args in `command.run`; the model-invoked skill
  // carries them in the Skill tool's call (`skill.prompt` has only the expanded text).
  for (const name of STUDY_SKILLS) {
    on('command.run', { command: name }, async ($, e, next) => {
      await noteStudy($, e.args ?? '')
      return next(e)
    })
  }
  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    const { skill, args } = e as unknown as { skill?: string; args?: string }
    if (skill !== undefined && STUDY_SKILLS.includes(skill)) await noteStudy($, args ?? '')
    return next(e)
  })

  // Back on screen after Fold or Later; with no moment, the areas.
  on('command.run', { command: 'dive' }, async $ => {
    await refresh($)
    await update($, folded, () => null)
    const inside = await read($, dive)
    await update($, level, () => (inside ? null : { areaId: null }))
    return { text: inside ? inside.line : 'dive: pick an area above the prompt' }
  })

  // `$.ui.status` is headed by the plugin name; the hint's tail is not.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const tail = await read($, status)
    return next(tail === null ? e : { ...e, props: { ...e.props, tail } })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const offered = await read($, band)
    const hushed = await read($, later)
    const b = offered && hushed !== (offered.laterKey ?? `${offered.day} ${offered.phase}`) ? offered : null
    const inside = await read($, dive)
    const d = inside && (await read($, folded)) !== inside.momentId ? inside : null
    const at = await read($, level)
    if (e.props.hasSurvey || (b === null && d === null && at === null)) return next(e)
    // The band is raised on these two alone; the check types the table with an Input.
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const { Box, Button, Input, Link, Text } = $.ui.resolve(e)

    // In the moment: what it holds, and the ways out. A proposal waits its turn above it.
    if (at === null && b === null && d !== null) {
      return (
        <Box flexDirection="column" width={e.props.bodyColumns} paddingX={2}>
          <Text>{d.line}</Text>
          {d.season !== undefined && <Text dimColor wrap="truncate-end">{`season: ${d.season}`}</Text>}
          {d.guidance !== undefined && <Text dimColor wrap="truncate-end">{d.guidance}</Text>}
          {d.links.map((href, i) => (
            <Link key={`link-${i}`} href={href} />
          ))}
          <Box gap={2}>
            <Button key="surface" label="Surface" onPress={() => surface($)} />
            <Button key="switch" label="Switch" onPress={() => update($, level, () => ({ areaId: null }))} />
            <Button key="fold" label="Fold" onPress={() => update($, folded, () => d.momentId)} />
          </Box>
        </Box>
      )
    }

    const q = await read($, query)
    const searching = q.trim() !== ''
    const v = searching || at !== null ? await loadVault($) : null
    const now = new Date(await $.clock.now())
    const found = v !== null && searching ? searchTaps(v, q, now) : []
    const shown = v !== null && at !== null ? levelOf(v, at.areaId, now, await $.session.cwd()) : null
    const first = found[0]
    const taps = searching ? found : at !== null ? (shown?.taps ?? []) : (b?.taps ?? [])
    const back = () => update($, level, () => (at?.areaId ? { areaId: null } : null))
    // Board order, nothing primary, nothing focused: the gardener chooses.
    return (
      <Box flexDirection="column" width={e.props.bodyColumns} paddingX={2}>
        <Text dimColor>{at !== null ? (shown?.line ?? '≋ no phase right now') : (b?.line ?? '')}</Text>
        {shown?.season !== undefined && <Text dimColor wrap="truncate-end">{`season: ${shown.season}`}</Text>}
        <Input
          key="search"
          placeholder="search moments, habits, areas"
          value={q}
          onInput={(value: string) => update($, query, () => value)}
          onSubmit={() => (first ? tap($, first) : undefined)}
          submitLabel="dive"
        />
        {searching && found.length === 0 && <Text dimColor>nothing matches</Text>}
        <Box columnGap={2} flexWrap="wrap">
          {taps.map((t, i) => (
            <Button key={`tap-${i}`} label={t.label} onPress={() => tap($, t)} />
          ))}
          {at !== null ? (
            <Button key="back" label="Back" onPress={back} />
          ) : (
            <Button key="areas" label="Areas" onPress={() => update($, level, () => ({ areaId: null }))} />
          )}
          {at === null && b !== null && (
            <Button key="later" label="Later" onPress={() => update($, later, () => b.laterKey ?? `${b.day} ${b.phase}`)} />
          )}
        </Box>
      </Box>
    )
  })
}

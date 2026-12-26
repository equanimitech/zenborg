import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

const NOW = new Date(2026, 9, 27, 9).getTime()
const TODAY = '2026-10-27'
const ROOT = '/home/g/.zenborg/'
const BAND = {
  plugin: 'zenborg',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const
const HINT = {
  plugin: 'zenborg',
  component: 'PromptHint',
  surface: 'terminal',
  props: { isDraft: false, isWorking: false, hint: '? for shortcuts' },
} as const
const TOOLS = ['mcp__zenborg__set_active_moment', 'mcp__zenborg__add_moment']

const base = () => ({
  'phaseConfigs.json': { m: { phase: 'MORNING', label: 'Morning', startHour: 7, endHour: 13 } },
  'areas.json': { fun: { id: 'fun', name: 'Leisure', emoji: '🍿' } },
  'habits.json': {},
  'moments.json': {},
  'activeMoment.json': {},
})

// Stands for the engine: the vault on disk, the clock, the zenborg MCP tools.
// A successful set_active_moment moves the pointer, as the app would.
const garden = (on: On, files: Record<string, unknown>, opts: { tools?: string[]; fail?: boolean; cwd?: string } = {}) => {
  const calls: { tool: string; input: Record<string, unknown> }[] = []
  const statuses: (string | undefined)[] = []
  const toasts: string[] = []
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/g' : undefined }))
  on('clock.now', () => ({ value: NOW }))
  on('session.cwd', () => ({ value: opts.cwd ?? '/home/g/work' }))
  on('fs.read', (_, e) => {
    const name = e.path.replace(ROOT, '')
    if (!(name in files)) throw new Error(`ENOENT ${e.path}`)
    return { value: JSON.stringify(files[name]) }
  })
  on('tool.list', () => ({ value: (opts.tools ?? TOOLS).map(name => ({ name, description: '', mcp: true })) }))
  on('tool.call', (_, e) => {
    // tool_use_id is the engine's envelope, not the tool's input.
    const { tool, tool_use_id: _envelope, ...input } = e as { tool: string; tool_use_id: string } & Record<string, unknown>
    calls.push({ tool, input })
    if (opts.fail) return { result: {}, text: 'Error: no', isError: true }
    if (tool.endsWith('__add_moment')) return { result: {}, text: JSON.stringify({ id: 'new1', name: 'build' }) }
    files['activeMoment.json'] = { momentId: input.momentIdOrName, at: new Date(NOW).toISOString() }
    files['moments.json'] = { ...(files['moments.json'] as object), new1: { id: 'new1', name: 'sit', day: TODAY, phase: 'MORNING' } }
    return { result: {}, text: JSON.stringify({ set: {} }) }
  })
  on('ui.status', (_, e) => (statuses.push(e.text), { value: undefined }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    // The engine's hint line draws the tail it is handed.
    if (e.component === 'PromptHint') return <Text>{`hint|${e.props.tail ?? ''}`}</Text>
    return <Text>engine</Text>
  })
  return { calls, statuses, toasts }
}

// What the prompt hint draws after a refresh.
const tailOf = async ($: Parameters<TestBody>[0]) => {
  const ui = await $.ui.mount(HINT)
  const text = (await ui.find({ type: 'Text', text: /^hint\|/ }))?.text
  await ui.unmount()
  return text?.slice(5)
}

const staleWithThree = () => ({
  ...base(),
  'moments.json': {
    n: { id: 'n', name: 'film', day: TODAY, phase: 'AFTERNOON', areaId: 'fun' },
    a: { id: 'a', name: 'sit', day: TODAY, phase: 'MORNING', emoji: '🧘', order: 1 },
    b: { id: 'b', name: 'tea', day: TODAY, phase: 'MORNING', emoji: '🥐', order: 2 },
    c: { id: 'c', name: 'walk', day: TODAY, phase: 'MORNING', emoji: '🟰', order: 3 },
  },
  // Set before the morning began at 7.
  'activeMoment.json': { momentId: 'n', at: new Date(NOW - 3 * 3_600_000).toISOString() },
})

test('a stale moment: status line, band with Still and three taps; a tap tends it, untimed, and opens the dive', async ($, on) => {
  const files = staleWithThree()
  // tea carries its own length; a dive still sets no timer.
  files['moments.json'].b = { ...files['moments.json'].b, durationMin: 45 } as never
  const { calls, statuses } = garden(on, files)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(await tailOf($)).toBe('≋ 🍿 film · from the afternoon')
  expect(statuses).toEqual([])

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: '≋ film is from the afternoon' })).toBeDefined()
  expect((await ui.find({ key: 'tap-0' }))?.props.label).toBe('Still film')
  expect((await ui.find({ key: 'tap-2' }))?.props.label).toBe('🥐 tea')
  for (const key of ['tap-0', 'tap-1', 'tap-2', 'tap-3', 'later']) {
    expect((await ui.find({ key }))?.props.autoFocus).toBeUndefined()
    expect((await ui.find({ key }))?.props.variant).toBeUndefined()
  }

  await ui.press({ key: 'tap-2' })
  expect(calls).toEqual([{ tool: 'mcp__zenborg__set_active_moment', input: { momentIdOrName: 'b' } }])
  expect(await ui.find({ key: 'tap-0' })).toBeUndefined()
  expect(await tailOf($)).toBe('≋ 🥐 tea')
  expect(await ui.find({ key: 'surface' })).toBeDefined()
  await ui.unmount()
})

test('nothing planted: a habit tap plants it today in this phase, then tends it', async ($, on) => {
  const { calls } = garden(on, {
    ...base(),
    'habits.json': { h1: { id: 'h1', name: 'sit', phase: 'MORNING', emoji: '🧘' } },
  })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: '≋ Nothing planted this morning' })).toBeDefined()
  await ui.press({ key: 'tap-0' })
  expect(calls).toEqual([
    { tool: 'mcp__zenborg__add_moment', input: { habitId: 'h1', day: TODAY, phase: 'MORNING' } },
    { tool: 'mcp__zenborg__set_active_moment', input: { momentIdOrName: 'new1' } },
  ])
  await ui.unmount()
})

test('typing filters habits across phases; submit plants the first match', async ($, on) => {
  const { calls } = garden(on, {
    ...staleWithThree(),
    'habits.json': {
      h1: { id: 'h1', name: 'Café', phase: 'AFTERNOON', order: 2 },
      h2: { id: 'h2', name: 'iced cafe', phase: 'EVENING', order: 1 },
    },
  })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  await ui.input({ key: 'search', text: 'cafe', kind: 'change' })
  expect((await ui.find({ key: 'tap-0' }))?.props.label).toBe('+ Café')
  expect((await ui.find({ key: 'tap-1' }))?.props.label).toBe('+ iced cafe')
  expect(await ui.find({ key: 'tap-2' })).toBeUndefined()
  expect(await ui.find({ key: 'later' })).toBeDefined()
  await ui.input({ key: 'search', text: 'zzz', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: 'nothing matches' })).toBeDefined()
  await ui.input({ key: 'search', text: 'cafe', kind: 'change' })
  await ui.input({ key: 'search', text: 'cafe' })
  expect(calls).toEqual([
    { tool: 'mcp__zenborg__add_moment', input: { habitId: 'h1', day: TODAY, phase: 'MORNING' } },
    { tool: 'mcp__zenborg__set_active_moment', input: { momentIdOrName: 'new1' } },
  ])
  await ui.unmount()
})

test('Later hides the band for this phase, across turns', async ($, on) => {
  garden(on, staleWithThree())
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'later' })
  expect(await ui.find({ key: 'tap-0' })).toBeUndefined()
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(await ui.find({ key: 'tap-0' })).toBeUndefined()
  await ui.unmount()
})

test('a failing write toasts once and leaves the band as it was', async ($, on) => {
  const { toasts } = garden(on, staleWithThree(), { fail: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'tap-0' })
  expect(toasts).toEqual(['zenborg: not saved (set_active_moment failed: Error: no)'])
  expect((await ui.find({ key: 'tap-0' }))?.props.label).toBe('Still film')
  await ui.unmount()
})

test('no zenborg MCP server: status line only, the drawing goes to the engine', async ($, on) => {
  garden(on, staleWithThree(), { tools: ['Read'] })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(await tailOf($)).toBe('≋ 🍿 film · from the afternoon')
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await ui.unmount()
})

const inside = () => ({
  ...base(),
  'cycles.json': { c: { id: 'c', startDate: '2026-10-01', endDate: '2026-12-01', areaIntentions: { fun: 'slow evenings' } } },
  'people.json': { p: { key: 'ada', name: 'Ada' } },
  'habits.json': { h: { id: 'h', name: 'sing', areaId: 'fun', guidance: 'breathe low' } },
  'moments.json': { n: { id: 'n', name: 'film', day: TODAY, phase: 'MORNING', areaId: 'fun', habitId: 'h', personIds: ['ada'] } },
  'activeMoment.json': { momentId: 'n', at: new Date(NOW - 60_000).toISOString() },
})

test('in a moment: what it holds; Fold hides it and /dive brings it back; Surface releases it', async ($, on) => {
  const files: Record<string, unknown> = inside()
  const { calls } = garden(on, files)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: '≋ 🍿 film · with Ada' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'season: slow evenings' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'breathe low' })).toBeDefined()

  await ui.press({ key: 'fold' })
  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await $.command.run({ command: 'dive', args: '' } as never)
  expect(await ui.find({ key: 'surface' })).toBeDefined()

  await ui.press({ key: 'surface' })
  expect(calls).toEqual([{ tool: 'mcp__zenborg__set_active_moment', input: { momentIdOrName: null } }])
  await ui.unmount()
})

test('Switch dives area, then habit, then moment; Back climbs', async ($, on) => {
  const files: Record<string, unknown> = inside()
  files['habits.json'] = { ...(files['habits.json'] as object), g: { id: 'g', name: 'guitar', areaId: 'fun' } }
  const { calls } = garden(on, files)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'switch' })
  expect(await ui.find({ type: 'Text', text: '≋ Dive into' })).toBeDefined()
  await ui.press({ key: 'tap-0' })
  expect(await ui.find({ type: 'Text', text: '≋ 🍿 Leisure' })).toBeDefined()
  expect(calls).toEqual([]) // walking the levels writes nothing
  expect((await ui.find({ key: 'tap-1' }))?.props.label).toBe('+ 🍿 guitar')
  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: '≋ Dive into' })).toBeDefined()
  await ui.press({ key: 'tap-0' })
  await ui.press({ key: 'tap-1' })
  expect(calls).toEqual([
    { tool: 'mcp__zenborg__add_moment', input: { habitId: 'g', day: TODAY, phase: 'MORNING' } },
    { tool: 'mcp__zenborg__set_active_moment', input: { momentIdOrName: 'new1' } },
  ])
  expect(await ui.find({ key: 'surface' })).toBeDefined()
  await ui.unmount()
})

test('a fresh moment in another area proposes; its Later holds only until the pointer changes, and never hides the no-intention band', async ($, on) => {
  const files: Record<string, unknown> = {
    ...base(),
    'areas.json': { fun: { id: 'fun', name: 'Leisure' }, th: { id: 'th', name: 'Themia' } },
    'habits.json': { h: { id: 'h', name: 'api', areaId: 'th' } },
    'moments.json': {
      n: { id: 'n', name: 'film', day: TODAY, phase: 'MORNING', areaId: 'fun' },
      o: { id: 'o', name: 'tv', day: TODAY, phase: 'MORNING', areaId: 'fun' },
    },
    'activeMoment.json': { momentId: 'n', at: new Date(NOW - 60_000).toISOString() },
  }
  garden(on, files, { cwd: '/home/g/themia/minerva' })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: '≋ In Themia · the intention is film' })).toBeDefined()
  expect((await ui.find({ key: 'tap-0' }))?.props.label).toBe('+ api')

  await ui.press({ key: 'later' })
  expect(await ui.find({ key: 'tap-0' })).toBeUndefined()
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(await ui.find({ key: 'tap-0' })).toBeUndefined() // still silenced

  // Another session moves the pointer: the proposal is raised again.
  files['activeMoment.json'] = { momentId: 'o', at: new Date(NOW - 60_000).toISOString() }
  await $.turn.start({ text: 'hop', turnId: 't3' })
  expect(await ui.find({ type: 'Text', text: '≋ In Themia · the intention is tv' })).toBeDefined()

  // Later there, then no intention at all: that band is not hidden by the proposal's Later.
  await ui.press({ key: 'later' })
  files['activeMoment.json'] = {}
  await $.turn.start({ text: 'cleared', turnId: 't4' })
  expect(await ui.find({ type: 'Text', text: '≋ No intention this morning' })).toBeDefined()
  expect((await ui.find({ key: 'tap-0' }))?.props.label).toBe('+ api') // the proposal's tap leads
  expect((await ui.find({ key: 'tap-1' }))?.props.label).toBe('film')
  await ui.unmount()
})

test('session.start registers /phase and sets the hint tail', async ($, on) => {
  const { statuses } = garden(on, staleWithThree())
  const commands: string[] = []
  on('command.register', (_, e) => (commands.push(e.name), { value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/home/g/work' })
  expect(commands).toEqual(['phase', 'now', 'dive'])
  expect(await tailOf($)).toBe('≋ 🍿 film · from the afternoon')
  expect(statuses).toEqual([])
})

test('a label that already starts with the glyph is not prefixed twice', async ($, on) => {
  garden(on, {
    ...base(),
    'moments.json': { n: { id: 'n', name: 'zenborg', emoji: '≋', day: TODAY, phase: 'MORNING' } },
    'activeMoment.json': { momentId: 'n', at: new Date(NOW - 60_000).toISOString() },
  })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(await tailOf($)).toBe('≋ zenborg')
})

test('no status leaves the hint as the engine drew it', async ($, on) => {
  garden(on, base())
  const ui = await $.ui.mount(HINT)
  expect((await ui.find({ type: 'Text', text: /^hint\|/ }))?.text).toBe('hint|')
  await ui.unmount()
})

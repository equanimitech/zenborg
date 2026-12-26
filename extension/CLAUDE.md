# zenborg extension — Development Guide

**A Chrome extension (WXT) that observes — activity writer, per-domain sensors, friction primitives, and the blocklist drogue.**

Part of zenborg. Run locally with `pnpm dev` from `extension/`.

---

## Architecture

```
extension/
├── entrypoints/
│   ├── background.ts                # SW — activity writer + DNR sync + schedule-edge alarm
│   ├── popup/                       # Status (event count, fences)
│   ├── manage/                      # Fence dashboard + area map + log export
│   ├── newtab/                      # New-tab override
│   ├── block/                       # Drogue block page
│   ├── sensor.content/              # ONE generic sensor, all pages, observe-gated
│   └── transform.content/           # CSS transform injector
├── modules/
│   ├── activity/                    # Writer: events.ts (pure) + writer.ts (chrome.*) + log.ts (IndexedDB)
│   ├── sensors/
│   │   ├── events.ts                # Pure: kind allowlist, payload caps, observe gate, arm query
│   │   ├── senses/                  # TYPE-based detection: video.ts, feed.ts, shopping.ts, game.ts
│   │   ├── adapters.ts              # Site-specific probes as DATA — the only place a domain may appear
│   │   └── send.ts                  # Content-script channel
│   ├── watchlist/                   # DERIVED observe tier (fence domains ∪ area-map domains, not manual)
│   ├── fence/                       # Fence parsing, projection, cache — the standing state
│   ├── friction/
│   │   ├── gate/                    # dwell + click gates: state.ts, ladder.ts, click.ts (pure) + decide.ts + overlay.ts + arm.ts
│   │   ├── policy/                  # store.ts — areas, area map, transforms from the host
│   │   ├── transform/               # CSS hiding rules applied per-page
│   │   └── areas/                   # scope.ts + days.ts — which areas a rule applies to, when
│   ├── relay/                       # Native messaging bridge to the vault host
│   └── domain/                      # Pure domain logic: bouts, runs, routes, moment-friction
```

## Key design decisions

**The observe tier is derived, not maintained.** Since 2026-08-26, a domain is
auto-observed when it appears in any fence or area map assignment. The manual
watchlist is retired. `derivedObserveDomains()` in `modules/watchlist/store.ts`
reads `fenceCache ∪ areaMap` fresh on every call. `observeTiers()` adds a wider
tier for the video sense alone: `observeDomains`, the native host's `observe`
push of every host the vault maps to an area (`map_area` kind=host). Mapping a
site gets its players sensed, and nothing else: feed, shopping and game senses
stay on fence and browser-map hosts.

**The sensor runs in every frame** (`allFrames`, `matchAboutBlank`), so embedded
players are sensed. Events are credited to the tab's domain (`senderDomain`),
never the iframe host. Every frame's start is written and the read side dedupes
by tab; a close asks the tab's frames whether anything still plays and, if so,
hands the span over (`closeWrites`), so players in several frames never read as
two and a short ad never ends a film. Subframes arm the video sense only; the
gates stay in the top frame.

**Sensors are type-based, never company-based.** Generic senses (video, feed,
shopping, game) self-select by DOM shape on any observed domain. Site adapters in
`adapters.ts` exist only where generic detection fails, and they are data.

**Offers:** arriving at a site some habit is for (`Habit.link`, else the habit's name matching the
site's) shows a corner note, once per visit, to start today's moment or plant the habit and start it. The page load matches a
cached name + hosts list (`siteHabits`); plant and start go through the native host to
`zenborg-mcp plant-moment`. A gate on the same host carries the same offer.

**Friction primitives: fences, gates, transforms.** zenborg (via MCP)
declares what is fenced; the extension decides when it fires. The fence state is
pushed over native messaging and cached in `chrome.storage.local`, so actuation
never waits on a round trip and a dead host never lifts a fence.

## The hostile-page boundary

Sensor content scripts are untrusted. The background:
- accepts only allowlisted kinds (`modules/sensors/events.ts` SENSOR_KINDS),
- reduces payloads to capped scalars,
- derives `domain` from the browser-attested `sender.tab.url` — never the message,
- writes nothing unless the domain is on the derived observe tier.

## Privacy posture (load-bearing)

- Payloads carry **domains only** — never full URLs, never page titles.
- Counts and timings, never content.
- Everything stays in extension-local IndexedDB until the relay flushes to the vault.
- The manifest requests no `host_permissions` and no `webRequest`.

## Commands

```bash
pnpm dev          # WXT dev server (run from extension/)
pnpm build        # production build → dist/chrome-mv3/
pnpm test         # vitest (pure modules)
pnpm typecheck    # tsc --noEmit
```

- Never run the dev server. The user runs it manually.

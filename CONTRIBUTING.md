# Contributing to CloudFarm UI

CloudFarm UI is a single-tenant UI console for OpenStack. `src/` is the product. Ship user
outcomes; keep checks proportional to user risk.

There is no billing, pricing, cost tracking or metering anywhere in this product.

English only in code, comments, documentation and commits.

## Stack and layout

React 19 · Next.js 16 App Router · TypeScript · Tailwind 4 · shadcn/ui copy-in ·
TanStack Query · pnpm · Vitest · Playwright.

| Path | Owns |
|---|---|
| `src/app` | routes and screen composition |
| `src/app/[type]/_components` | per-resource list configs consumed by `ResourceListClient` |
| `src/components/ui` | UI primitives |
| `src/components/patterns` | reusable product patterns — dialogs, detail header, create shell, tables |
| `src/components/icons.tsx` | every icon in the product |
| `src/styles/tokens` | colour, typography and spacing tokens |
| `src/hooks`, `src/lib` | data hooks, OpenStack clients, notifications |
| `e2e` | Playwright journeys |

## Component boundary

- A missing primitive belongs in `src/components/ui`.
- A reusable composed capability belongs in `src/components/patterns`.
- Screens compose. They never fork a pattern's internals or redraw a shared component locally.

## API and transport

- Reads and writes go directly to OpenStack services through
  `/api/openstack/<region>/<service>/...` with `X-Auth-Token`, unless a Skyline read at
  `/api/v1/...` is already wired for that data.
- Never call `fetch` from a component. Go through `src/lib/openstack/*` and a hook.
- Official OpenStack behaviour wins over any local assumption. Per-call detail lives as a doc
  comment beside the call.

## Required states

Every data surface implements loading, empty and error states.

- A primary page or list load failure shows `Couldn't load <X>` with a friendly retry body —
  never a service name or HTTP code.
- Independently queried sections own their own loading, error and retry state.
- A mutation failure reads `We couldn't <action> the <resource>.` followed by the verbatim
  backend fault.

## Accessibility baseline

- axe must be clean, except `color-contrast`, which is report-only. Contrast findings are
  always included in the report, never silently discarded.
- Every control has an accessible name, every path works from the keyboard, and focus returns
  to its trigger when a dialog closes.

## Icons and tokens

- Icons come only from `src/components/icons.tsx`. One glyph per concept, system-wide.
- Use tokens. Do not introduce new colour, size or spacing literals.
- Focus uses `--border-focus` / `--color-focus-ring`, never brand primary.

## UI conventions

Copy, casing, terminology, status and chip tiers, icons, notification grammar and dialog
sizing follow [`docs/UI-CONVENTIONS.md`](docs/UI-CONVENTIONS.md).
Table sizing, resize and truncation follow
[`src/components/patterns/TABLE-CONTRACT.md`](src/components/patterns/TABLE-CONTRACT.md).

## Code comments

A comment states the current fact or reason in present tense. Allowed provenance is public
only: an upstream OpenStack source path (`upstream: trove/common/apischema.py`) or an official
doc URL. A fact read from source but never observed keeps the caveat
`upstream source; not observed`.

A comment does not carry dates of decisions, attributions of a decision to a person or a
ruling, claims that a fact was measured or verified on a particular environment, MR numbers,
private commit SHAs, report or plan names, instance/bucket IDs or deployment versions.

## Verification

| Command | Runs |
|---|---|
| `pnpm verify` | typecheck, lint, the token and dead-CSS ratchets, the public-asset check, unit tests |
| `pnpm verify:merge` | `verify` plus the production build |
| `pnpm verify:full` | `verify:merge` plus Playwright and the cross-browser critical journeys |

Evidence by change:

| Change | Evidence |
|---|---|
| copy, spacing, token-only visual | existing tests |
| behaviour-preserving refactor | existing tests |
| validator or transformation | unit test |
| API mapping or state logic | unit or contract test |
| mutation | unit/contract test plus one affected happy or error flow |
| shared pattern behaviour | one pattern contract test, not one per consumer |
| critical journey — login, create, display-by-ID, edit, delete | focused E2E |

Do not turn every label or cosmetic detail into an E2E assertion.

Deleting a CSS-module class or removing a Tailwind utility: check every test-selector shape —
the `[class*=]`/`^=`/`$=` family, a bare `.class` inside a `locator()`/`querySelector()` string,
`toHaveClass()`, and `className.toContain/toMatch()`. `pnpm verify:merge` does not run
Playwright, so a stale e2e selector fails invisibly to it.

## Pull requests

Pull requests are reviewed on GitHub. A reviewed change is applied upstream by hand and lands
with the next release, so a PR is not merged through the GitHub merge button.

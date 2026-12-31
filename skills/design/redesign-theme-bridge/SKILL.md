---
name: redesign-theme-bridge
description: Put every old screen of a web app into a new design's look in one move, before rebuilding screens one by one — remap the old app's CSS-variable palette (and any register/derived variables) inside the new frame's content area only, so old pages, tabs, forms and modals take the new colours, type and corners with zero logic change. Use when a redesign must cover "every page" fast, the old app is token-driven (measure it), and printed/exported artefacts must not change. Not for apps styled mostly with fixed colours.
version: 1.1.0
category: design
private: false
last_verified: 2026-12-30
verified_by: skills-audit
---

# redesign-theme-bridge

One palette remap inside the new frame turns every old page into the new look, so the screen-by-screen
rebuild can go in order of use instead of leaving half the app looking old.

## When to use

- A redesign ships behind a flag and "every page" must look like the new design before every page has
  been rebuilt.
- The old app styles through CSS variables. Measure it first:
  `grep -rhoE '\[var\(--[a-z0-9-]+\)\]' app components | wc -l` against
  `grep -rhoE '(bg|text|border)-\[#[0-9A-Fa-f]{3,8}\]' … | wc -l`. The CRM was 6,184 to 80, which is a
  go.

## Steps

1. **Find the base palette** (`:root` / `.dark` in globals.css) and every DERIVED layer: register blocks,
   or inline styles like `--ui-surface-1: var(--surface)` set from TS.
2. **Scope the remap to the new frame's content element** (e.g. `.v2-content`). Never touch `:root`, or
   the old app changes for everyone. Map each old base token to the new design token (surface,
   line, ink levels, accent, success/warn/alert, focus, radii, the font variable).
3. **Re-declare every derived variable inside the same scope.** A custom property declared on `:root` is
   resolved THERE. Descendants inherit the resolved value, so remapping the base palette below it does
   nothing to a `:root`-level `--register-*`. Inline per-element declarations (`style={{"--ui-x":
   "var(--surface)"}}`) DO pick up the remap, because they resolve on the element itself.
4. **Map both light and dark tokens to the new design's tokens.** If the new tokens switch with `.dark`,
   one block serves both modes.
5. **Exclude printed and exported artefacts.** Check that they use their own fixed palette (the CRM
   papers use `--paper-*` with hard values). If they read the app palette, re-declare the original values
   on their root, or leave the scope.
6. **Capture every old route** in light, dark and phone (one loop over the route list) and look at
   each. Hard-coded colours (forced `dark` modals, slate classes) are the leftovers to list.

## Gotchas

- **A blank old page is a layout bug until measured otherwise.** Fixed-height workspaces (absolute
  layout, `h-full` all the way down: calculators, editors, boards) collapse to 0 px when the bridge
  wrapper only has `min-height: 100%`, because a percentage height needs a definite parent height.
  In the CRM, Desk painted blank in the new frame, and the first report blamed the screenshot
  identity's missing session; the owner's own login would have seen the same blank page. Measure the
  height chain (each ancestor's `getBoundingClientRect().height`) before blaming auth. Fix it with one
  rule: the wrapper takes the content area's full height when it holds such a page
  (`.content > .legacy:has([data-workspace]) { height: 100% }`). Then sweep every old route for
  elements that carry text but are under 2 px tall, ignoring `display: none` subtrees (hidden phone
  views show up as false positives), and make the proof fail if the workspace has no height.
- Old pages can still fail inside an evidence/screenshot identity for real auth reasons, such as
  session-only reads. Note those separately, but only after the layout check above.
- To restyle a kept old component (forms, a calculator's cards) without touching its logic, add data
  attributes to its existing elements, scope every rule to the new frame, and add a test that no rule
  reaches a printed or exported paper.
- The bridge is a floor, not the finish. Log in the report which pages are "bridge only" and which
  have new layouts.

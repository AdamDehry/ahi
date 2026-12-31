---
name: logo-grid-plates
description: Make a grid or row of other companies' logos (brand picker, "shop by brand", partner strip) look even — each official SVG is cropped to its ink, centred and scaled to equal optical size on one fixed plate, so a single CSS box fits all and no logo touches its label. Includes finding each brand's current official mark. Use when logos in a grid look uneven, overlap their labels or are out of date. Not for drawing a logo (higgsfield-generate) or a profile icon from a text wordmark (wordmark-social-icon).
version: 1.0.1
category: design
private: false
last_verified: 2026-12-30
verified_by: skills-audit
---

# logo-grid-plates

Fix the files, not the CSS: once every logo sits on the same plate at the same optical size, the grid needs one rule.

## When to use

- A brand grid where a round badge towers over a wide wordmark, or a logo runs into the label under it.
- Adding brands to such a grid, so new ones match the old.

## When NOT to use

- A new logo, or an avatar made from a site's text wordmark (`wordmark-social-icon`).
- Photos or raster logos: the script reads SVG only. Find the vector first.

## Required tools

- Headless Chromium and playwright-core (`headless-browser-on-vps`).

## Workflow

1. **Put today's logos on one contact sheet** with a dotted outline around each image box. Uneven padding inside the files is nearly always the cause, and CSS cannot see it.
2. **Get the current official mark of each brand.** Sources in order: a set the owner already uses, then Wikimedia Commons (the file page gives the year the mark was adopted). Look at each one: brands redraw their logos, and an old set is out of date in several places at once. Keep the originals in a source folder.
3. **Decide symbol or symbol with name, brand by brand.** With a label under the tile, a name inside the logo is only needed where the mark is not known without it. Remove a part by deleting its path from a copy of the source.
4. **Run the script**: `SHELL_BIN=… PLAYWRIGHT=…/node_modules node scripts/plate.mjs <sources> <output>`. It measures visible pixels, not the viewBox, then writes a new viewBox: same 5:3 plate, ink centred, width x height equal across logos, within a maximum box.
5. **Use one CSS box** in the plate's shape (116 x 70, or 80 x 48 on a phone), `flex: none`, and a fixed gap to the label. No rule for a single brand.
6. **Look at desktop and phone.** Measure in the browser that every image box is the same size and that the gap to the label is the same on every tile.

## Notes & gotchas

- Equal height or equal width both look wrong. Equal area with a maximum box is what reads as even.
- A white shape on a transparent logo counts as ink; on a white tile it looks off-centre. Delete it from the source copy.
- A logo with `<style>` classes or ids is safe in an `<img>`; inlined into one page, the classes of two logos collide.
- Logos belong to their owners: use them to name the brand, unaltered in colour and shape, with a line saying so.

## Outputs

- One SVG per brand, same shape and same optical size, ready for a single CSS box.

## Changelog

- `2026-12-08` — first version, from a 16-logo brand grid.

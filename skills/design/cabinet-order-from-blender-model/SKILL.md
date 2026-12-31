---
name: cabinet-order-from-blender-model
description: Turn a parametric Blender room/kitchen model (Python build scripts) into a pricing-ready cabinet order package — numbered cutaway plan PNG, multi-page PDF, multi-sheet Excel workbook with live formulas, automated wall-closure checks, and automatic "What Changed Since the Last Draft" diffs without needing Blender installed on Linux. Use when extracting a cabinet/millwork takeoff from a finished room model or rebuilding the list for a new draft. Not for creating the 3D model itself.
version: 1.0.0
category: design
private: false
last_verified: 2026-12-25
verified_by: avi
---

# cabinet-order-from-blender-model

_Derive a pricing-ready cabinet order list (numbered plan + PDF + Excel + draft diff) directly from parametric Blender Python scripts — in pure Python, with zero Blender dependency._

## When to use

- A parametric Blender room/kitchen model (`build_*.py`) is locked and the owner needs a vendor-ready cabinet order list (PDF + Excel + numbered plan) for pricing.
- A new draft updates cabinet widths, depths, heights, or layouts and the order list must rebuild in one command with an automatic "What Changed Since the Last Draft" page.

## When NOT to use

- Building or editing the 3D Blender model or renders — finish the model first, then run this takeoff last.
- General non-geometric documents or tables — use `design/documents`.

## Required tools

- `python3` with `pyyaml`, `openpyxl`, `Pillow`, `reportlab`
- `pdftoppm` (for visual inspection of every generated PDF page as an image)

## Workflow

1. **Capture live geometry in pure Python (no Blender needed).** Write a lightweight shim module (`model_capture.py`) that stubs `bpy`, `bmesh`, `mathutils`, and any helper modules carrying room/cabinet constants (`TOE_H`, `BASE_TOP`, `CTR_TOP`, `FRONT`, `TOP`), then executes the model's `main()` in memory. Intercept every `cab()`, `box()`, `counter()`, `cooktop()`, `fridge()`, and garage helper call to record exact `(x0, x1, y0, y1, z0, z1)` bounding boxes, facing direction, and door/drawer layout counts.
   - Distinguish **carcass depth** vs **overall depth with front (`+0.75"`)** so drawn sizes and real cabinet box depths are both shown accurately.
   - Add an optional `face_override` in metadata for `box`-based fillers/end panels so width along the wall vs depth is never swapped.
2. **Keep non-geometric decisions in one small YAML file (`cabinet_spec.yaml`).** Store only what geometry cannot express: zone grouping, hinge sides, inside fittings, finish & exposed finished sides, nearest standard cabinet sizes, status (`Standard size likely` / `Likely custom` / `Needs a decision`), buildability flags, hardware from other vendors, and the pre-order field tape checklist. Auto-capture any newly added model cabinets not yet in the YAML so a new draft never silently drops a box.
3. **Run automated wall-closure math on every wall.** Sum captured cabinet widths + appliance openings + documented gaps/voids along every wall and compare directly against the taped wall length (`PASS` / `CHECK` / `FAIL`). Never hardcode sums.
4. **Split custom assemblies (e.g., appliance garages) into real orderable parts.** Break each custom garage into carcass/divider/pocket, loose matching doors, third-party slides/tambour tracks, interior lighting (positioned so stowed doors never block it), and trim; place all non-vendor parts on a dedicated sourcing page/tab citing ONLY directly verified public URLs and prices.
5. **Render collision-free numbered plan + mixed-orientation PDF + formula-driven Excel.**
   - Project live `(x, y)` coordinates onto the raw orthographic plan PNG using the model's exact camera frame (`cx, cy, span_x, span_y`); apply spring-repulsion nudging + leader lines so badges never collide, using solid vs ring badges to distinguish base/tall from upper/garage units.
   - Use `reportlab` `BaseDocTemplate` with Portrait pages for the Cover (including a clear **FOR PRICING ONLY** banner) + Full-Page Numbered Plan, and Landscape pages for wide order tables, buildability flags, wall-closure checks, field tape checklist, and a separate Appliances & Countertops reference page.
   - Emit an `openpyxl` workbook with live `=IF(price="","",qty*price)` and `=SUM(...)` formulas, auto-filters, frozen panes, and empty columns for vendor SKU codes and prices.
6. **Snapshot & prove draft-to-draft diffing.** Save `draft-snapshot.json` on each build and compare against `--prev` on subsequent runs to auto-append a **"What Changed Since the Last Draft"** PDF page and Excel sheet (added, removed, resized W/H/D, moved, plus wall-closure delta). Prove the pipeline on an isolated throwaway copy where one cabinet width changes, then delete the throwaway copy.
7. **Visually inspect every single PDF page.** Run `pdftoppm -png` and inspect every page as an image before shipping — catch orphan zone banners (fix with `CondPageBreak`), header collisions on Portrait pages, mid-word table header wraps, and exposed-side filter bugs (`"Unfinished"` matching `"finished"`).

## Inputs

- Model directory containing the parametric Blender build scripts (plus clean raw cutaway plan PNG).
- Hand-kept `cabinet_spec.yaml` for non-geometric metadata.
- Optional `--prev draft-snapshot.json` for change tracking.

## Outputs

- `plan-numbered.png` — collision-free numbered cutaway plan
- `<project>-cabinet-order.pdf` — print-ready multi-page pricing & buildability dossier
- `<project>-cabinet-order.xlsx` — multi-sheet ordering workbook with live formulas
- `draft-snapshot.json` — baseline geometry snapshot for the next draft diff

## Notes & gotchas

- **Dummy `dict` `__contains__` trap:** If stubbing Blender's `node.inputs` with a dict subclass that returns `True` for `__contains__`, use `if not dict.__contains__(self, key):` inside `__getitem__` to avoid `KeyError`, and define `__iter__` returning `iter(())` on dummy objects so `bmesh` face loops stay no-ops.
- **Exposed finished sides filter:** Match explicit uppercase `FINISHED` and exclude `UNFINISHED` so dead corner voids or unfinished tambour sheets are never listed as factory-finished cabinet sides.
- **Never invent vendor SKUs, prices, or availability:** Mark catalog fit as *likely* until verified inside the vendor's dealer portal; cite only public URLs and prices actually observed.
- **Draft update loop order:** Always run `3D model → realistic renders → cabinet order script` so the list stays locked to the approved visuals.

## Changelog

- `2026-12-25` — v1.0.0 created and verified on one real kitchen (55 numbered plan items, 5 millwork lines, 11 wall-closure checks, 19-page PDF, 7-sheet Excel, throwaway Draft 8 diff proven).

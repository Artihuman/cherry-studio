---
name: canvas-svg
description: 'Create an SVG illustration slot and caption on the active canvas, ready for Mermaid rendering.'
version: 1.0.0
---

# Canvas SVG Illustration

Place an SVG illustration slot on the active canvas with a short description. Backed by
the `svg-illustration` recipe in `canvasSkills.ts`.

## When to Use This Skill

Use this skill when the user asks for:

- A diagram, flowchart, mind map or icon-style illustration on a canvas
- A vector graphic that should stay sharp when exported
- A placeholder layout before an Mermaid definition is rendered

The recipe emits two items: an `svg` item and one explanatory `text` item. It deliberately
does not generate the SVG itself.

## Parameters

| Parameter | Type | Notes |
| --- | --- | --- |
| `prompt` | string | Description of the illustration; becomes the caption text. |
| `body` | string | Fallback caption when `prompt` is absent. |
| `assets` | string[] | First entry may be an existing workspace-relative `.svg` path. |

The SVG box occupies roughly 62% of the board width and 58% of its height, centered with
a caption beneath it.

## Compose the Board

The recipe is exposed by the `canvas` tool as the `skill` action: it places the SVG slot and
its caption and appends them in one revision.

1. If you have a Mermaid definition, render it with `MermaidRenderService.renderMermaidSvg`
   first, save the SVG to a local `.svg` file and import it (see below).
2. `canvas_list` to find the canvas, then `canvas_open` to read its `relativePath` and
   current `revision`.
3. Call the `canvas` tool with `action: "skill"`, those `relativePath` / `revision`
   (as `baseRevision`), `skillId: "svg-illustration"` and the parameters above — including
   the imported `.svg` path as `params.assets[0]`.
4. The reply is a summary (`revision`, `itemCount`, recent `itemIds`), not the whole board.
   Call `canvas_open` when you need the full document, and `action: "patch"` with the new
   `baseRevision` to fill in a path that was still a placeholder.

Example:

```
canvas_list({})
canvas_open({"relativePath":"diagram.canvas.json"})        // → revision 2
canvas({"action":"skill","relativePath":"diagram.canvas.json","baseRevision":2,
        "skillId":"svg-illustration",
        "params":{"prompt":"Flowchart: idea -> draft -> review",
                  "assets":[".canvas-assets/vector-<uuid>.svg"]}})
```

A stale `baseRevision` is rejected — read the canvas again instead of guessing a revision.
The call requires user approval.

## Asset Handling

Artifact ids and absolute paths are invalid in `svg.relativePath`:

1. Render or receive the SVG content and write it to a local `.svg` file.
2. Get it into `.canvas-assets/` with the Canvas UI import (`importSvg` → IPC `canvas.import_svg`). The Agent has no import tool, so either reuse a path that already exists in the workspace or ask the user to import the SVG in the Canvas UI.
3. Use the returned path, for example `.canvas-assets/vector-<uuid>.svg`, as `relativePath`.
   The canvas schema only accepts a lowercase or uppercase `.svg` extension.
4. When filling a placeholder after insertion, update the SVG item's `relativePath`
   through the canvas document write path; do not hand-edit the JSON with a raw id.
5. Raster images produced from prompts still go through `importImage` — this skill is
   specifically for SVGs. There is no text-to-video capability here.

`.canvas-assets/templates/placeholder.svg` is a schema-valid layout placeholder and must
be replaced before the result is considered complete.

## Limits and Gotchas

- Maximum **500 items** per canvas; this recipe emits two.
- Coordinates must be non-negative and at most **10,000**, with `x + width` and `y + height`
  inside the document.
- Do not inline raw SVG markup into a canvas item; only a workspace-relative path is valid.
- No connectors are created by this skill.

---
name: canvas-grid-comic
description: 'Compose a 4/6/9-panel comic grid on the active Cherry Studio canvas.'
version: 1.0.0
---

# Canvas Grid Comic

Build a comic or storyboard with evenly sized panels on the active canvas. This is an
in-app skill backed by the `grid-comic` recipe in `canvasSkills.ts`.

## When to Use This Skill

Use this skill when the user asks for:

- A four-panel, six-panel or nine-panel comic ("宫格漫画", "四格漫画", "九宫格")
- A storyboard, sequence of scenes, or step-by-step visual narrative
- A reusable grid layout with one image slot per cell

Treat repeated mentions of "宫格漫画" as one request; there is a single unified
4/6/9 template.

## Parameters

| Parameter | Type | Notes |
| --- | --- | --- |
| `columns` | number | Cell count: `4` (2x2), `6` (3x2), `9` (3x3). The tool accepts only these three values and rejects anything else; omitting it means 4. |
| `title` | string | Optional series title; used as the caption prefix when `body` is absent. |
| `body` | string | Optional per-panel caption; each panel gets a numbered caption. |
| `style` | string | Optional visual style hint passed to downstream image generation. |
| `assets` | string[] | Optional workspace-relative image paths, one per panel. Missing entries use a placeholder path. |

The recipe divides `document.width/height` evenly, keeps a gutter between panels, and
attaches images/captions to their panel frame via `frameId`. It never creates connectors.

## Compose the Board

The recipe is exposed by the `canvas` tool as the `skill` action: it lays the grid out and
appends it in one revision. It never moves or deletes existing items and never creates
connectors.

1. `canvas_list` to find the canvas, then `canvas_open` to read its `relativePath` and
   current `revision`.
2. Call the `canvas` tool with `action: "skill"`, those `relativePath` / `revision`
   (as `baseRevision`), `skillId: "grid-comic"` and the parameters above.
3. The reply is a summary (`revision`, `itemCount`, recent `itemIds`), not the whole board.
   Call `canvas_open` when you need the full document, and `action: "patch"` with the new
   `baseRevision` to swap placeholder panels for imported images.

Example:

```
canvas_list({})
canvas_open({"relativePath":"storyboard.canvas.json"})     // → revision 3
canvas({"action":"skill","relativePath":"storyboard.canvas.json","baseRevision":3,
        "skillId":"grid-comic","params":{"columns":6,"title":"Morning","body":"Panel","style":"flat illustration"}})
```

A stale `baseRevision` is rejected — read the canvas again instead of guessing a revision.
The call requires user approval.

## Asset Handling

Generated images from `PaintingTool.generateImageFromPrompt` are Artifact file **ids**.
They must not be written into an image item's `relativePath` — the canvas schema rejects
non-workspace-relative paths.

1. Save/retrieve the generated image as a local file.
2. Get it into `.canvas-assets/` with the Canvas UI import (`importImage` → IPC `canvas.import_image`). The Agent has no import tool, so either reuse a path that already exists in the workspace or ask the user to import the file in the Canvas UI.
3. Put the returned `relativePath` (for example `.canvas-assets/image-<uuid>.png`) into the
   image item. Supported extensions: `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`.
4. If you have an existing video instead of a still, use `importMedia` with `kind: "video"`
   and reference that path. There is no text-to-video step in this skill.

Placeholder paths such as `.canvas-assets/templates/placeholder.png` are schema-valid
layout slots; replace them with real imported paths before presenting final artwork.

## Limits and Gotchas

- A canvas holds at most **500 items**; a 9-panel grid with captions uses 27 items.
- Coordinates must be non-negative and at most **10,000**, and `x + width` / `y + height`
  must stay inside the document bounds.
- Do not add connector items; panel relationships are expressed with frames.
- If the user only supplies a prompt and no assets, keep the placeholder slots and tell
  them which panels still need images.

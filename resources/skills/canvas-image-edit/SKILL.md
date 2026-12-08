---
name: canvas-image-edit
description: 'Place an image editing slot on the active canvas with crop, background removal and stylize hints.'
version: 1.0.0
---

# Canvas Image Edit

Prepare an image editing composition on the active canvas. Backed by the `image-edit`
recipe in `canvasSkills.ts`.

## When to Use This Skill

Use this skill when the user asks for:

- Cropping, trimming or resizing an existing image on a canvas
- Removing or replacing a background
- Stylizing a photo (for example watercolor, flat vector, film grain)
- A before/after workspace where the edited image will be inserted later

The recipe emits one `image` item and one `text` item listing the requested edit mode and
prompt. Actual pixel editing is performed by a downstream engine, not by this skill.

## Parameters

| Parameter | Type | Notes |
| --- | --- | --- |
| `assets` | string[] | First entry is the source image's workspace-relative path. |
| `style` | string | Edit mode, e.g. `crop`, `remove-background`, `stylize`. Defaults to `crop`. |
| `prompt` | string | Extra instructions appended to the edit-mode text. |
| `title` / `body` | string | Accepted but unused by this recipe. |

The image occupies about 62% of the inner width; the edit notes sit alongside it. All
boxes are clamped to the current document.

## Compose the Board

The recipe is exposed by the `canvas` tool as the `skill` action: it places the image slot
and the edit notes and appends them in one revision.

1. `canvas_list` to find the canvas, then `canvas_open` to read its `relativePath` and
   current `revision`.
2. Call the `canvas` tool with `action: "skill"`, those `relativePath` / `revision`
   (as `baseRevision`), `skillId: "image-edit"` and the parameters above.
3. Run the requested edit in the image engine, save the result, import it, then replace the
   placeholder `relativePath` with `action: "patch"` using the revision from the skill reply.
4. The skill reply is a summary (`revision`, `itemCount`, recent `itemIds`), not the whole
   board — call `canvas_open` only when you need the full document.

Example:

```
canvas_list({})
canvas_open({"relativePath":"shot.canvas.json"})           // → revision 4
canvas({"action":"skill","relativePath":"shot.canvas.json","baseRevision":4,
        "skillId":"image-edit",
        "params":{"style":"remove-background","prompt":"Keep soft shadows",
                  "assets":[".canvas-assets/photo.png"]}})
```

A stale `baseRevision` is rejected — read the canvas again instead of guessing a revision.
The call requires user approval.

## Asset Handling

`generateImageFromPrompt` returns an Artifact file id, which must never be written
directly into `image.relativePath` — the canvas schema requires a workspace-relative path:

1. Ensure the source/edited image exists as a local file.
2. Get it into `.canvas-assets/` with the Canvas UI import (`importImage` → IPC `canvas.import_image`). The Agent has no import tool, so either reuse a path that already exists in the workspace or ask the user to import the file in the Canvas UI.
3. Use the returned `relativePath` (for example `.canvas-assets/image-<uuid>.png`) in the
   image item. Supported extensions: `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`.
4. Video inputs use `importMedia` with `kind: "video"` and remain references to existing
   assets; there is no text-to-video step in this skill.

`.canvas-assets/templates/placeholder.png` is only a layout slot. Replace it with an
imported path once the edited image is ready.

## Limits and Gotchas

- Maximum **500 items** per canvas; this recipe emits two.
- Coordinates must be non-negative and at most **10,000**, with all items inside the
  document bounds.
- The edit text is an instruction placeholder, not proof that the edit was applied.
- No connectors are created by this skill.

---
name: canvas-poster
description: 'Compose a centered promotional poster with headline, subtitle and hero image on a canvas.'
version: 1.0.0
---

# Canvas Poster

Create a clean, centered promotional poster on the active canvas. Backed by the `poster`
recipe in `canvasSkills.ts`.

## When to Use This Skill

Use this skill when the user asks for:

- A poster, flyer, event banner or product launch visual
- A layout with a big headline, a supporting line and one hero image
- A quick composition that can be refined manually afterwards

## Parameters

| Parameter | Type | Notes |
| --- | --- | --- |
| `title` | string | Headline text (large text layer and frame title). Defaults to `Poster Title`. |
| `body` | string | Subtitle / supporting copy. Takes precedence over `prompt` and `style`. |
| `prompt` | string | Used as subtitle when `body` is absent; also a hint for image generation. |
| `style` | string | Visual style hint (color palette, mood, art direction). |
| `assets` | string[] | First entry is used as the hero image; missing entry uses a placeholder path. |

The recipe produces four items in paint order: one decorative frame covering the board
margins, one hero image, then the headline and subtitle text layers. Inner items are
assigned to the frame with `frameId`.

## Compose the Board

The recipe is exposed by the `canvas` tool as the `skill` action: it lays the layout out and
appends it in one revision. It never moves or deletes existing items.

1. `canvas_list` to find the canvas, then `canvas_open` to read its `relativePath` and
   current `revision`.
2. Call the `canvas` tool with `action: "skill"`, those `relativePath` / `revision`
   (as `baseRevision`), `skillId: "poster"` and the parameters above.
3. The reply is a summary (`revision`, `itemCount`, recent `itemIds`), not the whole board.
   Call `canvas_open` when you need the full document, and `action: "patch"` with the new
   `baseRevision` to replace the placeholder hero image or retune the copy.

Example:

```
canvas_list({})
canvas_open({"relativePath":"deck.canvas.json"})            // → revision 7
canvas({"action":"skill","relativePath":"deck.canvas.json","baseRevision":7,
        "skillId":"poster","params":{"title":"Summer Sale","body":"Up to 50% off","style":"bold warm colors"}})
```

A stale `baseRevision` is rejected — read the canvas again instead of guessing a revision.
The call requires user approval, so expect one confirmation per composition.

Adjust the document size first if the user asks for a print ratio; the recipe always
computes its boxes from the current `document.width/height`.

## Asset Handling

`generateImageFromPrompt` returns an Artifact file id, **not** a canvas path. Never put
an Artifact id in `image.relativePath`:

1. Write the generated image to a local file.
2. Get it into `.canvas-assets/` with the Canvas UI import (`importImage` → IPC `canvas.import_image`). The Agent has no import tool, so either reuse a path that already exists in the workspace or ask the user to import the file in the Canvas UI.
3. Use the returned `relativePath` (for example `.canvas-assets/image-<uuid>.png`) in the
   image item. Supported extensions: `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`.
4. Video backgrounds are out of scope here; if the user already has a video, use
   `importMedia(..., kind: "video")` and place it as a separate media item.

`.canvas-assets/templates/placeholder.png` is a valid layout placeholder; replace it
with the imported path before calling the result final.

## Limits and Gotchas

- Maximum **500 items** per canvas; this recipe emits four.
- Coordinates must be non-negative and at most **10,000**, with items fully inside the
  document bounds.
- Keep text short enough to read at the document's scale; long `body` values are truncated
  to the canvas text limit.
- No connectors are created; do not manually link the title to the image.

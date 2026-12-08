---
name: canvas-xiaohongshu
description: 'Compose a Xiaohongshu-style cover plus paged notes on the active canvas.'
version: 1.0.0
---

# Canvas Xiaohongshu Note

Create a vertical, multi-page social note (小红书图文) on the active canvas. Backed by
the `xiaohongshu` recipe in `canvasSkills.ts`.

## When to Use This Skill

Use this skill when the user asks for:

- A Xiaohongshu / RED note, image-text post, or carousel of note pages
- A cover followed by several content pages with title, body and image slots
- A portrait-oriented sequence laid out side by side on the board

## Parameters

| Parameter | Type | Notes |
| --- | --- | --- |
| `title` | string | Cover title; later pages append the page number. Defaults to `Note Title`. |
| `body` | string | Body copy repeated on each page; defaults to `Add page content`. |
| `prompt` | string | Fallback body copy when `body` is absent. |
| `style` | string | Optional visual style hint for generated images. |
| `assets` | string[] | Workspace-relative image paths. Page count is `assets.length + 1`, clamped to 2–6 pages. |

The recipe emits one frame per page plus a title text, body text and image slot inside
each frame. Every inner item is attached to its page frame with `frameId`.

## Compose the Board

The recipe is exposed by the `canvas` tool as the `skill` action: it lays the pages out and
appends them in one revision. It never moves or deletes existing items.

1. `canvas_list` to find the canvas, then `canvas_open` to read its `relativePath` and
   current `revision`.
2. Call the `canvas` tool with `action: "skill"`, those `relativePath` / `revision`
   (as `baseRevision`), `skillId: "xiaohongshu"` and the parameters above. Page count comes
   from `assets.length + 1`, so pass one asset per content page.
3. The reply is a summary (`revision`, `itemCount`, recent `itemIds`), not the whole board.
   Call `canvas_open` when you need the full document, and `action: "patch"` with the new
   `baseRevision` to replace placeholder images.

Example:

```
canvas_list({})
canvas_open({"relativePath":"note.canvas.json"})           // → revision 5
canvas({"action":"skill","relativePath":"note.canvas.json","baseRevision":5,
        "skillId":"xiaohongshu","params":{"title":"Weekend Guide","body":"Three things to try",
        "assets":[".canvas-assets/cover.png",".canvas-assets/p2.png"]}})
```

A stale `baseRevision` is rejected — read the canvas again instead of guessing a revision.
The call requires user approval.

If the board is landscape, pages are still portrait-shaped and centered vertically;
resize the document first if the user wants a specific export ratio.

## Asset Handling

Generated images from `PaintingTool.generateImageFromPrompt` are Artifact file ids and
must be imported before use:

1. Save the generated image to a local file.
2. Get it into `.canvas-assets/` with the Canvas UI import (`importImage` → IPC `canvas.import_image`). The Agent has no import tool, so either reuse a path that already exists in the workspace or ask the user to import the file in the Canvas UI.
3. Write the returned `relativePath` into the page's `image.relativePath`. Supported
   extensions: `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp`.
4. For an existing video clip, use `importMedia` with `kind: "video"` and reference its
   path; no text-to-video generation is performed by this skill.

The placeholder `.canvas-assets/templates/placeholder.png` marks pages whose image is
still missing. Tell the user which pages need artwork.

## Limits and Gotchas

- Maximum **500 items** per canvas; six pages produce 24 items.
- Coordinates must be non-negative and at most **10,000**, and items must stay inside
  the document.
- Body text is truncated to the canvas text limit; prefer short, scannable copy.
- Do not create connector items between pages; page order is the array order.

# Agent Note: Artifact Pane canvas core

Status: proposed

English | [中文](2026-12-06-artifact-pane-canvas-core.zh.md)

## Problem

Cherry Studio can preview text, images, documents, code, and live HTML in the Agent Artifact Pane, but it has no editable visual workspace for arranging content. Users and Agents cannot create a persistent text-and-shape document from the same file workflow. Opentu provides evidence for a canvas-centered interaction model, but importing its web/PWA shell, provider routing, service worker, and branding would duplicate Cherry Studio ownership and add unrelated infrastructure.

## Proposal

Add a lazy-loaded canvas editor for versioned `.canvas.json` files with three entry points: a dedicated Canvas page, the Agent Artifact Pane, and Agent tools. The first implementation owns only an editable board with a bounded set of primitives:

- Create a new canvas from the Artifact Pane inside the active workspace.
- Add and select rectangle, text, flowchart-node, mind-map-node, connector, image, audio, video, frame, and SVG items.
- Move selected items by dragging.
- Connect two diagram nodes through a directed or plain connector.
- Edit rectangle/node dimensions and text content through a compact inspector.
- Delete selected items from the keyboard or toolbar.
- Persist the complete document through the existing `FileEditSessionManager`, so conflict handling, autosave, refresh, recovery, and file observation stay owned by the established file-edit stack.
- Serialize a strict `schemaVersion: 1` JSON document with stable item IDs, board dimensions, item geometry, and text. Invalid documents remain raw text files and never enter the visual editor.
- Render through shared Cherry Studio UI primitives and semantic design tokens. The component carries no Opentu branding, assets, provider calls, credentials, service worker, plugin runtime, or cloud dependencies.
- Expose create/open/apply-patch as typed IpcApi commands and as Agent builtin tools. Read/open is available without a write prompt; create/patch is approval-gated. Agent conversation edits use structured operations, a trusted Agent session workspace, and revision CAS; models never receive an arbitrary filesystem path authority.
- Treat the workspace `.canvas.json` file as the only editable authority. A SQLite `canvas` table mirrors identity and searchable metadata (`workspaceId`, relative path, revision, content hash, item count, timestamps) but contains no editable geometry. A file commit may report `mirrorPending` after an index-write failure; subsequent open and file-edit commits reconcile it.
- Broadcast `canvas.changed` only after a committed file write. Every canvas surface subscribes to the typed event and refreshes its file-edit session or DataApi mirror. Missed events are recovered by reopening the file or refetching the index.
- Keep the dedicated Canvas page available as an internal browser/computer-use target. Generic UI automation may operate that page, but semantic create/patch work must still use the validated canvas commands and never bypass revision or workspace checks.

The source audit of Opentu is informational input. The implementation re-expresses behavior in Cherry Studio TypeScript and renderer architecture rather than importing its application shell or copying branded assets. Any substantial source-derived algorithm must retain the MIT notice identifying Copyright (c) 2025 ljquan.

PPT export, image/video/audio generation, task queues, knowledge integration, iframe tools, collaboration, and arbitrary plugin execution are outside this Spec. Diagram rendering remains editable through the canvas's typed node/connector model; Mermaid parsing, automatic graph layout, and slideshow conversion remain outside it.

## Alternatives considered

- Port the Opentu `drawnix` package wholesale: rejected for the first layer because it carries a separate board model, stores, plugins, dependencies, generated assets, and assumptions that overlap Cherry Studio's file and UI ownership.
- Add a standalone webview that hosts Opentu: rejected because it creates a second application, isolates persistence from Cherry's file recovery, and leaves security and update ownership unclear.
- Store canvas state in Cache or Preference: rejected because a canvas is user-created, durable structured content owned by the file workspace.
- Use SVG as the persisted source: rejected because the first-layer document needs stable item IDs and typed geometry; SVG export can be added later from the JSON authority.

## Acceptance criteria

- AC1 — Selecting "New canvas" in the Agent Artifact Pane creates a writable `.canvas.json` file in the active workspace, opens it immediately, and the file remains visible in the file tree (verification: renderer and Electron; owner: implementer)
- AC2 — A valid canvas opens in the visual editor and supports add, select, drag, edit, and delete for rectangle and text items; geometry updates remain deterministic (verification: renderer; owner: implementer)
- AC3 — Invalid JSON, unknown schema versions, and unsupported item kinds remain available as raw text without crashing the pane; users can correct the file and reopen it as a canvas (verification: renderer; owner: implementer)
- AC4 — Canvas edits use the existing file edit session, observe autosave/manual-save preference, survive closing and reopening the file, and retain the existing external-change conflict and recovery UI (verification: renderer and Electron; owner: implementer)
- AC5 — No provider, credential, network, cloud, Opentu branding, or third-party visual asset path is introduced by the canvas core (verification: source review; owner: implementer)
- AC6 — The canvas editor is lazy-loaded, and opening the Artifact Pane without a canvas does not load its module (verification: unit and renderer; owner: implementer)
- AC7 — New user-visible strings exist in every renderer locale without placeholders (verification: i18n gate; owner: implementer)
- AC8 — The focused renderer tests, changed-file lint/format, Node typecheck, and Electron create/edit/reopen scenario pass (verification: renderer, unit, Electron; owner: implementer)
- AC9 — The dedicated `/app/canvas` page lists registered workspaces and mirrored canvases, creates a canvas, and edits the same file authority used by the Artifact Pane (verification: renderer and Electron; owner: implementer)
- AC10 — Agent canvas tools are offered only for an Agent session, resolve the trusted workspace from the session, allow read/open without a write prompt, require approval for create/patch, and never accept an arbitrary workspace path (verification: unit and Agent runtime; owner: implementer)
- AC11 — UI and Agent patches use the same strict operation schema and CAS; a stale revision fails without changing the file or mirror, while a committed patch emits one `canvas.changed` event (verification: unit and IPC; owner: implementer)
- AC12 — The SQLite mirror remains a derived read model: it stores no editable document body, a committed file records `mirrorPending` on index failure, and the next open or file-edit commit repairs that row (verification: database and IPC; owner: implementer)
- AC13 — A canvas changed by an Agent updates another open renderer surface, and reopening after a missed event loads the file revision (verification: Electron; owner: implementer)
- AC14 — General browser/computer-use automation is limited to the internal Canvas page target; it does not receive a second renderer-to-file write path or bypass the canvas command validation (verification: source review and Electron; owner: implementer)
- AC15 — Flowchart and mind-map nodes can be created, connected, moved, edited, deleted, and reopened in both the standalone page and Artifact Pane (verification: renderer and Electron; owner: implementer)
- AC16 — Agent patches can add, update, reconnect, label, and remove node/connector items; connector endpoints must be distinct existing nodes, and deleting a node removes its attached connectors (verification: unit and IPC; owner: implementer)
- AC17 — Users can import a supported raster image through the standalone page or Artifact Pane; the file is copied into the current workspace, rendered in the board, moved, resized, described with alt text, deleted, and reopened (verification: renderer and Electron; owner: implementer)
- AC18 — Agent image patches accept only supported image paths relative to the trusted workspace and reject external, escaped, missing, or non-image paths without changing the canvas (verification: unit and IPC; owner: implementer)
- AC19 — Users can import supported audio/video files into the standalone page or Artifact Pane, play them with native controls, move/resize them, edit their title, delete them, and reopen them (verification: renderer and Electron; owner: implementer)
- AC20 — Agent audio/video patches accept only supported media paths relative to the trusted workspace and reject external, escaped, missing, or wrong-kind paths without changing the canvas (verification: unit and IPC; owner: implementer)
- AC21 — Users can create multiple 16:9 frames, navigate among them, move a frame with its assigned contents, add content directly into the active frame, edit frame titles, and reopen the document (verification: renderer and Electron; owner: implementer)
- AC22 — Users and Agents can add a workspace-relative SVG; the Renderer sanitizes active content and external references before display, and a missing or non-image reference fails without changing the canvas (verification: renderer, unit, IPC, and Electron; owner: implementer)

## Risks

- A custom editor can grow into a second board engine. The first layer deliberately limits item kinds and omits selection transforms, automatic graph layout, undo, collaboration, and import/export.
- Dragging must not convert pointer movement into frequent disk writes. Editor state updates the file session draft in memory; the existing autosave owner controls persistence.
- JSON validation must fail closed without hiding the file. Raw-text fallback preserves recoverability but can expose malformed content in the code editor.
- New canvas documents are workspace files, so they participate in the Agent's normal filesystem permissions, backup, export, deletion, and attachment behavior.
- Visual interaction needs real Electron pointer evidence; component tests can prove state transitions but not drag feel, clipping, or focus behavior.
- File and SQLite cannot be committed atomically. The Spec therefore declares file authority and `mirrorPending`; a failed mirror write is explicit, never a silent success.
- Browser/computer-use automation has weaker semantic guarantees than structured Agent patches. Structured commands remain the only authoritative write API; UI automation is a fallback for visual workflows, not a bypass.
- Diagram connectors are stored by node identity rather than port geometry. Moving a node recalculates the visible line, while advanced routing, edge handles, and cycles remain outside this layer.
- Image objects reference copied workspace files rather than embedding bytes. Renaming or deleting a referenced file can therefore leave an explicit unavailable-image state until the canvas reference is repaired.
- Audio and video use workspace-relative copied files and native renderer controls. Playback state is transient; the canvas persists identity, geometry, and title only.
- Frames are persistent canvas items rather than a parallel slide file format. Navigation changes the SVG viewBox; moving a frame moves its associated items, and deleting a frame leaves its contents on the main board.
- SVG source remains a workspace file. Before display, DOMPurify removes scripts, foreign content, animation, and external references; SVG output is never inserted as raw DOM or sent to a renderer URL unchanged.

/**
 * Shared file operation types still used by main-side services.
 *
 * IpcApi route contracts live in `src/shared/ipc/schemas/file.ts`; do not add
 * renderer-facing method surfaces here. Move these retained service and
 * transport types to schema inference as their remaining consumers migrate.
 */

import type { CleanupPolicy, FileEntryId } from '@shared/data/types/file'

import type { AbsoluteFilePath, Base64String, FileVersion, UrlString } from './common'

export type { AbsoluteFilePath, DirectoryListOptions, FileVersion } from './common'

export interface ReadResult<T> {
  content: T
  mime: string
  version: FileVersion
}

// ─── IPC Params ───

/**
 * Params for creating a Cherry-owned (internal) FileEntry.
 *
 * Always produces a fresh entry with a new UUID — no conflict resolution.
 *
 * ## Why a `source` discriminator union?
 *
 * `name` and `ext` are display metadata. They can sometimes be derived from
 * the content source, but not always. Rather than taking them all as optional
 * and letting callers silently pass redundant (or contradictory) values, we
 * enumerate the four content sources and type-gate the fields that each one
 * can or cannot derive:
 *
 * | source   | name derivation          | ext derivation              | caller must pass  |
 * |----------|--------------------------|-----------------------------|-------------------|
 * | `path`   | `basename(path)`         | `extname(path)`             | — (path only)     |
 * | `url`    | URL tail / CD header     | URL suffix / Content-Type   | — (url only)      |
 * | `base64` | no origin                | mime → ext lookup           | `name?` (UX)      |
 * | `bytes`  | no origin                | no origin                   | `name`, `ext`     |
 *
 * "Can derive" ⇒ the field is **absent** from that branch — preventing
 * callers from accidentally passing a `name` that disagrees with `basename(path)`.
 * "Cannot derive" ⇒ the field is **required** (or optional-with-fallback for
 * UX names, where the caller has a legitimate choice).
 *
 * See `file-arch-problems-response.md` for the full rationale (extension of A-7).
 *
 * TODO(file-ipc types): this union hand-mirrors `createInternalEntryInputSchema`
 * (`src/shared/ipc/schemas/file.ts`) and so re-declares the shared `cleanupPolicy`
 * per branch. What used to block collapsing it into
 * `z.infer<typeof createInternalEntryInputSchema>` is gone: `path` was already
 * fine, and `url` / `data` no longer widen to plain `string` now that
 * `UrlStringSchema` / `Base64StringSchema` carry `UrlString` / `Base64String`.
 * What is left is to confirm the remaining fields (`name`, `ext`) infer to the
 * same types this union declares, then delete it and let `cleanupPolicy` live in
 * one place. Deferred to the File IPC → IpcApi migration (see the matching TODO
 * in `schemas/file.ts`). Until then, keep the two in sync by hand.
 */
export type CreateInternalEntryIpcParams =
  | {
      /** Copy the file at `path` into Cherry storage. `name` / `ext` derived from basename+extname. */
      source: 'path'
      path: AbsoluteFilePath
      /** Cleanup intent for the new entry — see docs/dev/references/file/file-entry-cleanup.md §4.1. */
      cleanupPolicy: CleanupPolicy
    }
  | {
      /** Download the URL into Cherry storage. `name` / `ext` derived from URL tail, Content-Disposition, and Content-Type. */
      source: 'url'
      url: UrlString
      /** Cleanup intent for the new entry — see docs/dev/references/file/file-entry-cleanup.md §4.1. */
      cleanupPolicy: CleanupPolicy
    }
  | {
      /** Decode `data:<mime>;base64,...` and write into Cherry storage. `ext` derived from mime; caller may override the UX display name. */
      source: 'base64'
      data: Base64String
      /** Optional display name override. If omitted, FileManager synthesizes one (e.g. `Pasted Image 2026-04-21`). */
      name?: string
      /** Cleanup intent for the new entry — see docs/dev/references/file/file-entry-cleanup.md §4.1. */
      cleanupPolicy: CleanupPolicy
    }
  | {
      /** Write raw bytes into Cherry storage. No derivation possible — caller is the sole authority for `name` and `ext`. */
      source: 'bytes'
      data: Uint8Array
      /** Display name without extension. */
      name: string
      /** File extension without leading dot (e.g. `'pdf'`), or `null` for extensionless. */
      ext: string | null
      /** Cleanup intent for the new entry — see docs/dev/references/file/file-entry-cleanup.md §4.1. */
      cleanupPolicy: CleanupPolicy
    }

/**
 * Params for ensuring an entry exists for a user-provided (external) path.
 * Pure upsert semantics on `externalPath`: if an entry with the same path
 * exists, it is returned as-is; otherwise a new row is inserted. External
 * rows carry no stored `size` (always `null`); live values come from
 * `getMetadata`. External entries cannot be trashed, so no "restore" branch
 * is possible.
 *
 * ## Canonicalization
 *
 * `externalPath` is typed as `AbsoluteFilePath` at this IPC boundary — shape-validated
 * only (absolute form, no null bytes; see `AbsoluteFilePathSchema`), NOT canonicalized.
 * Canonicalization into the stored `CanonicalFilePath` form (byte-faithful
 * lexical cleanup: resolve segments, strip trailing separator, drive-letter
 * upcase — NOT Unicode-normalized) happens inside `ensureExternalEntry`, via
 * `canonicalizeFilePath()` (`@shared/utils/file/canonicalize`) — not at IPC
 * parse time.
 *
 * The two gates are not the same set, so passing this boundary does NOT
 * guarantee the entry can be created: a UNC `externalPath` is a valid
 * `AbsoluteFilePath` and is accepted here, then rejected by
 * `canonicalizeFilePath()` inside `ensureExternalEntry`. UNC files can be read
 * and copied into internal entries; they cannot become external ones.
 *
 * What stays main-only is the **disambiguation** step beyond canonicalization:
 * `ensureExternalEntry` additionally runs `fs.realpath` to resolve
 * case-insensitive-filesystem collisions (see `internal/entry/create.ts`),
 * which depends on main-only FS APIs. Skipping that disambiguation silently
 * misses entries on case-insensitive filesystems and after symlink
 * resolution — which is why it stays a main-side concern.
 */
export type EnsureExternalEntryIpcParams = {
  externalPath: AbsoluteFilePath
  /** Cleanup intent for the new entry — see docs/dev/references/file/file-entry-cleanup.md §4.1. */
  cleanupPolicy: CleanupPolicy
}

// ─── IPC Result ───
//
// These service result shapes mirror the strict IpcApi schemas: `failed` carries
// no `id` on create / no `sourceRef` on mutation, and `succeeded` carries
// `sourceRef` on create.

/**
 * Result shape for batch *mutations* on existing entries — `batchTrash`,
 * `batchRestore`, `batchPermanentDeleteFromTrash`, and
 * `batchRemoveFromLibrary`. Each input is a `FileEntryId`, so both halves of
 * the result are id-keyed.
 *
 * `succeeded` and `failed` together cover the input set exactly once. Order
 * within `succeeded` matches the input order; order within `failed` is
 * insertion order from the underlying loop.
 */
export interface BatchMutationResult {
  succeeded: FileEntryId[]
  failed: Array<{ id: FileEntryId; error: string }>
}

/**
 * Result shape for batch *creation* of entries — `batchCreateInternalEntries`,
 * `batchEnsureExternalEntries`. Inputs carry no pre-existing id, so every
 * entry on both `succeeded` and `failed` is keyed by an opaque `sourceRef`
 * supplied by the producer:
 *
 * - `batchCreateInternalEntries` uses an input-index label (`#0`, `#1`, …).
 * - `batchEnsureExternalEntries` uses the input `externalPath`.
 *
 * `succeeded` items carry both the freshly-created `id` and the originating
 * `sourceRef`, so callers can correlate created entries back to the input
 * array without re-deriving from positional ordering (which is brittle when
 * within-batch dedup collapses two inputs to one row). `failed` items carry
 * only `sourceRef` because no id was ever materialized.
 */
export interface BatchCreateResult {
  succeeded: Array<{ id: FileEntryId; sourceRef: string }>
  failed: Array<{ sourceRef: string; error: string }>
}

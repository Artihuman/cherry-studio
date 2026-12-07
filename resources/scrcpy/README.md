# Vendored scrcpy server

`scrcpy-server-v3.3.3.jar` is the unmodified server artifact from
<https://github.com/Genymobile/scrcpy/releases/download/v3.3.3/scrcpy-server-v3.3.3>
(90,164 bytes, sha256 `7e70323ba7f259649dd4acce97ac4fefbaa8102b2c6d91e2e7be613fd5354be0`),
licensed under Apache-2.0 (see `LICENSE` and `NOTICE`).

It is checked in rather than fetched by `scripts/download-binaries.js` because:

- it is the same artifact on every platform (no per-arch matrix), and
- `resources/binaries/` is reserved for the download cache that
  `verifyBundledBinaries` validates at packaging time; a hand-placed file there
  would be rejected.

The jar must stay in lockstep with the client protocol implementation in
`@yume-chan/adb-scrcpy` (`AdbScrcpyOptions3_3_3`). Bumping one requires bumping the
other, and the version in the filename is parsed by nothing — it is documentation.

Consumed by `src/main/features/android/stream/scrcpyVideoSession.ts`, which pushes
it to `/data/local/tmp/cherry-scrcpy-server.jar` each time a stream starts.

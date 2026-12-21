# English Vocab plugin (archived / stopped maintenance)

> **Archived — do not install this as a new OpenCode plugin.** The last public plugin release is tag `v0.11.1`; its code is kept here only as historical reference.

The maintained product is the standalone Windows desktop app **Mira** in `apps/desktop/` (see the repository root `README.md`). The desktop app reuses the small shared core modules under `src/core/` (history aggregation, dictionary lookup, local bridge protocol and service) as a library; the old OpenCode plugin entry (`src/index.ts`, `src/gui.tsx`, `src/rpc.ts`) and its build artifacts are frozen and unsupported.

If you previously used the OpenCode plugin, start the desktop app instead, open **Pairing** to copy the Bridge URL + Token, and update the browser extension options page to point at the desktop app.

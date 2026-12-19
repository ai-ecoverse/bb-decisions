# bb-decisions

The bb plugin `decisions`: an action-oriented sidebar (from GTD Sidebar), the homepage Decisions inbox, decision cards and coordinator rows.

- Check a change with `bun run typecheck`, `bun run test`, `bun run lint` and `bunx oxfmt .`, then `bb plugin build .`.
- Agent-facing text (tool descriptions, thread snippets) lives in `instructions/`; read it with `instructionFiles` from `vendor/instructions`. Do not inline it in code.
- `vendor/` is copied from smsunarto/bb-plugins `packages/`. Keep it to the files this plugin imports; the app builder scans every file in the repository for Tailwind classes.
- Server-side imports keep their `.ts` extension: bb loads path installs' TypeScript directly, and the Node tests run it with type stripping.
- Test plugin changes on a separate bb instance (`bb-app --data-dir <dir> --server-port <port> --host-daemon-port <port>`) before reloading the live one.

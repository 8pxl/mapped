# Agent guidelines

## Commits

- Never add an AI assistant (Claude or any other) as a co-author on commits. No `Co-Authored-By` trailers for agents.
- Use semantic commit messages (Conventional Commits): `feat:`, `fix:`, `refactor:`, `style:`, `docs:`, `chore:`, `perf:`, `test:`, `build:`, `ci:`.
- Commit often: one logical change per commit, not one large commit at the end.

## Stack

- Vite + React 19 + TypeScript. State lives in a zustand store (`src/store.tsx`): settings, the current round, and actions such as `pick`, `start` and `goMenu`.
- The map (`src/map.ts`) is imperative D3, kept outside React on purpose: zoom and pan write to the DOM every frame. `components/Play.tsx` creates it, registers it with the store, and routes its events into store actions.
- Game rules (`src/game.ts`), score sharing and challenge links (`src/share.ts`), the spaced-repetition review deck (`src/review.ts`), the daily puzzle's themes and saved runs (`src/daily.ts`), country data (`src/data.ts`), the detailed world atlas that only the lazily loaded play screen needs (`src/atlas.ts`), regions (`src/regions.ts`) and island zones (`src/zones.ts`) are framework-free.
- Pushes to `master` deploy to Netlify (mapped.keijay.me) via a build hook.

## Compute budget

The dev machine is a Raspberry Pi 4 (4 cores, 8 GB, SD card) shared with other projects, often at a load average above 40. Treat CPU, memory and wall time as scarce.

- Type-check with `npm run typecheck`. Run `npm run build` only when you need `dist/` (bundle sizes, a preview), and once per commit: if `dist/` is already built from HEAD, reuse it.
- Subagents: at most two at a time may build, serve or drive a browser. Share one build and one preview server between them; don't give each agent its own build, worktree or `npm i`.
- Don't install tools for a one-off (`puppeteer-core`, `esbuild`, Playwright browsers). Use what `node_modules` already has (`vite`, `rolldown`, `tsc`) and the system Chromium at `/usr/bin/chromium`.
- Browser checks: about 6 viewports at most unless asked for more, device scale factor 1, one browser reused across pages, and wait for a selector rather than `networkidle` or fixed sleeps. Look only at the screenshots you need, cropped to what changed.
- Stop every server and browser you start: keep its PID (`… & echo $! > pid`, then `kill $(cat pid)`) or use `trap … EXIT`. `pkill -f vite` also matches the shell running it; write `pkill -f '[v]ite'`.
- A timeout means the machine is busy. Narrow the job instead of retrying with a longer timeout, and run long jobs under `nice -n 10`.
- Benchmarks: report CPU time (`process.cpuUsage()`) and the minimum of several runs. On this machine, wall-clock time mostly measures the other tenants.
- Recurring jobs (cron, loops, scheduled threads) only when the user asks for one, and with a condition for stopping.

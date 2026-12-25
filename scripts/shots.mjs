#!/usr/bin/env node
// Screenshots of the built app at a few viewport sizes, with the system Chromium and no npm dependencies: it talks
// to Chromium over the DevTools protocol with Node's built-in WebSocket. One browser and one tab are reused for
// every shot, pages are shot at device scale factor 1, and each shot waits for a selector instead of a fixed sleep.
// The preview server and the browser it starts are always stopped on exit.
//
//   npm run build   # once, if dist/ isn't built from HEAD yet
//   node scripts/shots.mjs / /europe --sizes 390x844,1440x900 --wait "svg.map path.land" --out shots
//
// Options:
//   --sizes WxH,...   viewports (default 390x844,768x1024,1440x900)
//   --wait SELECTOR   wait for this before each shot (default: the app rendered and no loading splash is left)
//   --clip SELECTOR   shoot only this element's box instead of the whole viewport
//   --url URL         use a server that is already running instead of starting `vite preview`
//   --out DIR         where the PNGs go (default shots/)
//   --timeout MS      per-shot wait for the selector (default 20000)
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const [value] = args.splice(i, 2).slice(1);
  return value;
};
const sizes = opt('sizes', '390x844,768x1024,1440x900')
  .split(',')
  .map((s) => s.split('x').map(Number));
const wait = opt('wait', null);
const clip = opt('clip', null);
const out = opt('out', 'shots');
const timeout = Number(opt('timeout', '20000'));
let base = opt('url', null);
const routes = args.length ? args : ['/'];
const chromium = process.env.CHROMIUM ?? '/usr/bin/chromium';

const children = [];
const profile = mkdtempSync(join(tmpdir(), 'shots-'));
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  // Each child leads its own process group, so Chromium's helper processes go with it.
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  rmSync(profile, { recursive: true, force: true });
}
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));
process.on('uncaughtException', (err) => {
  console.error(err.message);
  process.exit(1);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts a child and resolves with the first match of `pattern` in its output. */
function launch(cmd, argv, pattern, what) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' }, detached: true });
    children.push(child);
    let seen = '';
    const onData = (chunk) => {
      seen += chunk;
      const m = seen.match(pattern);
      if (m) resolve(m[1]);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => reject(new Error(`${what} exited (${code}) before it was ready:\n${seen.slice(-2000)}`)));
    const limit = Math.max(60_000, timeout);
    setTimeout(() => reject(new Error(`${what} wasn't ready after ${limit / 1000} s`)), limit).unref();
  });
}

if (!base) {
  base = await launch(
    'node_modules/.bin/vite',
    ['preview', '--port', '0', '--host', '127.0.0.1'],
    /(http:\/\/127\.0\.0\.1:\d+)/,
    'vite preview',
  );
}

const browserWs = await launch(
  chromium,
  [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--hide-scrollbars',
    '--mute-audio',
    'about:blank',
  ],
  /DevTools listening on (ws:\/\/\S+)/,
  'chromium',
);
const port = new URL(browserWs).port;
const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let nextId = 0;
const pending = new Map();
ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  const call = pending.get(msg.id);
  if (!call) return;
  pending.delete(msg.id);
  if (msg.error) call.reject(new Error(`${call.method}: ${msg.error.message}`));
  else call.resolve(msg.result);
};
// A busy renderer can leave a call unanswered; give up on the shot rather than hang.
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method}: no answer after ${timeout} ms`));
    }, timeout);
    pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)), method });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;

// Both the first load and the lazily loaded play screen show a .boot splash until they're ready.
const READY = `!!document.querySelector('#root > *') && !document.querySelector('.boot')`;

async function waitFor(selector) {
  const test = selector ? `!!document.querySelector(${JSON.stringify(selector)})` : READY;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(test)) return;
    await sleep(100);
  }
  throw new Error(`timed out after ${timeout} ms waiting for ${selector ?? 'the app to finish loading'}`);
}

mkdirSync(out, { recursive: true });
await send('Page.enable');
let failed = 0;
for (const [width, height] of sizes) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send('Emulation.setTouchEmulationEnabled', { enabled: width < 600 });
  for (const route of routes) {
    const name = `${route.replace(/^\/|\/$/g, '').replace(/[^\w-]+/g, '_') || 'home'}-${width}x${height}.png`;
    try {
      await send('Page.navigate', { url: new URL(route, base).href });
      await waitFor(clip ?? wait);
      // Two frames, so what the selector's arrival triggered is painted.
      await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      let box;
      if (clip) {
        const r = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(clip)}).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()`);
        box = { x: r[0], y: r[1], width: Math.max(1, r[2]), height: Math.max(1, r[3]), scale: 1 };
      }
      const { data } = await send('Page.captureScreenshot', { format: 'png', ...(box && { clip: box }) });
      writeFileSync(join(out, name), Buffer.from(data, 'base64'));
      console.log(join(out, name));
    } catch (err) {
      failed++;
      console.error(`${name}: ${err.message}`);
    }
  }
}
ws.close();
process.exit(failed ? 1 : 0);

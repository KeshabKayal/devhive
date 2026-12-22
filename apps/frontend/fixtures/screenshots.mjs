#!/usr/bin/env node
/**
 * Screenshots of the dashboard in every fixture scenario, at desktop and phone
 * widths, light and dark. Needs the fixture server running
 * (npm run fixture -w frontend) and a local Chrome or Edge.
 *
 *   npm run fixture:screenshots -w frontend
 *   SCENARIOS=running,failed WIDTHS=390 npm run fixture:screenshots -w frontend
 *
 * Optional: CLICK=<css selector> clicks it after load (e.g. #run-demo-btn),
 * ADMIN=1 signs in with the fixture admin token, TAG=<name> adds a suffix.
 *
 * Writes fixtures/screenshots/<scenario>-<width>-<theme>.png and reports any
 * horizontal overflow (the page must not scroll sideways at 390 px).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.FIXTURE_URL ?? 'http://localhost:4600';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'screenshots');
const scenarios = (process.env.SCENARIOS ?? 'empty,running,finished,failed').split(',');
const widths = (process.env.WIDTHS ?? '1440,390').split(',').map(Number);
const themes = (process.env.THEMES ?? 'light,dark').split(',');
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 2500);

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error('No Chrome found: set CHROME_PATH');
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpConnect(port) {
  let targets;
  for (let i = 0; i < 50 && !targets; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    } catch {
      await sleep(200);
    }
  }
  const page = targets?.find((t) => t.type === 'page');
  if (!page) throw new Error('Chrome did not expose a page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      pending.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  return { send, close: () => ws.close() };
}

const port = 9300 + Math.floor(Math.random() * 500);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'devhive-shots-'));
const chrome = spawn(findChrome(), [`--headless=new`, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], {
  stdio: 'ignore',
});

const problems = [];
try {
  fs.mkdirSync(OUT, { recursive: true });
  const cdp = await cdpConnect(port);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  for (const scenario of scenarios) {
    for (const width of widths) {
      for (const theme of themes) {
        const res = await fetch(`${BASE}/fixture/scenario/${scenario}`, { method: 'POST' });
        if (!res.ok) throw new Error(`scenario ${scenario}: ${(await res.json()).error}`);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 844 : 960, deviceScaleFactor: 1, mobile: width < 600 });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await cdp.send('Page.navigate', { url: `${BASE}/` });
        if (process.env.ADMIN) {
          await sleep(800);
          await cdp.send('Runtime.evaluate', { expression: "sessionStorage.setItem('devhive.adminToken', 'fixture-admin')" });
          await cdp.send('Page.reload');
        }
        if (process.env.CLICK) {
          await sleep(1500);
          await cdp.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(process.env.CLICK)})?.click()` });
        }
        await sleep(SETTLE_MS);
        const { result } = await cdp.send('Runtime.evaluate', {
          returnByValue: true,
          expression: `(() => {
            const d = document.documentElement;
            const wide = [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > d.clientWidth + 1 && !el.closest('.code-body, .raw-lines, .prose pre')).map((el) => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '')).slice(0, 5);
            return { scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, height: d.scrollHeight, wide };
          })()`,
        });
        const m = result.value;
        if (m.scrollWidth > m.clientWidth) problems.push(`${scenario} ${width} ${theme}: page scrolls sideways (${m.scrollWidth} > ${m.clientWidth}); widest: ${m.wide.join(', ')}`);
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: true,
          clip: { x: 0, y: 0, width, height: m.height, scale: 1 },
        });
        const file = path.join(OUT, `${scenario}${process.env.TAG ? `-${process.env.TAG}` : ''}-${width}-${theme}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        console.log(file);
      }
    }
  }
  cdp.close();
} finally {
  chrome.kill();
  await sleep(300);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
if (problems.length) {
  console.error('\nLayout problems:\n' + problems.join('\n'));
  process.exitCode = 1;
}

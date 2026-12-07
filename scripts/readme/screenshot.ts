import { spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ScreenshotRequest {
  url: string;
  output: string;
  width: number;
  height: number;
  headers?: Record<string, string>;
  // Seconds into the page's CSS animations to freeze them at, for animated SVGs.
  seek?: number;
  // Milliseconds to wait after load, for pages that render from their own requests.
  settle?: number;
  script?: string;
}

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

// Chrome trusts the edge certificate by its public key instead of skipping verification.
function edgeSpki(): string | undefined {
  const path = 'keys/edge/server.crt';
  if (!existsSync(path)) return undefined;
  const key = new X509Certificate(readFileSync(path)).publicKey.export({
    type: 'spki',
    format: 'der',
  });
  return createHash('sha256').update(key).digest('base64');
}

export async function screenshot(requests: ScreenshotRequest[]): Promise<void> {
  const chrome = CHROME_PATHS.find((path) => path && existsSync(path));
  if (!chrome) throw new Error('Chrome or Edge not found; set CHROME_PATH');
  const profile = mkdtempSync(join(tmpdir(), 'readme-shot-'));
  const spki = edgeSpki();
  const browser = spawn(chrome, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--hide-scrollbars',
    '--force-device-scale-factor=2',
    ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []),
    'about:blank',
  ]);

  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      browser.stderr.on('data', (chunk: Buffer) => {
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(chunk.toString());
        if (match?.[1]) resolve(match[1]);
      });
      browser.on('exit', () => {
        reject(new Error('Chrome exited before DevTools was ready'));
      });
    });
    const port = new URL(endpoint).port;
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    const page = targets.find((target) => target.type === 'page');
    if (!page) throw new Error('No page target');

    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve) => {
      socket.addEventListener('open', resolve, { once: true });
    });
    let id = 0;
    const pending = new Map<
      number,
      { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void }
    >();
    const listeners: ((method: string) => void)[] = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        result?: Record<string, unknown>;
        error?: { message: string };
      };
      if (message.id !== undefined) {
        const call = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) call?.reject(new Error(message.error.message));
        else call?.resolve(message.result ?? {});
      } else if (message.method) {
        for (const listener of listeners) listener(message.method);
      }
    });
    const send = (
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        pending.set(++id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    const loaded = (): Promise<void> =>
      new Promise((resolve) => {
        listeners.push((method) => {
          if (method === 'Page.loadEventFired') resolve();
        });
      });

    await send('Page.enable');
    await send('Network.enable');
    for (const request of requests) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: request.width,
        height: request.height,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await send('Network.setExtraHTTPHeaders', { headers: request.headers ?? {} });
      const load = loaded();
      await send('Page.navigate', { url: request.url });
      await load;
      if (request.settle) {
        await new Promise((resolve) => {
          setTimeout(resolve, request.settle);
        });
      }
      if (request.script) {
        await send('Runtime.evaluate', { expression: request.script, awaitPromise: true });
      }
      if (request.seek !== undefined) {
        await send('Runtime.evaluate', {
          // CSS animations and SMIL keep separate clocks.
          expression: `document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ${request.seek * 1000}; });
            document.documentElement.pauseAnimations?.(); document.documentElement.setCurrentTime?.(${request.seek});`,
        });
      }
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(request.output, Buffer.from(String(data), 'base64'));
      process.stdout.write(`${request.output}\n`);
    }
    socket.close();
  } finally {
    browser.kill();
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(profile, { recursive: true, force: true });
  }
}

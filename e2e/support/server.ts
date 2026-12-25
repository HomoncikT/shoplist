import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export interface RunningServer {
  url: string;
  port: number;
  dbPath: string;
  /** 'SIGKILL' simulates a crash (no graceful shutdown). Resolves when the process is gone. */
  stop(signal?: 'SIGTERM' | 'SIGKILL'): Promise<void>;
}

/** Start an independent ShopList server (own port, own DB file) for tests that need to restart it. */
export async function startServer(opts: {
    dbPath?: string;
    port?: number;
    testApi?: boolean;
    /** Extra env vars, e.g. { RATE_LIMIT_MAX: '10', TRUST_PROXY: '1' }. Defaults are PRODUCTION defaults (rate limit ON). */
    env?: Record<string, string>;
    /** Serve the built web app (needs `npm run build`, which the Playwright webServer already did). */
    serveWeb?: boolean;
  } = {}): Promise<RunningServer> {
  const port = opts.port ?? (await freePort());
  const dbPath = opts.dbPath ?? join(tmpdir(), `shoplist-restart-${process.pid}-${Date.now()}-${port}.db`);
  // Node itself with tsx as a loader, NOT the tsx CLI: the CLI runs the server in a child process,
  // so a SIGKILL hit only the wrapper, the real server kept running (a "crash" that was no crash)
  // and every such test leaked a server process.
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_PATH: dbPath,
      ...(opts.serveWeb ? {} : { WEB_DIR: '/nonexistent' }),
      ENABLE_TEST_API: opts.testApi ? '1' : '',
      RATE_LIMIT: '', // never inherit "off" from the shared test server's environment
      ...opts.env,
    },
    stdio: 'ignore',
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const url = `http://127.0.0.1:${port}`;

  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error('server did not become healthy within 20s');
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  return {
    url,
    port,
    dbPath,
    async stop(signal = 'SIGTERM') {
      child.kill(signal);
      await exited;
    },
  };
}

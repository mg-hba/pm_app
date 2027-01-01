import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { adminAuth } from './src/lib/firebase-admin.ts';

const PORT = 3000;
const PYTHON_PORT = 5055;
const PYTHON_BASE = `http://127.0.0.1:${PYTHON_PORT}`;

let pythonProc: ChildProcess | null = null;

function isForbiddenSourcePath(reqPath: string): boolean {
  const low = reqPath.toLowerCase();
  if (low.startsWith('/api/')) return false;
  const blockedPrefixes = [
    '/server/',
    '/db_manager/',
    '/forms/',
    '/database/',
    '/storage/',
    '/pm_logs/',
    '/pm_backups/',
    '/scripts/',
    '/docs/',
    '/src/',
    '/.git/',
    '/.aistudio/',
  ];
  if (blockedPrefixes.some((p) => low.startsWith(p))) return true;
  const blockedExt = ['.py', '.pyc', '.ts', '.tsx', '.sql', '.db', '.sqlite', '.md', '.env', '.sh', '.log'];
  if (blockedExt.some((ext) => low.endsWith(ext))) return true;
  if (
    [
      '/config.py',
      '/form_builder.py',
      '/wsgi.py',
      '/run_pydroid3.py',
      '/diagnose_env.py',
      '/firebase-applet-config.json',
      '/package.json',
    ].includes(low)
  ) {
    return true;
  }
  return false;
}

function startPythonBackend(): ChildProcess {
  const proc = spawn('python3', ['main0.0.0.5.1.py', '--host', '127.0.0.1', '--port', String(PYTHON_PORT), '--stdlib'], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  proc.stdout?.on('data', (chunk) => {
    process.stdout.write(`[python] ${chunk}`);
  });
  proc.stderr?.on('data', (chunk) => {
    process.stderr.write(`[python:err] ${chunk}`);
  });

  proc.on('exit', (code) => {
    console.error(`[python] process exited with code ${code}`);
  });

  return proc;
}

async function waitForPythonReady(retries = 30): Promise<void> {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(`${PYTHON_BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // Wait for Python server startup
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  console.warn('[python] Health check timed out; continuing proxy startup.');
}

async function main() {
  pythonProc = startPythonBackend();
  await waitForPythonReady();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.raw({ type: '*/*', limit: '35mb' }));

  // Strictly block direct HTTP access to Python/SQL/DB/Storage/Docs source files
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (isForbiddenSourcePath(req.path)) {
      res.status(403).type('text/plain; charset=utf-8').send('Forbidden');
      return;
    }
    next();
  });

  // Verify Firebase ID Token in Node before forwarding verified profile to Python session handler
  app.post('/api/auth/firebase', async (req: Request, res: Response) => {
    try {
      const parsed = Buffer.isBuffer(req.body) && req.body.length > 0 ? JSON.parse(req.body.toString('utf-8')) : {};
      const idToken = String(parsed.idToken || parsed.id_token || '').trim();
      if (!idToken) {
        res.status(400).json({ error: 'توکن احراز هویت گوگل ارسال نشده است.' });
        return;
      }
      const decoded = await adminAuth.verifyIdToken(idToken);
      const upstream = await fetch(`${PYTHON_BASE}/api/auth/firebase`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...(req.headers['x-forwarded-proto'] ? { 'X-Forwarded-Proto': String(req.headers['x-forwarded-proto']) } : {}),
        },
        body: JSON.stringify({
          firebase_uid: decoded.uid,
          email: decoded.email || '',
          display_name: decoded.name || '',
          remember_me: Boolean(parsed.remember_me ?? true),
        }),
      });
      res.status(upstream.status);
      const setCookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
      if (setCookies.length > 0) {
        res.setHeader('Set-Cookie', setCookies);
      } else {
        const singleCookie = upstream.headers.get('set-cookie');
        if (singleCookie) res.setHeader('Set-Cookie', singleCookie);
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(Buffer.from(await upstream.arrayBuffer()));
    } catch (error) {
      res.status(401).json({
        error: 'تایید حساب گوگل ناموفق بود.',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // Proxy all /api/* requests directly to the Python server/db_manager/form_builder runtime
  app.use('/api', async (req: Request, res: Response) => {
    try {
      const targetUrl = `${PYTHON_BASE}${req.originalUrl}`;
      const headers: Record<string, string> = {};
      if (req.headers['content-type']) {
        headers['Content-Type'] = String(req.headers['content-type']);
      }
      if (req.headers['authorization']) {
        headers['Authorization'] = String(req.headers['authorization']);
      }
      if (req.headers['cookie']) {
        headers['Cookie'] = String(req.headers['cookie']);
      }
      const fwdProto = req.headers['x-forwarded-proto'] || req.protocol;
      if (fwdProto) {
        headers['X-Forwarded-Proto'] = String(fwdProto);
      }

      const hasBody = !['GET', 'HEAD'].includes(req.method.toUpperCase()) && Buffer.isBuffer(req.body) && req.body.length > 0;
      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers,
        body: hasBody ? new Uint8Array(req.body) : undefined,
      });

      res.status(upstream.status);
      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (!['transfer-encoding', 'content-encoding', 'connection', 'set-cookie'].includes(lower)) {
          res.setHeader(key, value);
        }
      });
      const setCookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
      if (setCookies.length > 0) {
        res.setHeader('Set-Cookie', setCookies);
      } else {
        const singleCookie = upstream.headers.get('set-cookie');
        if (singleCookie) {
          res.setHeader('Set-Cookie', singleCookie);
        }
      }

      const arrBuf = await upstream.arrayBuffer();
      res.send(Buffer.from(arrBuf));
    } catch (error) {
      res.status(502).json({
        error: 'عدم دسترسی به سرویس پایتون',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProd) {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`PM Unified Workspace running on http://0.0.0.0:${PORT} -> Python engine on :${PYTHON_PORT}`);
  });

  const shutdown = () => {
    server.close();
    if (pythonProc && !pythonProc.killed) {
      pythonProc.kill('SIGTERM');
    }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

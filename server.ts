import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { load as loadYaml } from 'js-yaml';
import { WebSocketServer } from 'ws';
import { buildAdapters, supervise } from './src/adapters.ts';
import type { GatewayConfig } from './src/hub.ts';
import { Hub, VERSION, utcnow } from './src/hub.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadLocalEnv(): void {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (k && !(k in process.env)) {
        process.env[k] = v;
      }
    }
  } catch {
    // ignore unreadable .env
  }
}

export function loadConfig(cfgPath: string): GatewayConfig {
  loadLocalEnv();
  const raw = fs.readFileSync(cfgPath, 'utf-8');
  const cfg = (loadYaml(raw) as GatewayConfig) || {};
  const ijPath = path.join(path.dirname(path.resolve(cfgPath)), 'instruments.json');
  if (fs.existsSync(ijPath)) {
    try {
      const ij = JSON.parse(fs.readFileSync(ijPath, 'utf-8')) as {
        instruments?: Array<{ id: string; bbg?: string; verified?: boolean }>;
      };
      const over = new Map((ij.instruments || []).map((i) => [i.id, i]));
      for (const inst of cfg.instruments || []) {
        const o = over.get(inst.id);
        if (o && o.bbg) {
          inst.bbg = o.bbg;
          inst.bbg_mode = inst.bbg_mode || (inst.freq === 'rt' ? 'sub' : 'ref');
          inst.verified = Boolean(o.verified) || Boolean(inst.verified);
        }
      }
    } catch (e) {
      console.warn('Failed to parse instruments.json override:', e);
    }
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('ALX_') && v) {
      cfg.env = cfg.env || {};
      cfg.env[k] = v;
    }
  }
  return cfg;
}

function csvCell(val: unknown): string {
  if (val === undefined || val === null || val === '') return '';
  const s = String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function createGatewayServer(cfg: GatewayConfig) {
  const hub = new Hub(cfg);
  const token = process.env.ALX_GATEWAY_TOKEN || cfg.server?.token || '';
  const app = express();

  app.use((req, res, next) => {
    const origins = cfg.server?.cors_origins || ['*'];
    const allowOrigin = origins.includes('*') ? '*' : origins[0] || '*';
    res.setHeader('Access-Control-Allow-Origin', allowOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const checkToken = (reqToken: string | undefined): boolean => {
    if (!token) return true;
    return reqToken === token;
  };

  const dashboardPath = path.join(__dirname, 'Aluminium-Terminal-Live-FA.html');
  const cytoscapePath = path.join(__dirname, 'node_modules/cytoscape/dist/cytoscape.min.js');
  const liveGraphPath = path.join(__dirname, 'public/live-graph.js');
  app.get('/', (_req, res) => {
    res.sendFile(dashboardPath);
  });
  app.get('/Aluminium-Terminal-Live-FA.html', (_req, res) => {
    res.sendFile(dashboardPath);
  });
  app.get('/vendor/cytoscape.min.js', (_req, res) => {
    res.type('application/javascript').sendFile(cytoscapePath);
  });
  app.get('/live-graph.js', (_req, res) => {
    res.type('application/javascript').sendFile(liveGraphPath);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      version: VERSION,
      uptime_s: Math.round(utcnow() - hub.started),
      clients: hub.clients.size,
      adapters: hub.status(),
      events: hub.events.slice(0, 20),
    });
  });

  app.get('/api/catalog', (_req, res) => {
    res.json({ instruments: Object.values(hub.instruments) });
  });

  app.get('/api/snapshot', (_req, res) => {
    res.json(hub.snapshot());
  });

  app.get('/api/history', (req, res) => {
    const id = String(req.query.id || '');
    const days = Number(req.query.days ?? 400);
    if (!(id in hub.instruments)) {
      res.status(404).json({ detail: 'unknown id' });
      return;
    }
    res.json({ id, points: hub.store.history(id, Number.isFinite(days) ? days : 400) });
  });

  app.get('/api/news', (req, res) => {
    const limit = Number(req.query.limit ?? 100);
    res.json({ items: hub.store.news(Number.isFinite(limit) ? limit : 100) });
  });

  app.post('/api/manual', async (req, res) => {
    const reqToken = req.header('x-alx-token');
    if (!checkToken(reqToken)) {
      res.status(401).json({ detail: 'invalid token' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const result = await hub.publish({
      id: body.id,
      v: body.v,
      ts: body.ts,
      src: 'MANUAL',
      note: typeof body.note === 'string' ? body.note : '',
      force: true,
    });
    res.status(result.ok ? 200 : 422).json(result);
  });

  app.get('/api/export.csv', (req, res) => {
    const idsParam = String(req.query.ids || '');
    const wanted = (idsParam ? idsParam.split(',') : Object.keys(hub.instruments)).filter(
      (i) => i in hub.instruments,
    );
    const hist: Record<string, Map<string, number>> = {};
    const dateSet = new Set<string>();
    for (const i of wanted) {
      const m = new Map<string, number>();
      for (const p of hub.store.history(i, 3650)) {
        m.set(p[0], p[1]);
        dateSet.add(p[0]);
      }
      hist[i] = m;
    }
    const dates = Array.from(dateSet).sort();
    const lines = [['date', ...wanted].map(csvCell).join(',')];
    for (const d of dates) {
      lines.push([d, ...wanted.map((i) => hist[i].get(d) ?? '')].map(csvCell).join(','));
    }
    res.type('text/csv; charset=utf-8').send(lines.join('\n') + '\n');
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const wsToken = url.searchParams.get('token') || undefined;
    if (!checkToken(wsToken)) {
      ws.close(4401, 'invalid token');
      return;
    }
    hub.clients.add(ws);
    void hub.welcome(ws).catch(() => {
      hub.clients.delete(ws);
    });

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
        } else if (msg.type === 'history' && typeof msg.id === 'string') {
          const days = Number(msg.days ?? 400);
          ws.send(
            JSON.stringify({
              type: 'history',
              id: msg.id,
              src: 'GATEWAY',
              points: hub.store.history(msg.id, Number.isFinite(days) ? days : 400).map((p) => [p[0], p[1]]),
            }),
          );
        } else if (msg.type === 'manual') {
          const msgToken = typeof msg.token === 'string' ? msg.token : undefined;
          if (!checkToken(msgToken)) {
            ws.close(4401, 'invalid token');
            return;
          }
          const result = await hub.publish({
            id: msg.id,
            v: msg.v,
            ts: msg.ts,
            src: 'MANUAL',
            note: typeof msg.note === 'string' ? msg.note : '',
            force: true,
          });
          ws.send(JSON.stringify({ type: 'ack', res: result }));
        }
      } catch {
        // ignore malformed client messages
      }
    });

    ws.on('close', () => {
      hub.clients.delete(ws);
    });
    ws.on('error', () => {
      hub.clients.delete(ws);
    });
  });

  const adapters = buildAdapters(hub, cfg);
  hub.adapters = adapters;

  const start = () => {
    hub.startPump();
    for (const a of Object.values(adapters)) {
      if (a.enabled) {
        void supervise(a);
      }
    }
    const enabledNames = Object.entries(adapters)
      .filter(([, a]) => a.enabled)
      .map(([k]) => k)
      .join(', ');
    console.info(`ALX Gateway ${VERSION} started with adapters: ${enabledNames}`);
  };

  const stop = () => {
    for (const a of Object.values(adapters)) {
      a.stop();
    }
    hub.stopPump();
    hub.store.commit();
  };

  return { app, server, wss, hub, start, stop };
}

const configPath = process.env.ALX_CONFIG || path.join(__dirname, 'config.yaml');
const cfg = loadConfig(configPath);
const port = Number(process.env.PORT) || 3000;
const host = '0.0.0.0';

const gw = createGatewayServer(cfg);
gw.server.listen(port, host, () => {
  gw.start();
  console.info(`ALX Gateway listening on http://${host}:${port}`);
});

process.on('SIGINT', () => {
  gw.stop();
  gw.server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  gw.stop();
  gw.server.close(() => process.exit(0));
});

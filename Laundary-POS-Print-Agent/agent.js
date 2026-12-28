#!/usr/bin/env node
/**
 * Fold Fox Print Agent
 *
 * A tiny local HTTP service that lets the Fold Fox POS web app (served over
 * HTTPS from Vercel) send RAW ESC/P bytes to a locally attached printer such as
 * the Epson LQ-310, with no print dialog and no rasterising by the driver.
 *
 *   GET  /health    -> { ok, version, platform, defaultPrinter }
 *   GET  /printers  -> { printers: [{ name, isDefault }] }
 *   POST /print     -> body { printer?, data (base64), jobName?, copies? }
 *
 * Listens on 127.0.0.1 only. Requests from browsers are accepted only when the
 * Origin is in the allow-list (config.json -> allowedOrigins).
 *
 * Zero npm dependencies: runs on any Node.js >= 18.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const VERSION = '1.1.0';
const ROOT = __dirname;
const CONFIG_PATH = path.join(ROOT, 'config.json');
const LOG_PATH = path.join(ROOT, 'agent.log');
const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB is far more than any receipt
const IS_WINDOWS = process.platform === 'win32';

const DEFAULT_CONFIG = {
  port: 9311,
  // Printer used when the request does not name one. Empty = OS default printer.
  defaultPrinter: '',
  allowedOrigins: [
    'https://fold-fox-laundry-pos.vercel.app',
    'https://foldfox.lk',
    'https://www.foldfox.lk',
    'http://localhost:5173',
    'http://localhost:3000',
  ],
};

// ---------------------------------------------------------------------------
// Config & logging
// ---------------------------------------------------------------------------

function loadConfig() {
  let fileConfig = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      log(`config.json is not valid JSON, using defaults: ${err.message}`);
    }
  } else {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2));
  }
  const config = { ...DEFAULT_CONFIG, ...fileConfig };
  // Built-in origins always apply, so an older config.json never locks out the POS.
  config.allowedOrigins = [...new Set([
    ...DEFAULT_CONFIG.allowedOrigins,
    ...(Array.isArray(fileConfig.allowedOrigins) ? fileConfig.allowedOrigins : []),
  ].map((o) => String(o).trim().replace(/\/+$/, '')).filter(Boolean))];
  if (process.env.PRINT_AGENT_PORT) config.port = Number(process.env.PRINT_AGENT_PORT);
  return config;
}

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    // Keep the log from growing forever on a PC nobody looks at.
    if (fs.existsSync(LOG_PATH) && fs.statSync(LOG_PATH).size > 1024 * 1024) {
      fs.renameSync(LOG_PATH, `${LOG_PATH}.old`);
    }
    fs.appendFileSync(LOG_PATH, `${line}\n`);
  } catch {
    /* logging must never crash the agent */
  }
}

const config = loadConfig();

// ---------------------------------------------------------------------------
// OS printing
// ---------------------------------------------------------------------------

function run(file, args, { timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || stdout || err.message || '').toString().trim();
        reject(new Error(detail || 'Command failed'));
      } else {
        resolve(stdout.toString());
      }
    });
  });
}

function powershell(script, extraArgs = []) {
  return run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, ...extraArgs,
  ]);
}

async function listPrinters() {
  if (IS_WINDOWS) {
    const out = await powershell(path.join(ROOT, 'scripts', 'list-printers.ps1'));
    const parsed = JSON.parse(out.trim() || '[]');
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.map((p) => ({ name: p.Name, isDefault: Boolean(p.Default) }));
  }

  // macOS / Linux (CUPS) - handy for development and testing.
  const [names, def] = await Promise.all([
    run('lpstat', ['-e']).catch(() => ''),
    run('lpstat', ['-d']).catch(() => ''),
  ]);
  const defaultName = (def.split(':')[1] || '').trim();
  return names
    .split('\n')
    .map((n) => n.trim())
    .filter(Boolean)
    .map((name) => ({ name, isDefault: name === defaultName }));
}

async function resolvePrinter(requested) {
  if (requested) return requested;
  if (config.defaultPrinter) return config.defaultPrinter;
  const printers = await listPrinters();
  const def = printers.find((p) => p.isDefault) || printers[0];
  if (!def) throw new Error('No printers are installed on this computer');
  return def.name;
}

async function printRaw(printerName, buffer, jobName) {
  const tmpFile = path.join(os.tmpdir(), `foldfox-${Date.now()}-${Math.random().toString(36).slice(2)}.prn`);
  fs.writeFileSync(tmpFile, buffer);
  try {
    if (IS_WINDOWS) {
      await powershell(path.join(ROOT, 'scripts', 'print-raw.ps1'), [
        '-PrinterName', printerName,
        '-Path', tmpFile,
        '-JobName', jobName,
      ]);
    } else {
      await run('lp', ['-d', printerName, '-o', 'raw', '-t', jobName, tmpFile]);
    }
  } finally {
    fs.unlink(tmpFile, () => {});
  }
}

// One job at a time: dot-matrix receipts must never interleave.
let queue = Promise.resolve();
function enqueue(task) {
  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function isOriginAllowed(origin) {
  if (!origin) return true; // curl / local tools; the socket is bound to 127.0.0.1
  return config.allowedOrigins.includes(origin);
}

// /health answers every origin (it reveals nothing) so the POS can tell
// "agent not running" apart from "agent running but this site not allowed".
const isPublicPath = (url) => url === '/' || url === '/health' || url.startsWith('/health?');

function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin && (isOriginAllowed(origin) || isPublicPath(req.url))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    // Chrome "Private / Local Network Access": an HTTPS site reaching 127.0.0.1
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('Body must be JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  setCors(req, res);

  if (!isOriginAllowed(req.headers.origin) && !isPublicPath(req.url)) {
    log(`Rejected request from origin ${req.headers.origin}`);
    return send(res, 403, { ok: false, message: `Origin not allowed: ${req.headers.origin}` });
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    return send(res, 200, {
      ok: true,
      name: 'Fold Fox Print Agent',
      version: VERSION,
      platform: process.platform,
      defaultPrinter: config.defaultPrinter || null,
      originAllowed: isOriginAllowed(req.headers.origin),
      origin: req.headers.origin || null,
    });
  }

  if (req.method === 'GET' && url.pathname === '/printers') {
    const printers = await listPrinters();
    return send(res, 200, { ok: true, printers });
  }

  if (req.method === 'POST' && url.pathname === '/print') {
    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return send(res, 415, { ok: false, message: 'Content-Type must be application/json' });
    }
    const body = await readJson(req);
    if (!body.data || typeof body.data !== 'string') {
      return send(res, 400, { ok: false, message: 'Missing "data" (base64 printer bytes)' });
    }
    const buffer = Buffer.from(body.data, 'base64');
    if (buffer.length === 0) {
      return send(res, 400, { ok: false, message: 'Print data is empty' });
    }
    const copies = Math.min(Math.max(parseInt(body.copies, 10) || 1, 1), 5);
    const jobName = String(body.jobName || 'Fold Fox receipt').replace(/[^\w .#-]/g, '').slice(0, 60);
    const printer = await resolvePrinter(body.printer);

    await enqueue(async () => {
      for (let i = 0; i < copies; i += 1) {
        await printRaw(printer, buffer, jobName);
      }
    });
    log(`Printed "${jobName}" x${copies} on "${printer}" (${buffer.length} bytes)`);
    return send(res, 200, { ok: true, printer, copies, bytes: buffer.length });
  }

  return send(res, 404, { ok: false, message: 'Not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    log(`Error on ${req.method} ${req.url}: ${err.message}`);
    if (!res.headersSent) send(res, err.status || 500, { ok: false, message: err.message });
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    log(`Port ${config.port} is already in use - is the agent already running?`);
  } else {
    log(`Server error: ${err.message}`);
  }
  process.exit(1);
});

server.listen(config.port, '127.0.0.1', () => {
  log(`Fold Fox Print Agent v${VERSION} listening on http://127.0.0.1:${config.port}`);
  log(`Allowed origins: ${config.allowedOrigins.join(', ')}`);
});

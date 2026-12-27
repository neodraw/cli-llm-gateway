#!/usr/bin/env node
// Universal local CLI-to-OpenAI HTTP gateway (Node.js 18+, zero dependencies).
// Listens on 127.0.0.1 by default. No API keys stored — delegates to local CLI sessions.

import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AUTO_PROVIDER_PRIORITY, PROVIDER_IDS } from './presets.mjs';
import {
  buildOpenAiModelsList,
  buildPresetsList,
  getEffectiveAvailableMap,
  parseProviderFromChatPath,
  parseProviderFromModelsPath,
} from './gatewayPure.mjs';
import { executeChatCompletion } from './chatHandler.mjs';
import {
  buildExtendedPath,
  detectInstalledClis,
  fetchLiveAntigravityModels,
  fetchLiveCodexModels,
  fetchLiveCursorModels,
  fetchLiveKiloModels,
  fetchLiveKiroModels,
  fetchLiveMistralModels,
  fetchLiveOpenCodeModels,
  runCliProcess,
} from './cliRunner.mjs';
import { createConfigStore } from './configStore.mjs';
import { createStatsStore } from './statsStore.mjs';
import { createWarmPool } from './warmPool.mjs';
import { getAutostartStatus, installAutostart, uninstallAutostart } from './autostart.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UI_DIR = path.resolve(__dirname, '..', 'ui');

const UI_MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
});

function resolveUiAsset(pathname) {
  if (pathname === '/ui' || pathname === '/ui/') {
    return { filePath: path.join(UI_DIR, 'index.html'), mime: UI_MIME_TYPES['.html'] };
  }
  if (!pathname.startsWith('/ui/')) return null;
  const rel = pathname.slice('/ui/'.length);
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.includes('\0')) return null;
  const ext = path.extname(rel).toLowerCase();
  const mime = UI_MIME_TYPES[ext];
  if (!mime) return null;
  const resolved = path.resolve(UI_DIR, rel);
  if (!resolved.startsWith(`${UI_DIR}${path.sep}`)) return null;
  return { filePath: resolved, mime };
}

export function resolveDefaultConfigDir({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.win32.join(home, 'AppData', 'Roaming');
    return path.win32.join(appData, 'cli-llm-gateway');
  }
  if (platform === 'linux' && env.XDG_CONFIG_HOME) {
    return path.posix.join(env.XDG_CONFIG_HOME, 'cli-llm-gateway');
  }
  return path.join(home, '.config', 'cli-llm-gateway');
}

export function isDirectEntrypoint(
  argv1,
  currentFile,
  { platform = process.platform, realpathFn = fsSync.realpathSync } = {},
) {
  if (!argv1 || !currentFile) return false;
  const resolveReal = (p) => {
    try {
      return realpathFn(p);
    } catch {
      return path.resolve(p);
    }
  };
  const a = resolveReal(argv1);
  const b = resolveReal(currentFile);
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

const DEFAULT_HOST = process.env.HOST || '127.0.0.1';
const DEFAULT_PORT = Number(process.env.PORT || 11435);
const DEFAULT_TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 180_000);
const CLI_CACHE_TTL_MS = Number(process.env.CLI_CACHE_TTL_MS || 30_000);
const LIVE_MODELS_TTL_MS = Number(process.env.LIVE_MODELS_TTL_MS || 300_000);
const DEFAULT_CONFIG_DIR = resolveDefaultConfigDir();
const DEFAULT_STATS_LOG_PATH =
  process.env.STATS_LOG_PATH !== undefined
    ? process.env.STATS_LOG_PATH
    : path.join(DEFAULT_CONFIG_DIR, 'stats.jsonl');
const DEFAULT_CONFIG_PATH =
  process.env.CONFIG_PATH !== undefined
    ? process.env.CONFIG_PATH
    : path.join(DEFAULT_CONFIG_DIR, 'config.json');
const DEFAULT_MODELS_CACHE_PATH =
  process.env.MODELS_CACHE_PATH !== undefined
    ? process.env.MODELS_CACHE_PATH
    : path.join(DEFAULT_CONFIG_DIR, 'models-cache.json');

export { detectInstalledClis };

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
  });
  res.end(JSON.stringify(body));
}

function extractRequestApiKey(req) {
  const headers = req?.headers || {};
  const auth = String(headers.authorization || headers.Authorization || '').trim();
  if (/^bearer\s+/i.test(auth)) {
    return auth.replace(/^bearer\s+/i, '').trim();
  }
  const xKey = String(headers['x-api-key'] || headers['X-API-Key'] || '').trim();
  return xKey;
}

function isRequestAuthorized(req, expectedKey) {
  const expected = String(expectedKey || '').trim();
  if (!expected) return true;
  const provided = extractRequestApiKey(req);
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJson(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

export function createGatewayHandler({
  timeoutMs = DEFAULT_TIMEOUT_MS,
  detectFn = detectInstalledClis,
  runCliFn = runCliProcess,
  liveOpenCodeModelsFn = fetchLiveOpenCodeModels,
  liveKiloModelsFn = fetchLiveKiloModels,
  liveCursorModelsFn = fetchLiveCursorModels,
  liveKiroModelsFn = fetchLiveKiroModels,
  liveCodexModelsFn = fetchLiveCodexModels,
  liveAntigravityModelsFn = fetchLiveAntigravityModels,
  liveMistralModelsFn = fetchLiveMistralModels,
  statsLogPath = DEFAULT_STATS_LOG_PATH,
  configPath = DEFAULT_CONFIG_PATH,
  modelsCachePath = configPath === null ? null : DEFAULT_MODELS_CACHE_PATH,
  autostartApi = { getAutostartStatus, installAutostart, uninstallAutostart },
  apiKey: envApiKeyOption = process.env.GATEWAY_API_KEY || '',
  warmPool: warmPoolOption = null,
  onRestart = null,
} = {}) {
  const envApiKey = String(envApiKeyOption || '').trim();
  const envWarmEnabled =
    process.env.WARM_POOL_ENABLED === '1' || String(process.env.WARM_POOL_ENABLED || '').toLowerCase() === 'true';
  const envWarmTtlMs = Number(process.env.WARM_POOL_TTL_MS || 0);
  const warmPool = warmPoolOption || createWarmPool({ runColdFn: runCliFn });
  const extendedPath = buildExtendedPath();
  let cachedDetection = null;
  let cacheExpiresAt = 0;
  let cachedLiveModels = null;
  let liveModelsExpiresAt = 0;
  let paused = false;

  if (modelsCachePath) {
    try {
      if (fsSync.existsSync(modelsCachePath)) {
        const parsedCache = JSON.parse(fsSync.readFileSync(modelsCachePath, 'utf8'));
        if (parsedCache?.providers && typeof parsedCache.providers === 'object') {
          cachedLiveModels = parsedCache.providers;
        }
      }
    } catch {
      // Ignore corrupted cache file.
    }
  }

  const stats = createStatsStore(statsLogPath);
  const configStore = createConfigStore(configPath);

  function getEffectiveWarmPoolConfig() {
    const cfgWarm = configStore.get().warmPool || { enabled: false, ttlMs: 300_000 };
    return {
      enabled: Boolean(cfgWarm.enabled || envWarmEnabled),
      ttlMs: envWarmTtlMs > 0 ? envWarmTtlMs : cfgWarm.ttlMs,
    };
  }

  function getDetection(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedDetection && now < cacheExpiresAt) {
      return cachedDetection;
    }
    cachedDetection = detectFn({ extendedPath });
    cacheExpiresAt = now + CLI_CACHE_TTL_MS;
    return cachedDetection;
  }

  function getLiveModels(det, forceRefresh = false, targetProvider = null) {
    const now = Date.now();
    if (!forceRefresh && cachedLiveModels && now < liveModelsExpiresAt) {
      if (!targetProvider || Array.isArray(cachedLiveModels[targetProvider])) {
        return cachedLiveModels;
      }
    }
    const out = { ...(cachedLiveModels || {}) };
    if ((!targetProvider || targetProvider === 'opencode') && det.map.opencode) {
      out.opencode = liveOpenCodeModelsFn({
        binPath: det.details.opencode?.binPath || 'opencode',
        extendedPath,
      });
    }
    if ((!targetProvider || targetProvider === 'kilo') && det.map.kilo) {
      out.kilo = liveKiloModelsFn({
        binPath: det.details.kilo?.binPath || 'kilo',
        extendedPath,
      });
    }
    if ((!targetProvider || targetProvider === 'cursor') && det.map.cursor) {
      out.cursor = liveCursorModelsFn({
        binPath: det.details.cursor?.binPath || 'agent',
        extendedPath,
      });
    }
    if ((!targetProvider || targetProvider === 'kiro') && det.map.kiro) {
      out.kiro = liveKiroModelsFn({
        binPath: det.details.kiro?.binPath || 'kiro-cli',
        extendedPath,
      });
    }
    if ((!targetProvider || targetProvider === 'codex') && det.map.codex) {
      out.codex = liveCodexModelsFn();
    }
    if ((!targetProvider || targetProvider === 'antigravity') && det.map.antigravity) {
      out.antigravity = liveAntigravityModelsFn({
        binPath: det.details.antigravity?.binPath || 'agy',
        extendedPath,
      });
    }
    if ((!targetProvider || targetProvider === 'mistral') && det.map.mistral) {
      out.mistral = liveMistralModelsFn();
    }
    cachedLiveModels = out;
    liveModelsExpiresAt = now + LIVE_MODELS_TTL_MS;
    if (modelsCachePath) {
      fs.mkdir(path.dirname(modelsCachePath), { recursive: true })
        .then(() =>
          fs.writeFile(
            modelsCachePath,
            `${JSON.stringify({ updatedAt: new Date().toISOString(), providers: out }, null, 2)}\n`,
            'utf8',
          ),
        )
        .catch(() => {});
    }
    return out;
  }

  return async function handleGatewayRequest(req, res) {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    const refresh = urlObj.searchParams.get('refresh') === '1';

    if (req.method === 'OPTIONS') {
      return sendJson(res, 204, {});
    }

    // 1. Static dashboard UI assets (/ui/*)
    const uiAsset = req.method === 'GET' ? resolveUiAsset(pathname) : null;
    if (uiAsset) {
      try {
        const content = await fs.readFile(uiAsset.filePath, 'utf8');
        res.writeHead(200, { 'Content-Type': uiAsset.mime, 'Cache-Control': 'no-cache' });
        res.end(content);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          sendJson(res, 404, { error: { message: `UI asset not found: ${pathname}` } });
        } else {
          sendJson(res, 500, { error: { message: `Failed to load UI asset: ${err.message}` } });
        }
      }
      return;
    }

    // Redirect browser visits on "/" to "/ui" while keeping JSON for API clients.
    if (req.method === 'GET' && pathname === '/' && String(req.headers?.accept || '').includes('text/html')) {
      res.writeHead(302, { Location: '/ui' });
      res.end();
      return;
    }

    const activeApiKey = envApiKey || configStore.get().apiKey || '';

    // Public health endpoint (always accessible for liveness checks & UI auth status).
    if (req.method === 'GET' && (pathname === '/health' || pathname === '/api/cli-vlm/status')) {
      const det = getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      const effWarm = getEffectiveWarmPoolConfig();
      return sendJson(res, 200, {
        ok: true,
        service: 'cli-llm-gateway',
        paused,
        authRequired: Boolean(activeApiKey),
        providers: eff,
        available: PROVIDER_IDS.filter((id) => eff[id]),
        autoPriority: AUTO_PROVIDER_PRIORITY.filter((id) => eff[id]),
        warmPool: {
          enabled: effWarm.enabled,
          ttlMs: effWarm.ttlMs,
          ...warmPool.status(),
        },
        checkedAt: det.checkedAt,
      });
    }

    // Optional Gateway API key protection for all /v1/*, /api/*, and JSON root endpoints.
    if (activeApiKey && !isRequestAuthorized(req, activeApiKey)) {
      return sendJson(res, 401, {
        error: {
          message: 'Unauthorized: valid API key required (Authorization: Bearer <key> or x-api-key)',
          type: 'authentication_error',
          status: 401,
        },
      });
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/v1' || pathname === '/v1/')) {
      const det = getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      return sendJson(res, 200, {
        ok: true,
        service: 'cli-llm-gateway',
        paused,
        openaiBaseUrl: '/v1',
        dashboardUrl: '/ui',
        available: PROVIDER_IDS.filter((id) => eff[id]),
        endpoints: [
          'GET /ui',
          'GET /health',
          'GET /v1/cli',
          'GET /v1/config',
          'POST /v1/config',
          'GET /v1/presets?available=1',
          'GET /v1/models?live=1',
          'GET /v1/stats',
          'POST /v1/chat/completions',
        ],
      });
    }

    // 2. Admin endpoints (pause, restart, autostart)
    if (pathname === '/v1/admin/pause' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        paused = typeof body.paused === 'boolean' ? body.paused : !paused;
        return sendJson(res, 200, { ok: true, paused });
      } catch (err) {
        return sendJson(res, 400, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/warm-pool/cooldown' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const target = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : null;
        await warmPool.cooldown(target);
        const effWarm = getEffectiveWarmPoolConfig();
        return sendJson(res, 200, {
          ok: true,
          warmPool: { enabled: effWarm.enabled, ttlMs: effWarm.ttlMs, ...warmPool.status() },
        });
      } catch (err) {
        return sendJson(res, 400, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/restart' && req.method === 'POST') {
      await warmPool.shutdown();
      sendJson(res, 200, { ok: true, restarting: true });
      if (typeof onRestart === 'function') {
        setTimeout(() => onRestart(), 120);
      }
      return;
    }

    if (pathname === '/v1/admin/autostart') {
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, ...autostartApi.getAutostartStatus() });
      }
      if (req.method === 'POST') {
        try {
          const body = await readJson(req);
          const enable = Boolean(body.enabled);
          const status = enable
            ? await autostartApi.installAutostart({ serverPath: __filename, port: DEFAULT_PORT })
            : await autostartApi.uninstallAutostart();
          return sendJson(res, 200, { ok: true, ...status });
        } catch (err) {
          return sendJson(res, 500, { error: { message: err.message } });
        }
      }
    }

    // 3. Persistent provider config
    if (pathname === '/v1/config' || pathname === '/api/cli/config') {
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, config: configStore.get(), apiKeyFromEnv: Boolean(envApiKey) });
      }
      if (req.method === 'POST') {
        try {
          const patch = await readJson(req);
          const next = await configStore.update(patch);
          if (patch?.warmPool && !next.warmPool?.enabled && !envWarmEnabled) {
            await warmPool.cooldown();
          } else if (patch?.providers && typeof patch.providers === 'object') {
            for (const provId of Object.keys(patch.providers)) {
              await warmPool.cooldown(provId);
            }
          }
          return sendJson(res, 200, { ok: true, config: next, apiKeyFromEnv: Boolean(envApiKey) });
        } catch (err) {
          return sendJson(res, 400, { error: { message: err.message } });
        }
      }
    }

    // 4. CLI discovery
    if (req.method === 'GET' && (pathname === '/v1/cli' || pathname === '/api/cli/providers')) {
      const det = getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      return sendJson(res, 200, {
        ok: true,
        checkedAt: det.checkedAt,
        available: PROVIDER_IDS.filter((id) => eff[id]),
        providers: Object.values(det.details),
      });
    }

    if (req.method === 'GET' && (pathname === '/v1/presets' || pathname === '/api/cli/presets')) {
      const det = getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      const onlyAvailable = urlObj.searchParams.get('available') === '1';
      return sendJson(res, 200, {
        ok: true,
        presets: buildPresetsList({ availableProviders: eff, onlyAvailable }),
      });
    }

    if (req.method === 'GET' && (pathname === '/v1/stats' || pathname === '/api/cli/stats')) {
      return sendJson(res, 200, stats.snapshot());
    }

    const modelsMatch = parseProviderFromModelsPath(pathname);
    if (req.method === 'GET' && modelsMatch) {
      const det = getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      const includeLive = urlObj.searchParams.get('live') === '1';
      const liveModelsByProvider = includeLive
        ? getLiveModels(det, refresh, modelsMatch.provider)
        : cachedLiveModels;
      return sendJson(
        res,
        200,
        buildOpenAiModelsList({
          availableProviders: eff,
          filterProvider: modelsMatch.provider,
          liveModelsByProvider,
        }),
      );
    }

    // 5. OpenAI-compatible chat completions
    const chatMatch = parseProviderFromChatPath(pathname);
    if (!chatMatch || req.method !== 'POST') {
      return sendJson(res, 404, {
        error: {
          message: `Unknown route: ${req.method} ${pathname}`,
          hint: 'Use GET /ui, GET /health, GET /v1/cli, GET /v1/presets, GET /v1/models, GET /v1/stats, POST /v1/chat/completions',
        },
      });
    }

    if (paused) {
      return sendJson(res, 503, { error: { message: 'Gateway is paused from dashboard', status: 503 } });
    }

    const det = getDetection(false);
    let body;
    try {
      body = await readJson(req);
    } catch (err) {
      return sendJson(res, 400, { error: { message: err.message } });
    }

    return executeChatCompletion({
      res,
      body,
      pathProvider: chatMatch.provider,
      det,
      currentCfg: configStore.get(),
      runCliFn,
      warmPool,
      warmPoolCfg: getEffectiveWarmPoolConfig(),
      extendedPath,
      timeoutMs,
      stats,
      sendJson,
    });
  };
}

export function createGatewayServer(options = {}) {
  const warmPool = options.warmPool || createWarmPool({ runColdFn: options.runCliFn || runCliProcess });
  const server = http.createServer(createGatewayHandler({ ...options, warmPool }));
  server.warmPool = warmPool;
  server.on('close', () => {
    void warmPool.shutdown();
  });
  return server;
}

// Direct CLI entrypoint (`npx cli-llm-gateway` or `node src/server.mjs [install|uninstall|--help|--version]`).
const isMain = isDirectEntrypoint(process.argv[1], __filename);
if (isMain) {
  const subcmd = (process.argv[2] || '').toLowerCase();
  if (subcmd === '--version' || subcmd === '-v') {
    let version = '0.0.0';
    try {
      const pkg = JSON.parse(fsSync.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
      version = pkg.version || version;
    } catch {
      // Fallback if package.json cannot be read.
    }
    console.log(`cli-llm-gateway v${version}`);
    process.exit(0);
  }
  if (subcmd === '--help' || subcmd === '-h' || subcmd === 'help') {
    console.log('CLI LLM Gateway — local OpenAI-compatible HTTP gateway for AI CLI tools');
    console.log('');
    console.log('Usage:');
    console.log('  cli-llm-gateway              Start the gateway server (default: http://127.0.0.1:11435)');
    console.log('  cli-llm-gateway install      Install background autostart (launchd / systemd / Windows Startup)');
    console.log('  cli-llm-gateway uninstall    Remove background autostart');
    console.log('  cli-llm-gateway --version    Print version');
    console.log('  cli-llm-gateway --help       Show this help');
    console.log('');
    console.log('Environment variables:');
    console.log('  HOST=127.0.0.1   PORT=11435   TIMEOUT_MS=180000');
    process.exit(0);
  }
  if (subcmd === 'install') {
    if (/[\\/]_npx[\\/]/.test(__filename)) {
      console.warn('WARNING: Running `install` from a temporary npx cache path is not recommended.');
      console.warn('         Install globally first so autostart uses a permanent path:');
      console.warn('         npm i -g cli-llm-gateway && cli-llm-gateway install');
      console.warn('');
    }
    const status = await installAutostart({ serverPath: __filename, port: DEFAULT_PORT });
    console.log(`CLI LLM Gateway installed & started (${status.platform})`);
    console.log(`  Dashboard:       http://${DEFAULT_HOST}:${DEFAULT_PORT}/ui`);
    console.log(`  OpenAI Base URL: http://${DEFAULT_HOST}:${DEFAULT_PORT}/v1`);
    console.log(`  Service file:    ${status.file}`);
    process.exit(0);
  }
  if (subcmd === 'uninstall') {
    await uninstallAutostart();
    console.log('CLI LLM Gateway autostart removed.');
    process.exit(0);
  }

  const isSupervised = Boolean(
    process.env.INVOCATION_ID ||
      (process.env.XPC_SERVICE_NAME && process.env.XPC_SERVICE_NAME !== '0'),
  );

  const server = createGatewayServer({
    onRestart: () => {
      const respawnAndExit = () => {
        if (!isSupervised) {
          try {
            const child = spawn(process.execPath, [__filename], {
              detached: true,
              stdio: 'inherit',
              windowsHide: process.platform === 'win32',
              env: process.env,
            });
            child.unref();
          } catch {
            // Fall through to exit if respawn fails.
          }
        }
        process.exit(0);
      };
      server.close(respawnAndExit);
      setTimeout(respawnAndExit, 1000).unref();
    },
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`ERROR: Port ${DEFAULT_PORT} is already in use on ${DEFAULT_HOST}.`);
      console.error(`  If CLI LLM Gateway is already running, open http://${DEFAULT_HOST}:${DEFAULT_PORT}/ui`);
      console.error(`  Or start on another port: PORT=11436 cli-llm-gateway`);
      process.exit(1);
    }
    console.error(err);
    process.exit(1);
  });

  const det = detectInstalledClis();
  const found = PROVIDER_IDS.filter((id) => det.map[id]);

  const handleExitSignal = () => {
    void server.warmPool?.shutdown().finally(() => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    });
  };
  process.once('SIGINT', handleExitSignal);
  process.once('SIGTERM', handleExitSignal);

  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`CLI LLM Gateway listening on http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    console.log(`  Dashboard:       http://${DEFAULT_HOST}:${DEFAULT_PORT}/ui`);
    console.log(`  OpenAI Base URL: http://${DEFAULT_HOST}:${DEFAULT_PORT}/v1`);
    console.log(`  Detected CLIs:   ${found.length ? found.join(', ') : 'none found in PATH'}`);
  });
}

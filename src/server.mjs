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
  WARM_POOL_SUPPORTED_PROVIDERS,
  buildOpenAiModelsList,
  buildPresetsList,
  getEffectiveAvailableMap,
  normalizeOriginUrl,
  parseProviderFromChatPath,
  parseProviderFromModelsPath,
} from './gatewayPure.mjs';
import { executeChatCompletion } from './chatHandler.mjs';
import {
  buildExtendedPath,
  detectInstalledClis,
  detectInstalledClisAsync,
  fetchLiveAntigravityModelsAsync,
  fetchLiveCodexModels,
  fetchLiveCursorModelsAsync,
  fetchLiveKiloModelsAsync,
  fetchLiveKiroModelsAsync,
  fetchLiveMistralModels,
  fetchLiveOpenCodeModelsAsync,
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

const DEFAULT_HOST = process.env.GATEWAY_HOST || '127.0.0.1';
const DEFAULT_PORT = Number(process.env.PORT || 11435);
const MIN_API_KEY_LENGTH = 24;
const AUTH_FAIL_WINDOW_MS = 60_000;
const AUTH_FAIL_MAX = 20;

export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export function isPrivateLanHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h.endsWith('.local')) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  const m172 = h.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function getLocalLanIps() {
  const preferred = [];
  const fallback = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const [name, entries] of Object.entries(ifaces || {})) {
      const lower = name.toLowerCase();
      const isVirtual = /^(utun|tun|tap|lo|awdl|llw|bridge|docker|veth|virbr|vmnet)/.test(lower);
      const isPrimaryIface = /^(en0|en1|wlan0|wlp|eth0|enp)/.test(lower);
      for (const entry of entries || []) {
        if (!entry || entry.family !== 'IPv4' || entry.internal || !entry.address) continue;
        if (!isVirtual && isPrimaryIface && isPrivateLanHost(entry.address)) {
          preferred.push(entry.address);
        } else if (!isVirtual && isPrivateLanHost(entry.address)) {
          fallback.push(entry.address);
        }
      }
    }
  } catch {
    // ignore
  }
  return [...new Set([...preferred, ...fallback])];
}

export function isLoopbackRemoteAddress(req) {
  const raw = String(req?.socket?.remoteAddress || '').trim().toLowerCase();
  if (!raw) return true; // In-memory mock requests in unit tests have no socket.
  const addr = raw.replace(/^::ffff:/, '');
  return addr === '127.0.0.1' || addr === '::1';
}

function redactConfigForApi(cfg) {
  if (!cfg || typeof cfg !== 'object') return cfg;
  return { ...cfg, apiKey: '' };
}

const UI_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'",
});
const DEFAULT_TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 180_000);
const DEFAULT_MAX_CONCURRENT = Math.max(1, Number(process.env.GATEWAY_MAX_CONCURRENT || 4));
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

function sendJson(res, status, body, extraHeaders = null) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...(extraHeaders || {}),
  });
  res.end(JSON.stringify(body));
}

function isAllowedHostHeader(rawHost, req, configuredHost, configuredPort, allowLan) {
  if (!rawHost) return false;
  const allowedHosts = getAllowedHosts(req, configuredHost, configuredPort);
  if (allowedHosts.has(rawHost)) return true;
  if (!allowLan) return false;
  const effectivePort = Number(configuredPort) || req?.socket?.localPort || DEFAULT_PORT;
  const portSuffix = `:${effectivePort}`;
  if (!rawHost.endsWith(portSuffix)) return false;
  const hostname = rawHost.slice(0, -portSuffix.length);
  return isPrivateLanHost(hostname) || getLocalLanIps().includes(hostname);
}

function parseAllowedOrigins(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  return new Set(list.map((s) => normalizeOriginUrl(s)).filter(Boolean));
}

function getAllowedHosts(req, configuredHost, configuredPort) {
  const effectivePort = Number(configuredPort) || req?.socket?.localPort || DEFAULT_PORT;
  const hosts = new Set([
    `127.0.0.1:${effectivePort}`,
    `localhost:${effectivePort}`,
    `[::1]:${effectivePort}`,
  ]);
  const h = String(configuredHost || '').trim().toLowerCase();
  if (h && h !== '0.0.0.0' && h !== '::') {
    const formatted = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
    hosts.add(`${formatted}:${effectivePort}`);
  }
  return hosts;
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
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        const err = new Error('Request body too large');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('Invalid JSON body: expected a JSON object');
          err.status = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch (err) {
        const parseErr = new Error(`Invalid JSON body: ${err.message}`);
        parseErr.status = 400;
        reject(parseErr);
      }
    });
    req.on('error', (err) => {
      if (!tooLarge) reject(err);
    });
  });
}

export function createGatewayHandler({
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxConcurrent = DEFAULT_MAX_CONCURRENT,
  detectFn = detectInstalledClisAsync,
  runCliFn = runCliProcess,
  liveOpenCodeModelsFn = fetchLiveOpenCodeModelsAsync,
  liveKiloModelsFn = fetchLiveKiloModelsAsync,
  liveCursorModelsFn = fetchLiveCursorModelsAsync,
  liveKiroModelsFn = fetchLiveKiroModelsAsync,
  liveCodexModelsFn = fetchLiveCodexModels,
  liveAntigravityModelsFn = fetchLiveAntigravityModelsAsync,
  liveMistralModelsFn = fetchLiveMistralModels,
  statsLogPath = DEFAULT_STATS_LOG_PATH,
  configPath = DEFAULT_CONFIG_PATH,
  modelsCachePath = configPath === null ? null : DEFAULT_MODELS_CACHE_PATH,
  autostartApi = { getAutostartStatus, installAutostart, uninstallAutostart },
  apiKey: envApiKeyOption = process.env.GATEWAY_API_KEY || '',
  warmPool: warmPoolOption = null,
  onRestart = null,
  host: gatewayHost = DEFAULT_HOST,
  port: gatewayPort = DEFAULT_PORT,
  allowedOrigins: allowedOriginsOption = process.env.GATEWAY_ALLOWED_ORIGINS || '',
  debugMode = process.env.DEBUG_MODE || 'off',
  debugLogger = null,
} = {}) {
  const envApiKey = String(envApiKeyOption || '').trim();
  const allowedOriginSet = parseAllowedOrigins(allowedOriginsOption);
  const rawEnvWarm = process.env.WARM_POOL_ENABLED;
  const envWarmOverride =
    rawEnvWarm === undefined || String(rawEnvWarm).trim() === ''
      ? null
      : rawEnvWarm === '1' || String(rawEnvWarm).toLowerCase() === 'true';
  const envWarmTtlMs = Number(process.env.WARM_POOL_TTL_MS || 0);
  // Only attach a live warmPool automatically when using real runCliProcess (not mocked unit tests).
  const warmPool =
    warmPoolOption !== null
      ? warmPoolOption
      : runCliFn === runCliProcess
        ? createWarmPool({ runColdFn: runCliFn })
        : null;
  const extendedPath = buildExtendedPath();
  let cachedDetection = null;
  let cacheExpiresAt = 0;
  let detectionInFlight = null;
  let cachedLiveModels = null;
  let liveModelsExpiresAt = 0;
  const liveModelsInFlight = new Map();
  let paused = false;
  let activeChatRequests = 0;
  const authFailures = [];
  const pendingOrigins = new Map();
  const MAX_PENDING_ORIGINS = 12;

  function getEffectiveAllowedOriginSet() {
    const set = new Set(allowedOriginSet);
    const cfgOrigins = configStore.get().network?.allowedOrigins || [];
    for (const o of cfgOrigins) {
      const norm = normalizeOriginUrl(o);
      if (norm) set.add(norm);
    }
    return set;
  }

  function recordPendingOrigin(rawOrigin, req) {
    const norm = normalizeOriginUrl(rawOrigin);
    if (!norm) return;
    const ip = String(req?.socket?.remoteAddress || '').replace(/^::ffff:/, '') || 'local';
    const prev = pendingOrigins.get(norm);
    pendingOrigins.delete(norm);
    pendingOrigins.set(norm, {
      origin: norm,
      ip,
      lastSeenAt: new Date().toISOString(),
      count: (prev?.count || 0) + 1,
    });
    while (pendingOrigins.size > MAX_PENDING_ORIGINS) {
      const oldestKey = pendingOrigins.keys().next().value;
      pendingOrigins.delete(oldestKey);
    }
  }

  function buildNetworkSnapshot() {
    const cfgNet = configStore.get().network || { allowLan: false, allowedOrigins: [] };
    const effectivePort = Number(gatewayPort) || DEFAULT_PORT;
    const lanIps = getLocalLanIps();
    const isBoundLan = !isLoopbackHost(gatewayHost);
    const lanUrls = lanIps.map((ip) => `http://${ip}:${effectivePort}/v1`);
    return {
      ok: true,
      allowLan: Boolean(cfgNet.allowLan),
      bindHost: gatewayHost,
      port: effectivePort,
      restartRequired: Boolean(cfgNet.allowLan) !== isBoundLan && !process.env.GATEWAY_HOST,
      primaryLanUrl: lanUrls[0] || '',
      lanUrls,
      allowedOrigins: [...(cfgNet.allowedOrigins || [])],
      envAllowedOrigins: [...allowedOriginSet],
      pendingOrigins: [...pendingOrigins.values()].reverse(),
    };
  }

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
    const cfgWarm = configStore.get().warmPool || { enabled: true, ttlMs: 300_000 };
    return {
      enabled: envWarmOverride !== null ? envWarmOverride : cfgWarm.enabled !== false,
      ttlMs: envWarmTtlMs > 0 ? envWarmTtlMs : cfgWarm.ttlMs,
    };
  }

  function getWarmPoolStatusSnapshot() {
    const effWarm = getEffectiveWarmPoolConfig();
    const st = warmPool
      ? warmPool.status()
      : {
          supportedProviders: [...WARM_POOL_SUPPORTED_PROVIDERS],
          active: [],
          stats: { hits: 0, misses: 0, fallbacks: 0, spawned: 0, evicted: 0 },
        };
    return { enabled: effWarm.enabled, ttlMs: effWarm.ttlMs, ...st };
  }

  async function getDetection(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedDetection && now < cacheExpiresAt) {
      return cachedDetection;
    }
    if (!detectionInFlight) {
      detectionInFlight = Promise.resolve(detectFn({ extendedPath }))
        .then((res) => {
          cachedDetection = res;
          cacheExpiresAt = Date.now() + CLI_CACHE_TTL_MS;
          return res;
        })
        .finally(() => {
          detectionInFlight = null;
        });
    }
    return detectionInFlight;
  }

  async function getLiveModels(det, forceRefresh = false, targetProvider = null) {
    const now = Date.now();
    if (!forceRefresh && cachedLiveModels && now < liveModelsExpiresAt) {
      if (!targetProvider || Array.isArray(cachedLiveModels[targetProvider])) {
        return cachedLiveModels;
      }
    }
    const flightKey = targetProvider || '*';
    if (liveModelsInFlight.has(flightKey)) {
      return liveModelsInFlight.get(flightKey);
    }
    const promise = (async () => {
      const out = { ...(cachedLiveModels || {}) };
      const tasks = [];
      if ((!targetProvider || targetProvider === 'opencode') && det.map.opencode) {
        tasks.push(
          Promise.resolve(
            liveOpenCodeModelsFn({ binPath: det.details.opencode?.binPath || 'opencode', extendedPath }),
          ).then((v) => {
            out.opencode = v;
          }),
        );
      }
      if ((!targetProvider || targetProvider === 'kilo') && det.map.kilo) {
        tasks.push(
          Promise.resolve(
            liveKiloModelsFn({ binPath: det.details.kilo?.binPath || 'kilo', extendedPath }),
          ).then((v) => {
            out.kilo = v;
          }),
        );
      }
      if ((!targetProvider || targetProvider === 'cursor') && det.map.cursor) {
        tasks.push(
          Promise.resolve(
            liveCursorModelsFn({ binPath: det.details.cursor?.binPath || 'agent', extendedPath }),
          ).then((v) => {
            out.cursor = v;
          }),
        );
      }
      if ((!targetProvider || targetProvider === 'kiro') && det.map.kiro) {
        tasks.push(
          Promise.resolve(
            liveKiroModelsFn({ binPath: det.details.kiro?.binPath || 'kiro-cli', extendedPath }),
          ).then((v) => {
            out.kiro = v;
          }),
        );
      }
      if ((!targetProvider || targetProvider === 'codex') && det.map.codex) {
        tasks.push(
          Promise.resolve(liveCodexModelsFn()).then((v) => {
            out.codex = v;
          }),
        );
      }
      if ((!targetProvider || targetProvider === 'antigravity') && det.map.antigravity) {
        tasks.push(
          Promise.resolve(
            liveAntigravityModelsFn({ binPath: det.details.antigravity?.binPath || 'agy', extendedPath }),
          ).then((v) => {
            out.antigravity = v;
          }),
        );
      }
      if ((!targetProvider || targetProvider === 'mistral') && det.map.mistral) {
        tasks.push(
          Promise.resolve(liveMistralModelsFn()).then((v) => {
            out.mistral = v;
          }),
        );
      }
      await Promise.all(tasks);
      cachedLiveModels = out;
      liveModelsExpiresAt = Date.now() + LIVE_MODELS_TTL_MS;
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
    })().finally(() => {
      liveModelsInFlight.delete(flightKey);
    });
    liveModelsInFlight.set(flightKey, promise);
    return promise;
  }

  return async function handleGatewayRequest(req, res) {
    let corsHeaders = null;
    const replyJson = (status, body) => sendJson(res, status, body, corsHeaders);

    try {
      const rawHost = String(req.headers?.host || '').trim().toLowerCase();
      const cfgAllowLan = Boolean(configStore.get().network?.allowLan);
      const explicitNonLoopbackEnv = Boolean(process.env.GATEWAY_HOST) && !isLoopbackHost(process.env.GATEWAY_HOST);
      const lanAllowedNow = cfgAllowLan || explicitNonLoopbackEnv;
      if (!lanAllowedNow && !isLoopbackRemoteAddress(req)) {
        return sendJson(res, 403, { error: { message: 'LAN access is disabled' } });
      }
      if (!isAllowedHostHeader(rawHost, req, gatewayHost, gatewayPort, lanAllowedNow)) {
        return sendJson(res, 403, { error: { message: 'Forbidden host' } });
      }

      let urlObj;
      try {
        urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        return sendJson(res, 400, { error: { message: 'Invalid request URL' } });
      }
      const pathname = urlObj.pathname;
      const refresh = urlObj.searchParams.get('refresh') === '1';
      const isAdminOrConfigPath =
        pathname.startsWith('/v1/admin/') || pathname === '/v1/config' || pathname === '/api/cli/config';

      const rawOrigin = String(req.headers?.origin || '').trim();
      if (rawOrigin) {
        const lowerOrigin = rawOrigin.toLowerCase();
        const isSameOrigin = lowerOrigin === `http://${rawHost}`;
        const effectiveAllowedOrigins = getEffectiveAllowedOriginSet();
        const isExplicitAllowed = effectiveAllowedOrigins.has(lowerOrigin);
        if (!isSameOrigin && !isExplicitAllowed) {
          recordPendingOrigin(rawOrigin, req);
          return sendJson(res, 403, { error: { message: 'Forbidden origin' } });
        }
        if (!isSameOrigin && isAdminOrConfigPath) {
          return sendJson(res, 403, {
            error: {
              message: 'Admin and config endpoints do not allow cross-origin requests',
              type: 'forbidden_error',
              status: 403,
            },
          });
        }
        if (isExplicitAllowed) {
          corsHeaders = {
            'Access-Control-Allow-Origin': rawOrigin,
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
            Vary: 'Origin',
          };
        }
      }

      if (req.method === 'OPTIONS') {
        return replyJson(204, {});
      }

      if (req.method === 'POST') {
        const contentLength = req.headers?.['content-length'];
        const hasBody =
          (contentLength !== undefined && String(contentLength).trim() !== '0') ||
          Boolean(req.headers?.['transfer-encoding']);
        const contentType = String(req.headers?.['content-type'] || '').trim();
        if ((hasBody || contentType) && !/^application\/json\b/i.test(contentType)) {
          return replyJson(415, { error: { message: 'Content-Type must be application/json' } });
        }
      }

    // 1. Static dashboard UI assets (/ui/*)
    const uiAsset = req.method === 'GET' ? resolveUiAsset(pathname) : null;
    if (uiAsset) {
      try {
        const content = await fs.readFile(uiAsset.filePath, 'utf8');
        res.writeHead(200, {
          'Content-Type': uiAsset.mime,
          'Cache-Control': 'no-cache',
          ...UI_SECURITY_HEADERS,
        });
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
      const canRefresh = refresh && (!activeApiKey || isRequestAuthorized(req, activeApiKey));
      const det = await getDetection(canRefresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      return replyJson(200, {
        ok: true,
        service: 'cli-llm-gateway',
        paused,
        authRequired: Boolean(activeApiKey),
        providers: eff,
        available: PROVIDER_IDS.filter((id) => eff[id]),
        autoPriority: AUTO_PROVIDER_PRIORITY.filter((id) => eff[id]),
        warmPool: getWarmPoolStatusSnapshot(),
        checkedAt: det.checkedAt,
      });
    }

    // Optional Gateway API key protection for all /v1/*, /api/*, and JSON root endpoints.
    if (activeApiKey) {
      const now = Date.now();
      while (authFailures.length > 0 && now - authFailures[0] > AUTH_FAIL_WINDOW_MS) {
        authFailures.shift();
      }
      if (authFailures.length >= AUTH_FAIL_MAX) {
        return replyJson(429, {
          error: {
            message: 'Too many failed authentication attempts. Try again later.',
            type: 'rate_limit_error',
            status: 429,
          },
        });
      }
      if (!isRequestAuthorized(req, activeApiKey)) {
        authFailures.push(now);
        return replyJson(401, {
          error: {
            message: 'Unauthorized: valid API key required (Authorization: Bearer <key> or x-api-key)',
            type: 'authentication_error',
            status: 401,
          },
        });
      }
    }

    // Admin and config endpoints are strictly localhost-only (never exposed to LAN clients even with API key).
    if (isAdminOrConfigPath && !isLoopbackRemoteAddress(req)) {
      return replyJson(403, {
        error: {
          message: 'Admin and config endpoints are only accessible from localhost',
          type: 'forbidden_error',
          status: 403,
        },
      });
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/v1' || pathname === '/v1/')) {
      const det = await getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      return replyJson(200, {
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
        return replyJson(200, { ok: true, paused });
      } catch (err) {
        return replyJson(err?.status || 400, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/stats/clear' && req.method === 'POST') {
      try {
        const snapshot = await stats.clear();
        return replyJson(200, { ok: true, stats: snapshot });
      } catch (err) {
        return replyJson(500, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/warm-pool/cooldown' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const target = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : null;
        if (warmPool) await warmPool.cooldown(target);
        return replyJson(200, {
          ok: true,
          warmPool: getWarmPoolStatusSnapshot(),
        });
      } catch (err) {
        return replyJson(err?.status || 400, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/restart' && req.method === 'POST') {
      if (warmPool) await warmPool.shutdown();
      sendJson(res, 200, { ok: true, restarting: true });
      if (typeof onRestart === 'function') {
        setTimeout(() => onRestart(), 120);
      }
      return;
    }

    if (pathname === '/v1/admin/network' && req.method === 'GET') {
      return replyJson(200, buildNetworkSnapshot());
    }

    if (pathname === '/v1/admin/network/origins/approve' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const norm = normalizeOriginUrl(body.origin);
        if (!norm) {
          return replyJson(400, { error: { message: 'Invalid origin URL (expected http(s)://host[:port])' } });
        }
        const curNet = configStore.get().network || { allowLan: false, allowedOrigins: [] };
        const nextOrigins = [...new Set([...(curNet.allowedOrigins || []), norm])];
        await configStore.update({ network: { ...curNet, allowedOrigins: nextOrigins } });
        pendingOrigins.delete(norm);
        return replyJson(200, buildNetworkSnapshot());
      } catch (err) {
        return replyJson(err?.status || 400, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/network/origins/dismiss' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const norm = normalizeOriginUrl(body.origin);
        if (norm) pendingOrigins.delete(norm);
        return replyJson(200, buildNetworkSnapshot());
      } catch (err) {
        return replyJson(err?.status || 400, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/network/origins/remove' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const norm = normalizeOriginUrl(body.origin);
        const curNet = configStore.get().network || { allowLan: false, allowedOrigins: [] };
        const nextOrigins = (curNet.allowedOrigins || []).filter((o) => o !== norm);
        await configStore.update({ network: { ...curNet, allowedOrigins: nextOrigins } });
        return replyJson(200, buildNetworkSnapshot());
      } catch (err) {
        return replyJson(err?.status || 400, { error: { message: err.message } });
      }
    }

    if (pathname === '/v1/admin/autostart') {
      if (req.method === 'GET') {
        const { file: _file, ...pubStatus } = autostartApi.getAutostartStatus() || {};
        return sendJson(res, 200, { ok: true, ...pubStatus });
      }
      if (req.method === 'POST') {
        try {
          const body = await readJson(req);
          const enable = Boolean(body.enabled);
          const status = enable
            ? await autostartApi.installAutostart({ serverPath: __filename, port: DEFAULT_PORT })
            : await autostartApi.uninstallAutostart();
          const { file: _file, ...pubStatus } = status || {};
          return sendJson(res, 200, { ok: true, ...pubStatus });
        } catch (err) {
          return sendJson(res, 500, { error: { message: err.message } });
        }
      }
    }

    // 3. Persistent provider config
    if (pathname === '/v1/config' || pathname === '/api/cli/config') {
      if (req.method === 'GET') {
        const cfg = configStore.get();
        return replyJson(200, {
          ok: true,
          config: redactConfigForApi(cfg),
          apiKeySet: Boolean(activeApiKey),
          apiKeyFromEnv: Boolean(envApiKey),
        });
      }
      if (req.method === 'POST') {
        try {
          const patch = await readJson(req);
          if (patch?.apiKey !== undefined) {
            const candidate = String(patch.apiKey || '').trim();
            if (candidate && candidate.length < MIN_API_KEY_LENGTH) {
              return replyJson(400, {
                error: {
                  message: `API key must be at least ${MIN_API_KEY_LENGTH} characters long`,
                  type: 'invalid_request_error',
                  status: 400,
                },
              });
            }
          }
          const nextEffectiveKey =
            envApiKey ||
            (patch?.apiKey !== undefined ? String(patch.apiKey || '').trim() : configStore.get().apiKey || '');
          const isSocketOnLan = !isLoopbackHost(gatewayHost);
          if (patch?.apiKey !== undefined && !nextEffectiveKey && (configStore.get().network?.allowLan || isSocketOnLan)) {
            return replyJson(400, {
              error: {
                message: 'Cannot remove API key while LAN (Wi-Fi) access is active; disable LAN and restart first',
                type: 'invalid_request_error',
                status: 400,
              },
            });
          }
          if (patch?.network?.allowLan === true && !nextEffectiveKey) {
            return replyJson(400, {
              error: {
                message: 'API key is required before enabling LAN (Wi-Fi) access',
                type: 'invalid_request_error',
                status: 400,
              },
            });
          }
          const next = await configStore.update(patch);
          if (warmPool) {
            if (patch?.warmPool && !getEffectiveWarmPoolConfig().enabled) {
              await warmPool.cooldown();
            } else if (patch?.providers && typeof patch.providers === 'object') {
              for (const provId of Object.keys(patch.providers)) {
                await warmPool.cooldown(provId);
              }
            }
          }
          return replyJson(200, {
            ok: true,
            config: redactConfigForApi(next),
            apiKeySet: Boolean(envApiKey || next.apiKey),
            apiKeyFromEnv: Boolean(envApiKey),
          });
        } catch (err) {
          return replyJson(err?.status || 400, { error: { message: err.message } });
        }
      }
    }

    // 4. CLI discovery
    if (req.method === 'GET' && (pathname === '/v1/cli' || pathname === '/api/cli/providers')) {
      const det = await getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      return replyJson(200, {
        ok: true,
        checkedAt: det.checkedAt,
        available: PROVIDER_IDS.filter((id) => eff[id]),
        providers: Object.values(det.details).map(({ binPath: _bp, ...pub }) => pub),
      });
    }

    if (req.method === 'GET' && (pathname === '/v1/presets' || pathname === '/api/cli/presets')) {
      const det = await getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      const onlyAvailable = urlObj.searchParams.get('available') === '1';
      return replyJson(200, {
        ok: true,
        presets: buildPresetsList({ availableProviders: eff, onlyAvailable }),
      });
    }

    if (req.method === 'GET' && (pathname === '/v1/stats' || pathname === '/api/cli/stats')) {
      return replyJson(200, stats.snapshot());
    }

    const modelsMatch = parseProviderFromModelsPath(pathname);
    if (req.method === 'GET' && modelsMatch) {
      const det = await getDetection(refresh);
      const eff = getEffectiveAvailableMap(det.map, configStore.get().providers);
      const includeLive = urlObj.searchParams.get('live') === '1';
      const liveModelsByProvider = includeLive
        ? await getLiveModels(det, refresh, modelsMatch.provider)
        : cachedLiveModels;
      return replyJson(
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

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    let body;
    try {
      body = await readJson(req);
    } catch (err) {
      return replyJson(err?.status || 400, { error: { message: err.message } });
    }

    const det = await getDetection(false);
    if (abortController.signal.aborted || res.writableEnded) return;

    if (activeChatRequests >= maxConcurrent) {
      return replyJson(429, {
        error: {
          message: `Too many concurrent requests (limit: ${maxConcurrent})`,
          type: 'rate_limit_error',
          status: 429,
        },
      });
    }

    activeChatRequests += 1;
    try {
      return await executeChatCompletion({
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
        sendJson: (r, status, payload) => sendJson(r, status, payload, corsHeaders),
        corsHeaders,
        abortController,
        debugMode,
        debugLogger,
      });
    } finally {
      activeChatRequests -= 1;
    }
    } catch (err) {
      if (!res.writableEnded) {
        return sendJson(res, 500, { error: { message: 'Internal server error' } });
      }
    }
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
    console.log('  cli-llm-gateway                  Start the gateway server (default: http://127.0.0.1:11435)');
    console.log('  cli-llm-gateway install          Install background autostart (launchd / systemd / Windows Startup)');
    console.log('  cli-llm-gateway uninstall        Remove background autostart');
    console.log('  cli-llm-gateway show-key         Print the current Gateway API key from local config');
    console.log('  cli-llm-gateway reset-key        Generate a new API key (or --disable to clear key and disable LAN)');
    console.log('  cli-llm-gateway --version        Print version');
    console.log('  cli-llm-gateway --help           Show this help');
    console.log('');
    console.log('Environment variables:');
    console.log('  GATEWAY_HOST=127.0.0.1   PORT=11435   TIMEOUT_MS=180000   GATEWAY_API_KEY=...   GATEWAY_MAX_CONCURRENT=4   DEBUG_MODE=off');
    process.exit(0);
  }
  if (subcmd === 'show-key') {
    const envKey = String(process.env.GATEWAY_API_KEY || '').trim();
    const cfg = createConfigStore(DEFAULT_CONFIG_PATH).get();
    if (envKey) {
      console.log(`Source: GATEWAY_API_KEY (environment variable)`);
      console.log(envKey);
    } else if (cfg.apiKey) {
      console.log(`Source: ${DEFAULT_CONFIG_PATH}`);
      console.log(cfg.apiKey);
    } else {
      console.log('No Gateway API key is currently set.');
    }
    process.exit(0);
  }
  if (subcmd === 'reset-key') {
    if (typeof process.getuid === 'function' && process.getuid() === 0 && process.env.SUDO_USER) {
      console.error('ERROR: Do not run reset-key with sudo (it would write root-owned config files).');
      console.error('  Run as your normal user: cli-llm-gateway reset-key');
      process.exit(1);
    }
    const cliFlags = new Set(process.argv.slice(3).map((a) => String(a || '').toLowerCase()));
    const disableKey = cliFlags.has('--disable');
    const forceYes = cliFlags.has('--yes') || cliFlags.has('-y');
    if (!forceYes && (!process.stdin.isTTY || !process.stdout.isTTY)) {
      console.error('ERROR: reset-key requires an interactive terminal (or pass --yes explicitly).');
      process.exit(1);
    }
    const store = createConfigStore(DEFAULT_CONFIG_PATH);
    if (disableKey) {
      await store.update({
        apiKey: '',
        network: { ...(store.get().network || {}), allowLan: false },
      });
      console.log(`Gateway API key cleared in ${DEFAULT_CONFIG_PATH} (Wi-Fi / LAN access disabled for safety).`);
    } else {
      const nextKey = `gw-${crypto.randomBytes(24).toString('base64url')}`;
      await store.update({ apiKey: nextKey });
      console.log(`New Gateway API key saved to ${DEFAULT_CONFIG_PATH} (mode 0600):`);
      console.log('');
      console.log(`  ${nextKey}`);
      console.log('');
    }
    if (String(process.env.GATEWAY_API_KEY || '').trim()) {
      console.warn('NOTE: GATEWAY_API_KEY is set in your environment and overrides config.json.');
    }
    console.log('Restart the running gateway for the change to take effect (e.g. `node src/server.mjs install`).');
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

  const startupCfg = createConfigStore(DEFAULT_CONFIG_PATH).get();
  const hasStartupKey = Boolean(String(process.env.GATEWAY_API_KEY || '').trim() || startupCfg.apiKey);
  const effectiveStartupHost =
    process.env.GATEWAY_HOST || (startupCfg.network?.allowLan && hasStartupKey ? '0.0.0.0' : '127.0.0.1');
  if (!isLoopbackHost(effectiveStartupHost) && !hasStartupKey) {
    console.error(`ERROR: Refusing to bind non-loopback address "${effectiveStartupHost}" without an API key.`);
    console.error('  Set GATEWAY_API_KEY (24+ chars) or configure an API key before exposing the gateway on the network.');
    process.exit(1);
  }

  const isSupervised = Boolean(
    process.env.INVOCATION_ID ||
      (process.env.XPC_SERVICE_NAME && process.env.XPC_SERVICE_NAME !== '0'),
  );

  const server = createGatewayServer({
    host: effectiveStartupHost,
    port: DEFAULT_PORT,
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
      console.error(`ERROR: Port ${DEFAULT_PORT} is already in use on ${effectiveStartupHost}.`);
      console.error(`  If CLI LLM Gateway is already running, open http://${effectiveStartupHost}:${DEFAULT_PORT}/ui`);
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

  server.listen(DEFAULT_PORT, effectiveStartupHost, () => {
    console.log(`CLI LLM Gateway listening on http://${effectiveStartupHost}:${DEFAULT_PORT}`);
    console.log(`  Dashboard:       http://127.0.0.1:${DEFAULT_PORT}/ui`);
    console.log(`  OpenAI Base URL: http://${effectiveStartupHost}:${DEFAULT_PORT}/v1`);
    console.log(`  Detected CLIs:   ${found.length ? found.join(', ') : 'none found in PATH'}`);
  });
}

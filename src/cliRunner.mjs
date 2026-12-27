// CLI binary detection and isolated subprocess execution in an empty temporary cwd.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CLI_PROVIDERS, PROVIDER_IDS, getProviderInstallCommands } from './presets.mjs';
import {
  buildInvocation,
  buildKiloEnv,
  buildOpenCodeEnv,
  extractStreamDelta,
  parseAntigravityModelsOutput,
  parseCodexModelsCache,
  parseCursorModelsOutput,
  parseKiroModelsOutput,
  parseMistralModelsCache,
  parseOpenCodeModelsOutput,
  parseOutput,
  stripAnsi,
} from './gatewayPure.mjs';

export function selectWindowsBinaryCandidate(lines = []) {
  const clean = (Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/))
    .map((l) => String(l || '').trim())
    .filter(Boolean);
  if (clean.length === 0) return null;
  const exts = ['.exe', '.com', '.cmd', '.bat'];
  for (const ext of exts) {
    const match = clean.find((item) => item.toLowerCase().endsWith(ext));
    if (match) return match;
  }
  return clean[0];
}

export function getSpawnOptionsForBin(bin, { platform = process.platform } = {}) {
  if (platform !== 'win32') return {};
  return { windowsHide: true };
}

/**
 * Resolves a Windows npm `.cmd`/`.bat` shim to a direct Node invocation (`process.execPath` + JS entrypoint)
 * so we never spawn `cmd.exe` with `shell: true` (prevents command injection via arguments).
 */
export function resolveWindowsCmdShim(
  bin,
  { platform = process.platform, readFileSyncFn = fsSync.readFileSync, execPath = process.execPath } = {},
) {
  if (platform !== 'win32') return { bin, prefixArgs: [] };
  const target = String(bin || '').trim();
  if (!/\.(cmd|bat)$/i.test(target)) return { bin: target, prefixArgs: [] };
  let content = '';
  try {
    content = String(readFileSyncFn(target, 'utf8') || '');
  } catch (err) {
    throw new Error(`Cannot read Windows CLI shim "${target}": ${err.message}`);
  }
  const dir = path.win32.dirname(target);
  // Match standard npm/pnpm/yarn `.cmd` shim references like "%dp0%\node_modules\...\cli.js" or "%~dp0\...\cli.mjs"
  const match = content.match(/"%(?:~?dp0)%[\\/]([^"]+\.(?:m?js|cjs))"/i);
  if (match) {
    const scriptPath = path.win32.resolve(dir, match[1]);
    return { bin: execPath, prefixArgs: [scriptPath] };
  }
  throw new Error(
    `Refusing to execute Windows batch shim "${target}" via cmd.exe shell; install a native .exe or Node JS entrypoint.`,
  );
}

export function buildExtendedPath(
  envPath = undefined,
  { platform = process.platform, env = process.env, home = os.homedir() } = {},
) {
  const rawPath = envPath !== undefined ? envPath : env.PATH ?? env.Path ?? '';
  if (platform === 'win32') {
    const appData = env.APPDATA || path.win32.join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    const extra = [
      path.win32.join(appData, 'npm'),
      path.win32.join(home, '.local', 'bin'),
      path.win32.join(home, '.bun', 'bin'),
      path.win32.join(home, '.cargo', 'bin'),
      path.win32.join(localAppData, 'Programs'),
    ];
    const current = String(rawPath).split(path.win32.delimiter).filter(Boolean);
    const seen = new Set();
    const out = [];
    for (const dir of [...current, ...extra]) {
      const key = dir.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(dir);
    }
    return out.join(path.win32.delimiter);
  }

  const extra = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.posix.join(home, '.local/bin'),
    path.posix.join(home, '.bun/bin'),
    path.posix.join(home, '.npm-global/bin'),
  ];
  const current = String(rawPath).split(path.posix.delimiter).filter(Boolean);
  return [...new Set([...current, ...extra])].join(path.posix.delimiter);
}

export function buildProcessEnv(extendedPath, extraEnv = null, { platform = process.platform, baseEnv = process.env } = {}) {
  const env = { ...baseEnv, ...(extraEnv || {}) };
  delete env.GATEWAY_API_KEY;
  if (platform === 'win32') {
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === 'path' && key !== 'PATH') {
        delete env[key];
      }
    }
  }
  env.PATH = extendedPath;
  return env;
}

export function killChildProcess(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      return;
    }
    const pid = child.pid;
    const sendSig = (sig) => {
      if (pid) {
        try {
          process.kill(-pid, sig);
          return;
        } catch {
          // Fall back to direct child signal if not a process group leader.
        }
      }
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    };
    sendSig('SIGTERM');
    if (child.exitCode === null) {
      const killer = setTimeout(() => {
        if (child.exitCode === null) sendSig('SIGKILL');
      }, 3000);
      killer.unref?.();
    }
  } catch {
    // ignore
  }
}

function execAsyncCapture(bin, args, { timeoutMs = 10_000, env, maxBytes = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let resolved;
    try {
      resolved = resolveWindowsCmdShim(bin);
    } catch {
      return resolve({ status: 1, stdout: '', stderr: '' });
    }
    const child = spawn(resolved.bin, [...resolved.prefixArgs, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      detached: process.platform !== 'win32',
      ...getSpawnOptionsForBin(resolved.bin),
    });
    let out = '';
    let err = '';
    let settled = false;
    const done = (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, stdout: out, stderr: err });
    };
    const timer = setTimeout(() => {
      killChildProcess(child);
      done(1);
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (c) => {
      if (out.length < maxBytes) out += c.toString('utf8');
    });
    child.stderr?.on('data', (c) => {
      if (err.length < maxBytes) err += c.toString('utf8');
    });
    child.on('error', () => done(1));
    child.on('close', (code) => done(code ?? 1));
  });
}

async function findBinaryPathAsync(bin, extendedPath) {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'where' : 'which';
  const res = await execAsyncCapture(cmd, [bin], {
    timeoutMs: 2000,
    env: buildProcessEnv(extendedPath),
  });
  if (res.status !== 0) return null;
  const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return null;
  return isWin ? selectWindowsBinaryCandidate(lines) : lines[0].trim() || null;
}

export async function detectInstalledClisAsync({ extendedPath = buildExtendedPath(), platform = process.platform } = {}) {
  const details = {};
  const map = {};
  for (const id of PROVIDER_IDS) {
    details[id] = null;
    map[id] = false;
  }
  await Promise.all(
    PROVIDER_IDS.map(async (id) => {
      const spec = CLI_PROVIDERS[id];
      const override = process.env[spec.envBinOverride]?.trim() || '';
      const targetBin = override || spec.bin;
      let binPath = await findBinaryPathAsync(targetBin, extendedPath);
      if (!binPath && !override && id === 'cursor') {
        binPath = await findBinaryPathAsync('cursor-agent', extendedPath);
      }
      const installed = Boolean(binPath);
      const installCommands = getProviderInstallCommands(id, platform);
      map[id] = installed;
      details[id] = {
        id: spec.id,
        label: spec.label,
        bin: targetBin,
        installed,
        binPath,
        supportsStreaming: spec.supportsStreaming,
        supportsImages: spec.supportsImages,
        supportsLiveModels: Boolean(spec.supportsLiveModels),
        installHint: installCommands[0]?.cmd || spec.installHint,
        installCommands,
        loginHint: spec.loginHint,
        modelsHint: spec.modelsHint,
        tierNote: spec.tierNote,
      };
    }),
  );
  return { map, details, checkedAt: new Date().toISOString() };
}

function findBinaryPath(bin, extendedPath) {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'where' : 'which';
  const res = spawnSync(cmd, [bin], {
    encoding: 'utf8',
    timeout: 2000,
    windowsHide: isWin,
    env: buildProcessEnv(extendedPath),
  });
  if (res.status !== 0) return null;
  const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return null;
  return isWin ? selectWindowsBinaryCandidate(lines) : lines[0].trim() || null;
}

export function detectInstalledClis({ extendedPath = buildExtendedPath(), platform = process.platform } = {}) {
  const details = {};
  const map = {};
  for (const id of PROVIDER_IDS) {
    const spec = CLI_PROVIDERS[id];
    const override = process.env[spec.envBinOverride]?.trim() || '';
    const targetBin = override || spec.bin;
    let binPath = findBinaryPath(targetBin, extendedPath);
    if (!binPath && !override && id === 'cursor') {
      binPath = findBinaryPath('cursor-agent', extendedPath);
    }
    const installed = Boolean(binPath);
    const installCommands = getProviderInstallCommands(id, platform);
    map[id] = installed;
    details[id] = {
      id: spec.id,
      label: spec.label,
      bin: targetBin,
      installed,
      binPath,
      supportsStreaming: spec.supportsStreaming,
      supportsImages: spec.supportsImages,
      supportsLiveModels: Boolean(spec.supportsLiveModels),
      installHint: installCommands[0]?.cmd || spec.installHint,
      installCommands,
      loginHint: spec.loginHint,
      modelsHint: spec.modelsHint,
      tierNote: spec.tierNote,
    };
  }
  return { map, details, checkedAt: new Date().toISOString() };
}

export function fetchLiveOpenCodeModels({ binPath, extendedPath }) {
  const target = binPath || 'opencode';
  const res = spawnSync(target, ['models'], {
    encoding: 'utf8',
    timeout: 10_000,
    env: buildProcessEnv(extendedPath),
    ...getSpawnOptionsForBin(target),
  });
  if (res.status !== 0) return [];
  return parseOpenCodeModelsOutput(res.stdout || '');
}

export function fetchLiveKiloModels({ binPath, extendedPath }) {
  const target = binPath || 'kilo';
  const res = spawnSync(target, ['models'], {
    encoding: 'utf8',
    timeout: 10_000,
    env: buildProcessEnv(extendedPath),
    ...getSpawnOptionsForBin(target),
  });
  if (res.status !== 0) return [];
  return parseOpenCodeModelsOutput(res.stdout || '');
}

export function fetchLiveCursorModels({ binPath, extendedPath }) {
  const target = binPath || 'agent';
  const res = spawnSync(target, ['--list-models'], {
    encoding: 'utf8',
    timeout: 10_000,
    env: buildProcessEnv(extendedPath),
    ...getSpawnOptionsForBin(target),
  });
  if (res.status !== 0) return [];
  return parseCursorModelsOutput(res.stdout || '');
}

export function fetchLiveKiroModels({ binPath, extendedPath }) {
  const target = binPath || 'kiro-cli';
  const res = spawnSync(target, ['chat', '--list-models', '--format', 'json'], {
    encoding: 'utf8',
    timeout: 10_000,
    env: buildProcessEnv(extendedPath),
    ...getSpawnOptionsForBin(target),
  });
  if (res.status !== 0) return [];
  return parseKiroModelsOutput(res.stdout || '');
}

export function fetchLiveCodexModels({ codexHome = process.env.CODEX_HOME } = {}) {
  const baseDir = codexHome && String(codexHome).trim() ? String(codexHome).trim() : path.join(os.homedir(), '.codex');
  const cacheFile = path.join(baseDir, 'models_cache.json');
  try {
    if (!fsSync.existsSync(cacheFile)) return [];
    const raw = fsSync.readFileSync(cacheFile, 'utf8');
    return parseCodexModelsCache(raw);
  } catch {
    return [];
  }
}

export function fetchLiveAntigravityModels({ binPath, extendedPath }) {
  const target = binPath || 'agy';
  const res = spawnSync(target, ['models'], {
    encoding: 'utf8',
    timeout: 15_000,
    env: buildProcessEnv(extendedPath),
    ...getSpawnOptionsForBin(target),
  });
  if (res.status !== 0) return [];
  return parseAntigravityModelsOutput(res.stdout || '');
}

export function fetchLiveMistralModels({ vibeHome = process.env.VIBE_HOME } = {}) {
  const baseDir = vibeHome && String(vibeHome).trim() ? String(vibeHome).trim() : path.join(os.homedir(), '.vibe');
  const cacheFile = path.join(baseDir, 'model_catalog_cache.json');
  try {
    if (!fsSync.existsSync(cacheFile)) return [];
    const raw = fsSync.readFileSync(cacheFile, 'utf8');
    return parseMistralModelsCache(raw);
  } catch {
    return [];
  }
}

export function readOpenCodeGlobalMcpNames() {
  const dir = path.join(os.homedir(), '.config', 'opencode');
  for (const name of ['opencode.jsonc', 'opencode.json']) {
    const file = path.join(dir, name);
    try {
      if (!fsSync.existsSync(file)) continue;
      const raw = fsSync.readFileSync(file, 'utf8');
      // Strip // and /* */ comments and trailing commas for lightweight JSONC parsing.
      const cleaned = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,\s*([}\]])/g, '$1');
      const parsed = JSON.parse(cleaned);
      if (parsed?.mcp && typeof parsed.mcp === 'object') {
        return Object.keys(parsed.mcp);
      }
    } catch {
      // Ignore parse/read errors.
    }
  }
  return [];
}

export async function fetchLiveOpenCodeModelsAsync({ binPath, extendedPath }) {
  const target = binPath || 'opencode';
  const res = await execAsyncCapture(target, ['models'], { timeoutMs: 10_000, env: buildProcessEnv(extendedPath) });
  if (res.status !== 0) return [];
  return parseOpenCodeModelsOutput(res.stdout || '');
}

export async function fetchLiveKiloModelsAsync({ binPath, extendedPath }) {
  const target = binPath || 'kilo';
  const res = await execAsyncCapture(target, ['models'], { timeoutMs: 10_000, env: buildProcessEnv(extendedPath) });
  if (res.status !== 0) return [];
  return parseOpenCodeModelsOutput(res.stdout || '');
}

export async function fetchLiveCursorModelsAsync({ binPath, extendedPath }) {
  const target = binPath || 'agent';
  const res = await execAsyncCapture(target, ['--list-models'], { timeoutMs: 10_000, env: buildProcessEnv(extendedPath) });
  if (res.status !== 0) return [];
  return parseCursorModelsOutput(res.stdout || '');
}

export async function fetchLiveKiroModelsAsync({ binPath, extendedPath }) {
  const target = binPath || 'kiro-cli';
  const res = await execAsyncCapture(target, ['chat', '--list-models', '--format', 'json'], {
    timeoutMs: 10_000,
    env: buildProcessEnv(extendedPath),
  });
  if (res.status !== 0) return [];
  return parseKiroModelsOutput(res.stdout || '');
}

export async function fetchLiveAntigravityModelsAsync({ binPath, extendedPath }) {
  const target = binPath || 'agy';
  const res = await execAsyncCapture(target, ['models'], { timeoutMs: 15_000, env: buildProcessEnv(extendedPath) });
  if (res.status !== 0) return [];
  return parseAntigravityModelsOutput(res.stdout || '');
}

const MAX_CLI_ERROR_CHARS = 4000;
const MAX_CLI_OUTPUT_BYTES = 10 * 1024 * 1024;

function trimCliErrorText(text) {
  const clean = stripAnsi(String(text || '')).trim();
  if (clean.length <= MAX_CLI_ERROR_CHARS) return clean;
  return `…${clean.slice(-(MAX_CLI_ERROR_CHARS - 1))}`;
}

export function formatCliFailureDetail(stdout, stderr) {
  const out = String(stdout || '').trim();
  const err = String(stderr || '').trim();

  // Extract structured JSONL error events from stdout (e.g. Codex `turn.failed` / `error`),
  // so stderr deprecation/approval warnings do not mask the real failure reason.
  if (out) {
    const lines = out.split(/\r?\n/).reverse();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        const obj = JSON.parse(trimmed);
        const msg = obj?.error?.message || obj?.message;
        if (msg && (obj.type === 'error' || obj.type === 'turn.failed' || obj.error)) {
          return trimCliErrorText(msg);
        }
      } catch {
        // Ignore non-JSON lines.
      }
    }
  }

  return trimCliErrorText(err || out);
}

export async function runCliProcess({
  provider,
  parsed,
  model,
  reasoningEffort = '',
  toolMode = 'pure',
  allowUserConfigs = false,
  streaming = true,
  binPath,
  extendedPath,
  timeoutMs,
  signal,
  onDelta = null,
}) {
  const runId = `${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  // Run inside an empty temp directory so CLIs do not ingest repo files or CLAUDE.md/AGENTS.md.
  const runDir = await fs.mkdtemp(path.join(os.tmpdir(), `cli-gw-${runId}-`));
  const imagePaths = [];

  try {
    let extraEnv = null;
    if (provider === 'opencode') {
      const mcpNames = allowUserConfigs ? [] : readOpenCodeGlobalMcpNames();
      extraEnv = buildOpenCodeEnv({ toolMode, allowUserConfigs, globalMcpNames: mcpNames });
    } else if (provider === 'kilo') {
      extraEnv = buildKiloEnv({ toolMode, allowUserConfigs });
    }

    if (provider !== 'claudecode') {
      for (let i = 0; i < parsed.images.length; i++) {
        const imgPath = path.join(runDir, `img-${i}.${parsed.images[i].ext}`);
        await fs.writeFile(imgPath, Buffer.from(parsed.images[i].base64, 'base64'));
        imagePaths.push(imgPath);
      }
    }

    const codexOutFile = provider === 'codex' ? path.join(runDir, 'last-message.txt') : null;
    const spec = buildInvocation(provider, parsed, {
      binOverride: binPath || undefined,
      model,
      reasoningEffort,
      toolMode,
      allowUserConfigs,
      streaming,
      imagePaths,
      codexOutFile,
    });

    const { stdout, stderr, code } = await new Promise((resolve, reject) => {
      const resolvedExec = resolveWindowsCmdShim(spec.bin);
      const child = spawn(resolvedExec.bin, [...resolvedExec.prefixArgs, ...spec.args], {
        cwd: runDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        env: buildProcessEnv(extendedPath, extraEnv),
        ...getSpawnOptionsForBin(resolvedExec.bin),
      });

      let out = '';
      let err = '';
      let outBytes = 0;
      let errBytes = 0;
      let lineBuf = '';
      let settled = false;

      const finishReject = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      };

      const onAbort = () => {
        killChildProcess(child);
        finishReject(new Error('Client disconnected'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        killChildProcess(child);
        finishReject(new Error(`${spec.bin} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);

      child.stdout.on('data', (chunk) => {
        outBytes += chunk.length;
        if (outBytes > MAX_CLI_OUTPUT_BYTES) {
          killChildProcess(child);
          finishReject(new Error(`${spec.bin} exceeded stdout limit (${MAX_CLI_OUTPUT_BYTES} bytes)`));
          return;
        }
        const str = chunk.toString('utf8');
        out += str;
        if (onDelta && CLI_PROVIDERS[provider]?.supportsStreaming) {
          lineBuf += str;
          let nl;
          while ((nl = lineBuf.indexOf('\n')) >= 0) {
            const line = lineBuf.slice(0, nl);
            lineBuf = lineBuf.slice(nl + 1);
            const delta = extractStreamDelta(provider, line);
            if (delta) onDelta(delta);
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        errBytes += chunk.length;
        if (errBytes > MAX_CLI_OUTPUT_BYTES) {
          killChildProcess(child);
          finishReject(new Error(`${spec.bin} exceeded stderr limit (${MAX_CLI_OUTPUT_BYTES} bytes)`));
          return;
        }
        err += chunk.toString('utf8');
      });

      child.on('error', finishReject);
      child.on('close', (exitCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ stdout: out, stderr: err, code: exitCode });
      });

      if (child.stdin) {
        child.stdin.on('error', () => {});
        if (spec.stdinData !== undefined) {
          child.stdin.write(spec.stdinData);
        }
        child.stdin.end();
      }
    });

    if (code !== 0) {
      const errDetail = formatCliFailureDetail(stdout, stderr);
      throw new Error(`${provider} failed (exit ${code}): ${errDetail}`);
    }

    const codexLastMsg = codexOutFile ? await fs.readFile(codexOutFile, 'utf8').catch(() => '') : '';
    return parseOutput(provider, stdout, { codexLastMsg });
  } finally {
    await fs.rm(runDir, { recursive: true, force: true }).catch(() => {});
  }
}

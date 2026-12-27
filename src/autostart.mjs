// Cross-platform user autostart management (macOS launchd / Linux systemd --user / Windows Startup).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildExtendedPath } from './cliRunner.mjs';

const LAUNCHD_LABEL = 'local.cli-llm-gateway';
const SYSTEMD_UNIT = 'cli-llm-gateway.service';
const WINDOWS_STARTUP_FILE = 'cli-llm-gateway.vbs';

function getLaunchdPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
}

function getSystemdPath() {
  return path.join(os.homedir(), '.config', 'systemd', 'user', SYSTEMD_UNIT);
}

function getWindowsStartupPath() {
  const appData = process.env.APPDATA || path.win32.join(os.homedir(), 'AppData', 'Roaming');
  return path.win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', WINDOWS_STARTUP_FILE);
}

export function getAutostartStatus() {
  if (process.platform === 'darwin') {
    const file = getLaunchdPath();
    return { supported: true, platform: 'darwin', enabled: fsSync.existsSync(file), file };
  }
  if (process.platform === 'linux') {
    const file = getSystemdPath();
    return { supported: true, platform: 'linux', enabled: fsSync.existsSync(file), file };
  }
  if (process.platform === 'win32') {
    const file = getWindowsStartupPath();
    return { supported: true, platform: 'win32', enabled: fsSync.existsSync(file), file };
  }
  return { supported: false, platform: process.platform, enabled: false, file: null };
}

export async function installAutostart({ serverPath, port = 11435, apiKey = process.env.GATEWAY_API_KEY || '' } = {}) {
  const nodeBin = process.execPath;
  const pathEnv = buildExtendedPath();
  const cleanApiKey = String(apiKey || '').trim();
  const xmlEsc = (s) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  if (process.platform === 'darwin') {
    const file = getLaunchdPath();
    const logDir = path.join(os.homedir(), 'Library', 'Logs', 'cli-llm-gateway');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.mkdir(logDir, { recursive: true, mode: 0o700 });
    await fs.chmod(logDir, 0o700).catch(() => {});
    const outLogPath = path.join(logDir, 'out.log');
    const errLogPath = path.join(logDir, 'err.log');
    const apiKeyPlistEntry = cleanApiKey
      ? `\n    <key>GATEWAY_API_KEY</key>\n    <string>${xmlEsc(cleanApiKey)}</string>`
      : '';
    const explicitHostEntry = process.env.GATEWAY_HOST
      ? `\n    <key>GATEWAY_HOST</key>\n    <string>${xmlEsc(process.env.GATEWAY_HOST)}</string>`
      : '';
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEsc(nodeBin)}</string>
    <string>${xmlEsc(serverPath)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEsc(pathEnv)}</string>
    <key>PORT</key>
    <string>${port}</string>${explicitHostEntry}${apiKeyPlistEntry}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEsc(outLogPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEsc(errLogPath)}</string>
</dict>
</plist>
`;
    await fs.writeFile(file, plist, { encoding: 'utf8', mode: 0o600 });
    await fs.chmod(file, 0o600).catch(() => {});
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    if (uid !== '') {
      spawnSync('launchctl', ['bootout', `gui/${uid}`, file], { stdio: 'ignore' });
      spawnSync('launchctl', ['bootstrap', `gui/${uid}`, file], { stdio: 'ignore' });
    }
    return getAutostartStatus();
  }

  if (process.platform === 'linux') {
    const file = getSystemdPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const apiKeyLine = cleanApiKey ? `\nEnvironment="GATEWAY_API_KEY=${cleanApiKey.replace(/"/g, '\\"')}"` : '';
    const unit = `[Unit]
Description=CLI LLM Local Gateway
After=network.target

[Service]
ExecStart="${nodeBin}" "${serverPath}"
Environment="PATH=${pathEnv}"
Environment="GATEWAY_HOST=127.0.0.1"
Environment="PORT=${port}"${apiKeyLine}
Restart=always
RestartSec=1

[Install]
WantedBy=default.target
`;
    await fs.writeFile(file, unit, { encoding: 'utf8', mode: 0o600 });
    await fs.chmod(file, 0o600).catch(() => {});
    const reloadRes = spawnSync('systemctl', ['--user', 'daemon-reload'], { encoding: 'utf8' });
    const enableRes = spawnSync('systemctl', ['--user', 'enable', '--now', SYSTEMD_UNIT], { encoding: 'utf8' });
    if (reloadRes.status !== 0 || enableRes.status !== 0) {
      await fs.rm(file, { force: true }).catch(() => {});
      const errText = (enableRes.stderr || reloadRes.stderr || 'systemctl --user failed').trim();
      throw new Error(`Failed to enable systemd user service: ${errText}`);
    }
    return getAutostartStatus();
  }

  if (process.platform === 'win32') {
    const file = getWindowsStartupPath();
    await fs.mkdir(path.win32.dirname(file), { recursive: true });
    const escVbs = (s) => String(s || '').replace(/"/g, '""');
    const cmdLine = `"${nodeBin}" "${serverPath}"`;
    const vbs = [
      'Set sh = CreateObject("WScript.Shell")',
      'Set env = sh.Environment("PROCESS")',
      'env("GATEWAY_HOST") = "127.0.0.1"',
      `env("PORT") = "${Number(port) || 11435}"`,
      ...(cleanApiKey ? [`env("GATEWAY_API_KEY") = "${escVbs(cleanApiKey)}"`] : []),
      `sh.Run "${escVbs(cmdLine)}", 0, False`,
      '',
    ].join('\r\n');
    await fs.writeFile(file, vbs, 'utf8');
    return getAutostartStatus();
  }

  throw new Error(`Autostart is not supported on platform: ${process.platform}`);
}

export async function uninstallAutostart() {
  if (process.platform === 'darwin') {
    const file = getLaunchdPath();
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    if (uid !== '') {
      spawnSync('launchctl', ['bootout', `gui/${uid}`, file], { stdio: 'ignore' });
    }
    await fs.rm(file, { force: true });
    return getAutostartStatus();
  }

  if (process.platform === 'linux') {
    const file = getSystemdPath();
    spawnSync('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT], { stdio: 'ignore' });
    await fs.rm(file, { force: true });
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    return getAutostartStatus();
  }

  if (process.platform === 'win32') {
    const file = getWindowsStartupPath();
    await fs.rm(file, { force: true });
    return getAutostartStatus();
  }

  throw new Error(`Autostart is not supported on platform: ${process.platform}`);
}

// Persistent JSON config store for per-provider defaults, model lock, system prompt, and UI language.

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

import { normalizeGatewayConfig } from './gatewayPure.mjs';

export function createConfigStore(configPath) {
  let config = normalizeGatewayConfig({});
  if (configPath) {
    try {
      if (fsSync.existsSync(configPath)) {
        config = normalizeGatewayConfig(JSON.parse(fsSync.readFileSync(configPath, 'utf8')));
      }
    } catch {
      // Ignore corrupted config file and fall back to defaults.
    }
  }

  return {
    get() {
      return config;
    },
    async update(patch) {
      const merged = {
        lang: patch?.lang ?? config.lang,
        providers: { ...config.providers },
        fallback:
          patch?.fallback && typeof patch.fallback === 'object'
            ? { ...config.fallback, ...patch.fallback }
            : config.fallback,
        warmPool:
          patch?.warmPool && typeof patch.warmPool === 'object'
            ? { ...config.warmPool, ...patch.warmPool }
            : config.warmPool,
        network:
          patch?.network && typeof patch.network === 'object'
            ? { ...config.network, ...patch.network }
            : config.network,
        apiKey: patch?.apiKey !== undefined ? patch.apiKey : config.apiKey,
      };
      if (patch?.providers && typeof patch.providers === 'object') {
        for (const [id, val] of Object.entries(patch.providers)) {
          if (val === null) {
            delete merged.providers[id];
          } else if (val && typeof val === 'object') {
            merged.providers[id] = { ...(merged.providers[id] || {}), ...val };
          }
        }
      }
      config = normalizeGatewayConfig(merged);
      if (configPath) {
        const dir = path.dirname(configPath);
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        await fs.chmod(dir, 0o700).catch(() => {});
        await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        await fs.chmod(configPath, 0o600).catch(() => {});
      }
      return config;
    },
  };
}

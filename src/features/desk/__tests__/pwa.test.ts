import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESK_SERVICE_WORKER_SCOPE, registerDeskServiceWorker } from '../pwa';

const manifest = JSON.parse(readFileSync(join(process.cwd(), 'public/manifest.webmanifest'), 'utf8')) as {
  scope: string;
  start_url: string;
};

/** True when a path is inside a service worker scope, by the browser's prefix rule. */
const inScope = (path: string, scope: string) => path.startsWith(scope);

describe('the Desk PWA scope', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('registers the worker for /m/ only', async () => {
    vi.stubEnv('DEV', false);
    const register = vi.fn(async () => ({}) as ServiceWorkerRegistration);
    vi.stubGlobal('navigator', { serviceWorker: { register } });

    await registerDeskServiceWorker();

    expect(register).toHaveBeenCalledWith('/sw-desk.js', { scope: '/m/' });
  });

  it.each(['/map', '/map/producers', '/m'])('never controls %s', (path) => {
    expect(inScope(path, DESK_SERVICE_WORKER_SCOPE)).toBe(false);
  });

  it('starts the installed app inside the same scope', () => {
    expect(manifest.scope).toBe(DESK_SERVICE_WORKER_SCOPE);
    expect(inScope(manifest.start_url, manifest.scope)).toBe(true);
    expect(inScope('/m/desk', manifest.scope)).toBe(true);
  });
});

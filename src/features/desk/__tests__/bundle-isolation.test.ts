import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Desk must add nothing to the landing page or to the workspace until a
// Desk view opens: every file outside `src/features/desk` reaches it only
// through a dynamic `import()`, which Vite splits into its own chunk.

const SOURCE_ROOT = join(process.cwd(), 'src');
const DESK_ROOT = join(SOURCE_ROOT, 'features', 'desk');
const STATIC_DESK_IMPORT = /^\s*(?:import|export)\s[^;]*?from\s+['"][^'"]*features\/desk[^'"]*['"]/m;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return name === '__tests__' || path === DESK_ROOT ? [] : sourceFiles(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('Desk bundle isolation', () => {
  it('has no static import of the Desk outside its own folder', () => {
    const offenders = sourceFiles(SOURCE_ROOT)
      .filter((path) => STATIC_DESK_IMPORT.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SOURCE_ROOT, path));

    expect(offenders).toEqual([]);
  });

  it('loads the Desk launcher and the mobile shell lazily from the app routes', () => {
    const app = readFileSync(join(SOURCE_ROOT, 'App.tsx'), 'utf8');

    expect(app).toMatch(/lazyWithRetry\(\(\) => import\('\.\/features\/desk\/components\/MobileDeskShell'\)\)/);
    expect(app).toMatch(/import\('\.\/features\/desk\/components\/DeskLauncher'\)/);
  });
});

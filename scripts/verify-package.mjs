import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = mkdtempSync(join(tmpdir(), 'visent-package-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
try {
  const cache = ['--cache', join(directory, 'npm-cache')];
  const [tarball] = JSON.parse(execFileSync(npm, ['pack', '--json', '--pack-destination', directory, ...cache], { encoding: 'utf8' }));
  assert.ok(tarball.files.some(file => file.path === 'dist/index.d.ts'));
  assert.ok(tarball.files.every(file => /^(dist\/|README\.md$|LICENSE$|package\.json$)/.test(file.path)));
  writeFileSync(join(directory, 'package.json'), '{"private":true,"type":"module"}');
  execFileSync(npm, ['install', '--offline', '--ignore-scripts', '--no-audit', ...cache, join(directory, tarball.filename)], {
    cwd: directory,
    stdio: 'inherit',
  });
  writeFileSync(join(directory, 'index.ts'), `
import assert from 'node:assert/strict';
import { createMotionScoreProcessor, Engine, passthrough, replay } from 'visent';

const engine = new Engine({
  source: replay([{ timestamp: 25, value: 0.75 }, { timestamp: 50, value: 0 }]),
  createDetector: passthrough<number>,
  createProcessor: createMotionScoreProcessor,
});
const times: number[] = [];
engine.on('motion.started', event => times.push(event.timestamp));
engine.on('motion.ended', event => times.push(event.timestamp));
await engine.start();
assert.deepEqual(times, [25, 50]);
`, { encoding: 'utf8' });
  const input = join(directory, 'index.ts');
  const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
  execFileSync(process.execPath, [tsc, '--strict', '--target', 'es2022', '--module', 'nodenext', '--skipLibCheck',
    '--types', 'node', '--typeRoots', fileURLToPath(new URL('../node_modules/@types', import.meta.url)), input], { stdio: 'inherit' });
  execFileSync(process.execPath, [join(directory, 'index.js')], { stdio: 'inherit' });
  console.log(`Verified ${tarball.filename} from a clean consuming project.`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}

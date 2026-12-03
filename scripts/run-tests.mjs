import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const outFile = path.join(root, '.tmp-adapters.test.mjs');

try {
  await build({
    entryPoints: [path.join(root, 'tests', 'adapters.test.ts')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });

  execFileSync(process.execPath, ['--test', outFile], { stdio: 'inherit' });
} finally {
  fs.rmSync(outFile, { force: true });
}

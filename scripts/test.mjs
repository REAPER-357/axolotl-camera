// Runs the metadata scrubber and Pro mode maths tests against the Java held in patch-android.mjs. Needs a JDK.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JAVA } from './patch-android.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'axolotl-test-'));
const files = ['JpegScrubber.java', 'Mp4Scrubber.java', 'ProMath.java'].map((name) => {
  writeFileSync(join(dir, name), JAVA[name]);
  return join(dir, name);
});
const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit' }).status ?? 1;
let status = run('javac', ['-encoding', 'utf8', '-d', dir, ...files, join(root, 'tests', 'ScrubberTest.java')]);
if (status === 0) status = run('java', ['-cp', dir, 'ScrubberTest']);
if (status === 0) status = run('javac', ['-encoding', 'utf8', '-cp', dir, '-d', dir, join(root, 'tests', 'ProMathTest.java')]);
if (status === 0) status = run('java', ['-cp', dir, 'ProMathTest']);
rmSync(dir, { recursive: true, force: true });
process.exit(status);

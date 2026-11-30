// Compiles Tailwind from src/input.css into www/css/app.css.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = createRequire(import.meta.url).resolve('tailwindcss/lib/cli.js');
mkdirSync(resolve(root, 'www/css'), { recursive: true });
const run = spawnSync(process.execPath, [cli, '-c', 'tailwind.config.js', '-i', 'src/input.css', '-o', 'www/css/app.css', '--minify'], { cwd: root, stdio: 'inherit' });
process.exit(run.status ?? 1);

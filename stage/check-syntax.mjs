#!/usr/bin/env node
/** Deterministic syntax gate for the Stage JS and Python sources. */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const jsFiles = readdirSync(here).filter((name) => name.endsWith('.mjs')).sort();
for (const name of jsFiles) {
  execFileSync(process.execPath, ['--check', join(here, name)], { stdio: 'inherit' });
}

const pyFiles = readdirSync(here).filter((name) => name.endsWith('.py')).sort();
const pluginFiles = ['__init__.py', 'refuse_default_worker.py'].map((name) => join(here, '..', name));
const python = process.env.HERMES_STAGE_PY || 'python3';
execFileSync(python, ['-m', 'py_compile', ...pyFiles.map((name) => join(here, name)), ...pluginFiles], {
  stdio: 'inherit',
});

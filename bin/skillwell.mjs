#!/usr/bin/env node
// In a checkout (src/ present, tsx installed) run the TypeScript directly, so edits apply at once.
// An installed package ships only dist/.
import { existsSync } from 'node:fs';

const src = new URL('../src/cli.ts', import.meta.url);
let dev = false;
if (existsSync(src)) {
  try {
    const { register } = await import('tsx/esm/api');
    register();
    dev = true;
  } catch {
    // tsx isn't installed: fall back to the build.
  }
}
await import(dev ? src.href : '../dist/cli.js');

#!/usr/bin/env node
// Runs the TypeScript CLI with tsx resolved from skillwell's own install, so it works from any folder.
import { register } from 'tsx/esm/api';

register();
await import('../src/cli.ts');

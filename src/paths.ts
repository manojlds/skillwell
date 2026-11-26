import os from 'node:os';
import path from 'node:path';

/** The library root: `$SKILLWELL_HOME`, else `~/.skillwell`. */
export function libraryRoot(): string {
  return process.env.SKILLWELL_HOME ?? path.join(os.homedir(), '.skillwell');
}

/** The project a server or command works for: `$SKILLWELL_PROJECT`, else the current folder. */
export function projectRoot(): string {
  return path.resolve(process.env.SKILLWELL_PROJECT ?? process.cwd());
}

export const LIBRARY_CONFIG = 'skillwell.yaml';
export const LIBRARY_LOCK = 'skillwell.lock.json';
export const OWN_DIR = 'skills';
export const PACKS_DIR = 'packs';
export const PROJECT_DIR = '.skillwell';
export const PROJECT_CONFIG = 'config.yaml';
export const PROJECT_LEARNED = 'learned.yaml';

/** Pack name for the library's own skills. */
export const OWN_PACK = 'own';
/** The router skill's name; no pack may use it. */
export const ROUTER_NAME = 'skillwell';

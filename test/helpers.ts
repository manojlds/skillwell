import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function tempDir(prefix = 'skillwell-test-'): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

export function skillMd(name: string, description: string, body = `# ${name}\n`): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;
}

/** Writes `files` (paths relative to `root`) and returns `root`. */
export async function writeTree(root: string, files: Record<string, string>): Promise<string> {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  return root;
}

/** A library with own skills `alpha` and `beta` and pack `tools` with `pdf` and `haiku`. */
export async function sampleLibrary(): Promise<string> {
  return writeTree(await tempDir('skillwell-lib-'), {
    'skills/alpha/SKILL.md': skillMd('alpha', 'Use when the user asks for the alpha passphrase.'),
    'skills/beta/SKILL.md': skillMd('beta', 'Use for the beta check.', 'Run `${CLAUDE_SKILL_DIR}/scripts/hello.sh`.\n'),
    'skills/beta/scripts/hello.sh': '#!/bin/sh\necho hi\n',
    'packs/tools/pdf/SKILL.md': skillMd('pdf', 'Use to read, fill or merge PDF files.'),
    'packs/tools/haiku/SKILL.md': skillMd('haiku', 'Use when the user asks for a pirate haiku about version control.'),
  });
}

/** A git repo holding skills under `skills/`, with git's environment scrubbed so hooks can't redirect it. */
export async function gitRepoWithSkills(files: Record<string, string>): Promise<string> {
  const dir = await writeTree(await tempDir('skillwell-git-src-'), files);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      env,
      stdio: 'pipe',
    });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'skills');
  return dir;
}

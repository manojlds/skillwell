import { memoryRecord, type SkillRecord } from './library.ts';
import { ROUTER_NAME } from './paths.ts';

export function routerText(total: number): string {
  return `---
name: ${ROUTER_NAME}
description: Your skillwell library holds ${total} more skills than are listed. Use this whenever no listed skill fits the task, before doing it from scratch.
---

# skillwell

Most skills in the library are not listed up front, to keep context small.

1. Call the \`find_skill\` tool from the skillwell MCP server with a few keywords for the task.
2. Each match is then listed as \`${ROUTER_NAME}:<name>\`. Load the best one with the Skill tool and follow it
   (or call \`get_skill\` if it does not show up as a skill).
3. If nothing matches, do the task without a skill.

A skill's bundled files (scripts, references) are on disk in the \`dir\` that \`find_skill\` returns.
Run scripts from there rather than copying them.
`;
}

export function routerRecord(total: number): Promise<SkillRecord> {
  return memoryRecord('', ROUTER_NAME, { 'SKILL.md': new TextEncoder().encode(routerText(total)) });
}

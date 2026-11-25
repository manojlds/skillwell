# Spike results (2026-11-25)

Setup: Claude Code 2.1.332 (Opus 5.5, auto mode, interactive in tmux), skillwell spike
server over stdio from `.mcp.json`, TypeScript MCP SDK v2 (`@modelcontextprotocol/server`
2.4.0, which ships the skills extension as `@modelcontextprotocol/server/ext/skills`).
Every request the host sent was logged to `spike/requests.jsonl`.

## 0. The server must speak 2026-07-28

Claude Code opens with `server/discover` (protocol 2026-07-28) and falls back to
`initialize` (2025-11-25). A server wired with `new StdioServerTransport()` + `connect()`
answered `server/discover` with "Method not found", Claude Code fell back to the 2025
handshake, and **never called `skills/list`**: no skills appeared. Serving through
`serveStdio(factory)` answers `server/discover` with
`extensions: { "io.modelcontextprotocol/skills": {} }`, and Claude Code then calls
`subscriptions/listen`, `skills/list`, `resources/list`, `tools/list`.

## 1. Listed skills cost context up front

`/skills` shows `skillwell:alpha` (mcp, ~30 tokens) and `skillwell:beta` (mcp, ~40 tokens)
next to local skills, and `/context` counts them in the same "Skills" budget. A listed MCP
skill costs the same as a local one. Serving a big library through `skills/list` does not
save context.

## 2. Unlisted skills load, but as documents

Prompt: "Write a pirate haiku about version control. Look in the skillwell library for a
skill for it first and follow that skill."

Host calls: `tools/call find_skill {"query":"pirate haiku"}` → `resources/read
skill://gamma/SKILL.md`. The model followed the skill (ended with `gamma-ok`).
Claude Code did **not** call `skills/get`: the unlisted skill was read with the generic
`readMcpResource` tool, not loaded through the Skill tool. So it gets no host digest
check, no skill approval and no `/skills` entry. Not tested: whether the Skill tool can
load an unlisted skill by name.

## 3. Bundled scripts are not materialised

"Run the skillwell beta check." → `Skill(skillwell:beta)` loaded (allowed by auto mode),
then `resources/read` of `scripts/hello.sh` and `reference.md`. `${CLAUDE_SKILL_DIR}` was
empty. The model wrote the script into its scratchpad itself and ran it there. Scripts
work only because the model copies them; nothing on disk belongs to the skill.

## 4. Changes are caught on load

Edited beta's `SKILL.md` (body and description) mid-session, no notification sent.
Loading `skillwell:beta` again failed once with: "The skill "beta" from MCP server
"skillwell" was not loaded, because the server has changed it since it was listed. Its
entry has been refreshed; invoke it again to load the current version." Host calls:
`resources/read` → `skills/get` → `resources/read`. The retry loaded version 2. Approval
prompts were not observed because the session ran in auto mode.

## What this means for skillwell

- **Context saving needs a router, same as before.** List a small set (a router skill and
  the active profile); everything else goes through `find_skill`. Unlisted skills arrive
  as plain resource reads.
- **Worth testing next: promotion.** `find_skill` adds its hit to the listed set and sends
  `resources/list_changed` (Claude Code subscribes to it). If the host picks the change up
  mid-session, the next load goes through the Skill tool with digest checks and approval.
- **Scripts need help.** A local stdio server knows where the library lives, so
  `find_skill` (or a `skill_path` tool) can return the on-disk folder and scripts run in
  place. A remote server would need a `materialize` step.
- **Updates and integrity are free.** Digests catch edits; the host refreshes by itself.
- **Serve 2026-07-28** (`serveStdio`), or no client will see the skills.

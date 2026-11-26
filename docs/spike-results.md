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
- **Promotion closes the gap** (section 5): `find_skill` lists its hit and sends
  `resources/list_changed`, and the next load goes through the Skill tool.
- **Scripts need help.** A local stdio server knows where the library lives, so
  `find_skill` (or a `skill_path` tool) can return the on-disk folder and scripts run in
  place. A remote server would need a `materialize` step.
- **Updates and integrity are free.** Digests catch edits; the host refreshes by itself.
- **Serve 2026-07-28** (`serveStdio`), or no client will see the skills.

## 5. Promotion works

`find_skill` now adds each unlisted hit to the listed set and sends
`notifications/resources/list_changed` (`mcp.sendResourceListChanged()`); its result ends
with "Matches are now listed as skillwell skills (skillwell:<name>). Load one with the
Skill tool." `SKILLWELL_PROMOTE=0` turns this off.

Same pirate-haiku prompt, fresh session. Host calls, all within two seconds:
`tools/call find_skill` → (promote gamma) → `resources/list`, `resources/templates/list`,
`skills/list` → `resources/read skill://gamma/SKILL.md`. The UI showed "1 skill available",
then `Skill(skillwell:gamma)` "Loaded skill", "Allowed by auto mode". `/skills` then
listed `skillwell:gamma` (mcp, ~30 tokens) beside alpha and beta.

So a found skill becomes a real skill mid-session: Skill tool, host digest check,
approval, `/skills` entry. It costs context only from the moment it is found.

## Design this settles

- `skills/list` serves a small set: the router skill, the active profile, and whatever
  this session has found. Everything else is one `find_skill` away.
- Promotion is per connection (one stdio server per session). Whether promoted skills stay
  promoted across sessions is a design choice (session-only vs. "learned" per project).

## 6. Unprompted discovery with the real server (2026-11-26)

Library: 24 skills (4 imported from `~/.claude/skills` / `~/.agents/skills`, 20 from
`anthropics/skills`), nothing pinned, so only the router is listed. Prompts never mention
skillwell.

- "Write a short 3P update for my team: …" → `find_skill` → `Skill(skillwell:internal-comms)`,
  then a resource read of its `examples/3p-updates.md`; the reply followed the 3P format.
- "What colours and fonts should I use so a slide looks on-brand for Anthropic?" →
  `find_skill` → `Skill(skillwell:brand-guidelines)`; the reply used its palette and fonts.

The router description plus the server instructions are enough for the model to search first.

Problem found: `find_skill` promoted every hit (8), so two searches listed 10 skills
(~1.7k tokens), several irrelevant. Now only the best `promoteTop` (default 2) hits scoring
at least half the best are listed; the rest are returned with `"listed": false` and load
with `get_skill`. Rerun of the 3P prompt: only `skillwell:internal-comms` (~120 tokens) and
the router (~50) listed.

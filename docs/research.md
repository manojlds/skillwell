# Research (2026-11-25)

## Problems to solve

1. Too many skills: every natively installed skill sits in the always-on skill list.
2. Many sources (own dirs, `npx skills`, git), each with its own update story.
3. Claude Code reads `~/.claude/skills`, OpenCode reads `~/.agents/skills`: drift.
4. No view of what is installed, trusted, or changed.

## MCP Skills extension (SEP-2640, Final, merged 2026-09-13)

- Server declares `resources` and
  `extensions["io.modelcontextprotocol/skills"] = { directoryRead?: boolean }`.
- `skills/list` (cursor-paginated): entries `{ uri, frontmatter, resources }`, where
  `resources` is `[{ uri, digest, size }]` or `"dynamic"`; result has `ttlMs`, `cacheScope`.
  A partial or empty listing is allowed and must not be read as "no skills".
- `skills/get { uri }`: must answer for every skill the server serves, listed or not.
  Unknown URI: `-32602`.
- Supporting files via standard `resources/read`; optional `resources/directory/read`.
- URI: `skill://<skill-path>/<file-path>`, last skill-path segment equals frontmatter `name`.
- Digests `sha256:<hex>`. Host approval binds to the manifest; any changed, added or
  removed file revokes it.
- Limits: servers SHOULD stay under 512 files / 16 MiB per skill.
- No skill-specific `list_changed` notification found in the text read.

## Claude Code support (public beta, 2026-11-24)

- Requires v2.1.331+, a direct Anthropic connection, interactive terminal/JetBrains or
  local Desktop sessions. VS Code "rolling out".
- Not supported: `claude -p`, cloud sessions, Agent SDK, GitHub Actions, remote-control
  server mode, custom `ANTHROPIC_BASE_URL`, `apiKeyHelper`, `ANTHROPIC_AUTH_TOKEN`.
- Naming: `<server>:<skill>` (e.g. `/docs:pdf`). "Each server shows up to 100 skills."
- Ignored frontmatter: `allowed-tools`, `disallowed-tools`, `hooks`, `model`, `effort`,
  `context`, `agent`, `background`, `shell`, `paths`, `metadata`. `!` commands don't run,
  `@` references aren't attached, `${CLAUDE_PROJECT_DIR}`/`${CLAUDE_SESSION_ID}` not
  substituted.
- Approval: prompt in manual/acceptEdits; classifier in auto mode; "Allow this version"
  holds until the server changes the skill's files. Rules: `Skill(mcp__docs__*)`,
  `Skill(docs:pdf)`; deny `ReadMcpResourceTool` to block resource reads.

## Fit

| Problem | skills over MCP |
|---|---|
| Cross-agent sync | Solved: one server for every client; a remote server is a team registry |
| Lock / tree hash / modified | Native: per-file digests, approval revoked on change |
| Update without reinstall | Native |
| Frontmatter features | Lost: `allowed-tools`, hooks, `context: fork` etc. are ignored |
| Context crowding | Unknown: listing behaviour undocumented; 100-skill cap per server |

## Unknowns (not documented anywhere read)

- Are all listed skill descriptions put in the model's context up front?
- Will Claude Code load a skill that is not in `skills/list` (via `skills/get` or a resource read)?
- Are bundled scripts materialised on disk so they can run? Does `${CLAUDE_SKILL_DIR}` work?
- Does Claude Code refresh skills mid-session when the server changes them?
- Real client support beyond Claude Code (secondary sources: VS Code Copilot beta,
  opencode behind an `mcp_skills` flag, Goose and Kilo Code planned).

## Sources

- https://modelcontextprotocol.io/seps/2640-skills-extension
- https://modelcontextprotocol.io/extensions/skills/overview
- https://modelcontextprotocol.io/community/working-groups/skills-over-mcp
- https://code.claude.com/docs/en/mcp
- https://code.claude.com/docs/en/skills

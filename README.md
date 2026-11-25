# skillwell

One well of agent skills, served over MCP to every agent you use.

skillwell is an experiment: one skill library, many sources, pinned and trusted, shared
across agents, built on the MCP Skills extension (SEP-2640, `io.modelcontextprotocol/skills`).

Status: spike done. See [docs/spike-results.md](docs/spike-results.md), plus
[docs/research.md](docs/research.md) and [docs/spike-plan.md](docs/spike-plan.md).

## Spike

```bash
npm install
npm run smoke      # drives the server with the SDK's SkillsClient
npm run typecheck
```

`.mcp.json` registers the spike server for Claude Code sessions started in this folder.
`SKILLWELL_HIDDEN` (default `gamma`) names skills left out of `skills/list`;
`SKILLWELL_DUMMIES=N` adds N listed placeholder skills. Requests are logged to
`spike/requests.jsonl`.

## The idea

- A skillwell server holds the library: your own skills plus packs fetched from local
  paths, git, or `npx skills`, with a manifest and a lockfile.
- It serves them over MCP with `skills/list` and `skills/get`. Supporting files are
  `skill://<skill-path>/<file>` resources with sha256 digests.
- Any client that supports the extension (Claude Code ≥ v2.1.331, beta) sees the skills as
  `<server>:<skill>`. Clients without it get plain tools (`find_skill`, `get_skill`) as a
  fallback.
- To keep the context small, the server lists only a router skill and the active profile.
  Other skills are found with `find_skill` and loaded by URI. Whether Claude Code loads an
  unlisted skill this way was the spike's first question: it does, as a plain resource
  read (see spike results).

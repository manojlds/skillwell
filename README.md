# skillwell

One well of agent skills, served over MCP to every agent you use.

Keep every skill you use in one library: your own and packs from git or local folders,
locked to a commit and a tree hash. skillwell serves them through the MCP Skills extension
(SEP-2640, `io.modelcontextprotocol/skills`). Only a few skills are listed up front, so a
large library costs almost no context; the agent finds the rest with `find_skill`, and
each match becomes a real skill for the rest of the session.

Works today with Claude Code ≥ v2.1.331 in interactive sessions (MCP skills are a public
beta; not in `claude -p`, cloud sessions or the Agent SDK).

## Install

Once it's on npm (not published yet):

```bash
npx skillwell init
claude mcp add -s user skillwell -- npx -y skillwell serve
```

From a checkout:

```bash
git clone https://github.com/manojlds/skillwell.git && cd skillwell && npm install
npm link                      # puts `skillwell` on your PATH
skillwell init
claude mcp add -s user skillwell -- skillwell serve
```

In a checkout, `bin/skillwell.mjs` runs `src/` through tsx, so edits apply at once. The published
package ships only the compiled `dist/` (`npm run build`, which `npm pack` and `npm publish` run
first) and needs Node 22 or later.

## Move your existing skills in

```bash
skillwell import --dry-run     # what it would take from ~/.claude/skills and ~/.agents/skills
skillwell import               # copy them in as own/<name>
skillwell import --move        # copy, then move the originals out so agents stop listing them natively
skillwell import --undo ~/.skillwell/.imported/<time>   # put them back
```

Links are followed (a skill reached twice is imported once), and app-managed folders such as
`~/.claude/skills/synced` are left alone.

## Use

```bash
skillwell add anthropics/skills          # GitHub owner/repo
skillwell add https://host/x.git --ref v2 --path skills --as team
skillwell add ~/my-skills --as mine      # a local folder (copied; `update` copies again)
skillwell add anthropics/skills@pdf      # one skill (also --skill, repeatable)
skillwell add anthropics/skills/skills/pdf
skillwell add https://github.com/anthropics/skills/tree/main/skills/pdf
skillwell add https://skills.sh/anthropics/skills/pdf
# your own skills: ~/.skillwell/skills/<name>/SKILL.md (pack "own")

skillwell list                           # every skill, with [pinned] / [disabled]
skillwell find merge pdf                 # what find_skill would return
skillwell update [pack]                  # fetch again, refresh the lock
skillwell doctor                         # packs vs lock, skills that can't be served
```

## What gets listed

`skills/list` serves, per project (the folder the server starts in, or `$SKILLWELL_PROJECT`):

| Tier | Listed when | Managed with |
|---|---|---|
| Router (`skillwell:skillwell`) | always | built in |
| Pinned | always, in this project | `skillwell pin/unpin <pack/skill>` |
| Learned | remembered from earlier sessions, most recently used first, up to `learnedCap` (20) | `skillwell learned`, `skillwell forget <id>/--all` |
| Found this session | the best `find_skill` matches (`promoteTop`, default 2) | automatic |

Everything else is search-only: `skills/get` and resource reads still answer for it.

**Search** ranks with BM25F over each skill's name, description and the start of its SKILL.md
(name counts most), with light stemming and stopwords. Sentences in a description that disclaim
a use ("Do NOT use for PDFs") are left out of the index. Only matches scoring at least two-thirds
of the best are listed; the rest come back from `find_skill` for `get_skill`.

**Profiles** are named sets of skills in the library that a project can switch on together.
A profile's skills are listed like pins in every project that uses it:

```bash
skillwell profile set web agent-browser/agent-browser skills/webapp-testing skills/frontend-design
skillwell profile use web               # this project lists those three up front
skillwell profile                        # show profiles and which this project uses
skillwell profile drop web
```

**Promotion** decides whether found skills are remembered:

```bash
skillwell promotion session            # this project: found skills last for the session (default)
skillwell promotion remember           # this project: remember them in .skillwell/learned.yaml
skillwell promotion remember --global  # library default
```

Commit `.skillwell/` to share pins and learned skills with your team, or gitignore it.

## How it serves skills

- Skill URIs are `skill://<pack>/<skill>/<file>`; Claude Code shows them as `skillwell:<skill>`.
- `${CLAUDE_SKILL_DIR}` in a skill's markdown is filled in with its folder on disk (MCP hosts
  leave it empty), and `find_skill` returns that folder, so bundled scripts run in place.
- Published skills that break the spec are served fixed, with a note in `doctor`: `name`
  set to the folder name, `description` cut to 1024 characters.
- Every file carries a sha256 digest; Claude Code refreshes a skill whose files changed.
- Clients without MCP skills (`claude -p`, the Agent SDK, other agents with MCP tools) use the
  tools instead: `find_skill` to search, `get_skill` to load the instructions and folder. The
  server's MCP instructions tell the model to search before a task a skill might cover.

## Layout

```
~/.skillwell/                   ($SKILLWELL_HOME)
  skillwell.yaml                promotion, learnedCap, promoteTop, packs, disabled
  skillwell.lock.json           commit + tree hash per pack
  skills/<name>/                your own skills
  packs/<pack>/<skill>/         fetched packs
<project>/.skillwell/
  config.yaml                   promotion, learnedCap, pinned
  learned.yaml                  remembered skills and when each was last used
```

## Develop

```bash
npm test && npm run typecheck
```

The research and the Claude Code experiments behind the design are in
[docs/research.md](docs/research.md) and [docs/spike-results.md](docs/spike-results.md);
the throwaway spike server is in `spike/` (`npm run spike:smoke`).

## Releasing

Releases are published from GitHub Actions only, never from a laptop.

1. Actions → **Release** → *Run workflow* on `main`, choosing a bump (`patch`, `minor`, `major`,
   a `pre*` bump for an `rc` published under the `next` tag, or `none` to publish the version
   already in `package.json`).
2. It runs the checks, bumps the version, publishes to npm, pushes the `release x.y.z` commit
   and `vx.y.z` tag, and creates a GitHub release with generated notes.

npm authenticates through [trusted publishing](https://docs.npmjs.com/trusted-publishers)
(OIDC; provenance is attached automatically), configured on npmjs.com for this repo and
`release.yml`. CI (`ci.yml`) runs typecheck, tests, build and an install of the packed tarball
on Node 22 and 24 for every push and pull request.

## License

Apache-2.0. See [LICENSE](LICENSE).

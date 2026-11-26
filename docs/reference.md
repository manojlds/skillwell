# skillwell reference

## Commands

```
skillwell init                         create the library
skillwell serve                        run the MCP server on stdio (what .mcp.json runs)

skillwell add <source> [--as name] [--ref r] [--path sub] [--skill s]...
skillwell update [pack]                fetch packs again and refresh the lock
skillwell remove <pack>
skillwell import [dir...] [--move] [--dry-run]
skillwell import --undo <backup>

skillwell list [--pack p]              every skill, tagged [pinned] / [profile x] / [disabled]
skillwell find <query>                 what find_skill would return
skillwell disable|enable <pack|pack/skill>

skillwell pin|unpin <pack/skill>       always list a skill in this project
skillwell profile                      profiles, and which this project uses
skillwell profile set <name> <pack/skill>...
skillwell profile add|rm <name> <pack/skill>...
skillwell profile delete <name>
skillwell profile use|drop <name>

skillwell learned                      skills this project remembers, and which are listed
skillwell forget <pack/skill|--all>
skillwell promotion <session|remember> [--global]

skillwell doctor                       packs vs lock, unservable skills, missing pins and profiles
```

The library is `$SKILLWELL_HOME` or `~/.skillwell`. The project is `$SKILLWELL_PROJECT` or the
folder the command (or the server) starts in.

## Sources

| Form | Example |
|---|---|
| GitHub repo | `anthropics/skills`, `https://github.com/anthropics/skills` |
| Folder in a repo | `anthropics/skills/skills/pdf` |
| One skill by name | `anthropics/skills@pdf`, or `--skill pdf` (repeatable) |
| Browser link to a folder | `https://github.com/anthropics/skills/tree/main/skills/pdf` |
| skills.sh link | `https://skills.sh/anthropics/skills/pdf` |
| Any git URL | `git@host:team/skills.git --ref v2 --path skills` |
| Local folder | `~/my-skills` (copied; `update` copies again) |

A skill filter matches the skill's folder name or its frontmatter `name`, and is kept in the
config so `update` honours it. Each pack is staged in a temporary folder and swapped in whole.

## What gets listed

`skills/list` serves, per project:

| Tier | Listed when | Managed with |
|---|---|---|
| Router (`skillwell:skillwell`) | always | built in |
| Pinned | always, in this project | `pin` / `unpin` |
| Profiles | always, in projects that use them | `profile use` / `profile drop` |
| Learned | remembered from earlier sessions, most recently used first, up to `learnedCap` (20) | `learned`, `forget` |
| Found this session | the best `find_skill` matches (`promoteTop`, default 2) | automatic |

Everything else is search-only: `skills/get`, resource reads and `get_skill` still answer for it.

**Promotion** decides whether found skills are remembered: `session` (the default) keeps them
for the session, `remember` writes them to `<project>/.skillwell/learned.yaml`. Commit
`.skillwell/` to share pins, profiles in use and learned skills with your team, or gitignore it.

## Search

`find_skill` ranks with BM25F over each skill's name, description and the first 8 KB of its
SKILL.md, weighted 4 : 2 : 1, plus a bonus when a query word is in the skill's name. Words are
lowercased, lightly stemmed ("merging" meets "merge") and common words dropped. Sentences in a
description that disclaim a use ("Do NOT use for PDFs") are not indexed. Only matches scoring
at least two-thirds of the best are listed; the rest come back for `get_skill`.

## How skills are served

- Skills go out through the MCP Skills extension (`io.modelcontextprotocol/skills`). URIs are
  `skill://<pack>/<skill>/<file>`; Claude Code shows them as `skillwell:<skill>`.
- `${CLAUDE_SKILL_DIR}` in a skill's markdown is filled in with its folder on disk (MCP hosts
  leave it empty), and `find_skill` returns that folder, so bundled scripts run in place.
- Published skills that break the spec are served fixed, with a note in `doctor`: `name` set
  to the folder name, `description` cut to 1024 characters.
- Every file carries a sha256 digest; Claude Code refreshes a skill whose files changed.
- Clients without MCP skills use the tools: `find_skill` to search, `get_skill` to load the
  instructions, the folder and the file list. The server's MCP instructions tell the model to
  search before a task a skill might cover.

## Layout

```
~/.skillwell/                   ($SKILLWELL_HOME)
  skillwell.yaml                promotion, learnedCap, promoteTop, packs, disabled, profiles
  skillwell.lock.json           commit + tree hash per pack
  skills/<name>/                your own skills (pack "own")
  packs/<pack>/<skill>/         fetched packs
  .imported/<time>/             originals moved by `import --move`
<project>/.skillwell/
  config.yaml                   promotion, learnedCap, pinned, profiles
  learned.yaml                  remembered skills and when each was last used
```

# Spike plan

Goal: answer the unknowns in research.md before designing the library.

Build a minimal stdio MCP server (TypeScript, official MCP SDK) that declares the skills
extension and serves three skills:

- `alpha`: listed, SKILL.md only.
- `beta`: listed, with `scripts/hello.sh` and a `reference.md` it links to.
- `gamma`: NOT listed, but answered by `skills/get`.

Plus one tool, `find_skill(query)`, that returns `gamma`'s URI.

Register it in Claude Code (`claude mcp add skillwell -- node dist/server.js`) and check:

1. Context: ask the model to list the skills it can see without loading any; check
   `/context` for skill description tokens. Repeat with 100 dummy listed skills.
2. Unlisted load: ask for a task only `gamma` covers; see whether it loads via
   `find_skill` + `skills/get` or a resource read.
3. Scripts: ask it to run `beta`'s script. Where does the file come from? Does
   `${CLAUDE_SKILL_DIR}` expand?
4. Change mid-session: edit `beta`'s SKILL.md while the session runs; does it re-prompt
   for approval and pick up the new text?

Outcome: if 1 and 2 go well, skillwell can keep a large library out of the context. If not, it is
still a cross-agent / team skill registry, but not a context saver.

// Drives the server as a host would: list, get an unlisted skill, read a supporting file, call find_skill.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';

const here = path.dirname(fileURLToPath(import.meta.url));
const client = new Client({ name: 'skillwell-smoke', version: '0.0.0' });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', path.join(here, 'server.ts')] }),
);
const skills = new SkillsClient(client);
console.log('extension supported:', skills.supported);
const listing = await skills.list();
console.log('listed:', listing.skills.map((s) => s.uri));
const gamma = await skills.get('skill://gamma/SKILL.md');
console.log('unlisted gamma via get:', gamma.skill.uri);
const beta = listing.skills.find((s) => s.uri.includes('beta'))!;
const ref = await skills.read(beta, 'reference.md');
console.log('beta reference.md:', JSON.stringify(ref).slice(0, 160));
const found = await client.callTool({ name: 'find_skill', arguments: { query: 'pirate haiku' } });
console.log('find_skill:', JSON.stringify(found.content).slice(0, 200));
await client.close();

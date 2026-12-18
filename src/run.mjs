// Shared CLI and MCP server. Each exporter is an adapter object:
// {
//   platform: 'heroku', title: 'Heroku', tool: 'heroku-export', version: '0.1.0',
//   auth: 'how to get a token (one or two lines)',
//   listProjects(): Promise<[{ id, name, workspace? }]>,
//   inventory(projectId, { environment, showValues }): Promise<Inventory>   (FORMAT.md)
//   terraform?(inventory, { showValues }): TerraformDescription              (src/terraform.mjs)
//   extraFiles?(inventory, { showValues }): Record<path, content>            (e.g. fly.toml)
//   projectNoun?: 'app' | 'site' | ...,  composeEnvironments?: ['production']
// }
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { toMarkdown } from './markdown.mjs';
import { toCompose, slug } from './compose.mjs';
import { toTerraform, terraformHowTo } from './terraform.mjs';

export const FORMAT = 'moveinfra.inventory/v1';

/** Everything an export produces, as path -> content. */
export async function exportFiles(adapter, projectId, { environment, showValues = false, terraform = true, extra = true } = {}) {
  const inv = await adapter.inventory(projectId, { environment, showValues });
  inv.format = FORMAT;
  inv.source = { platform: adapter.platform, title: adapter.title, noun: adapter.projectNoun || 'project', tool: adapter.tool, toolVersion: adapter.version, ...(inv.source || {}) };
  const files = {};
  let tf = null;
  if (terraform && adapter.terraform) {
    tf = adapter.terraform(inv, { showValues });
    Object.assign(files, toTerraform(tf, { showValues, header: `${adapter.title} project "${inv.project.name}", exported by ${adapter.tool} ${adapter.version} on ${inv.exportedAt.slice(0, 10)}.` }));
    inv.terraform = terraformHowTo(tf);
  }
  if (extra && adapter.extraFiles) Object.assign(files, adapter.extraFiles(inv, { showValues }));
  // adapter.composeEnvironments: names to draft compose for (e.g. ['production'] where preview/dev
  // environments are copies of the same app). Default: every environment.
  const wanted = adapter.composeEnvironments;
  const envs = inv.environments.map((e) => e.name).filter((n) => !wanted || wanted.includes(n));
  for (const e of envs) {
    const { compose, envExample } = toCompose(inv, e);
    const suffix = envs.length > 1 ? `.${slug(e)}` : '';
    files[`docker-compose${suffix}.yml`] = compose;
    files[`.env.example${suffix}`] = envExample;
  }
  files['inventory.md'] = toMarkdown(inv);
  delete inv.terraform;
  files['inventory.json'] = JSON.stringify(inv, null, 2) + '\n';
  return { inv, files };
}

export async function runCli(adapter, argv = process.argv.slice(2)) {
  const noun = adapter.projectNoun || 'project';
  const HELP = `${adapter.tool} ${adapter.version}: read-only export of a ${adapter.title} ${noun}

Usage:
  ${adapter.tool} projects
  ${adapter.tool} export <${noun}Id> [--env <name>] [--out <dir>] [--show-values] [--no-terraform]
  ${adapter.tool} show <${noun}Id> [--env <name>] [--json]
  ${adapter.tool} mcp            start the MCP server on stdio

Auth: ${adapter.auth}

Writes inventory.md, inventory.json, docker-compose.yml, .env.example${adapter.terraform ? ', terraform/ (the ' + noun + ' as Terraform with import blocks)' : ''}${adapter.extraFilesHelp ? ', ' + adapter.extraFilesHelp : ''}.
--show-values  put real secret values into the files. Off by default: names, references and plain
               settings (ports, modes, paths) are kept, everything else becomes ••••.`;
  const flag = (n) => argv.includes(n);
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--env', '--out'].includes(argv[i - 1])));
  const [cmd, projectId] = positional;
  try {
    if (flag('--version') || flag('-v') || cmd === 'version') console.log(adapter.version);
    else if (!cmd || flag('--help') || flag('-h')) console.log(HELP);
    else if (cmd === 'mcp') await runMcp(adapter);
    else if (cmd === 'projects') {
      const ps = await adapter.listProjects();
      if (!ps.length) console.log(`No ${noun}s visible to this token.`);
      for (const p of ps) console.log(`${p.id}  ${p.name}${p.workspace ? `  (${p.workspace})` : ''}`);
    } else if (cmd === 'show') {
      const { inv, files } = await exportFiles(adapter, projectId, { environment: opt('--env'), terraform: false, extra: false });
      console.log(flag('--json') ? JSON.stringify(inv, null, 2) : files['inventory.md']);
    } else if (cmd === 'export') {
      const showValues = flag('--show-values');
      const { inv, files } = await exportFiles(adapter, projectId, { environment: opt('--env'), showValues, terraform: !flag('--no-terraform') });
      const out = opt('--out') || `./${adapter.tool}-${slug(inv.project.name)}`;
      for (const [p, c] of Object.entries(files)) {
        mkdirSync(dirname(join(out, p)), { recursive: true });
        writeFileSync(join(out, p), c, /tfvars$|\.env/.test(p) ? { mode: 0o600 } : undefined);
      }
      console.log(`Wrote ${out}/: ${Object.keys(files).sort().join(', ')}`);
      if (showValues) console.log('Warning: the files contain real secrets. Do not commit them.');
    } else {
      console.error(`Unknown command "${cmd}".\n\n${HELP}`);
      process.exitCode = 2;
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}

export async function runMcp(adapter) {
  const [{ McpServer }, { StdioServerTransport }, { z }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'), import('@modelcontextprotocol/sdk/server/stdio.js'), import('zod'),
  ]);
  const p = adapter.platform.replace(/[^a-z0-9]+/g, '_');
  const noun = adapter.projectNoun || 'project';
  const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
  const server = new McpServer({ name: adapter.tool, version: adapter.version });
  const idArg = { projectId: z.string().optional().describe(`${noun} id or name, from ${p}_projects`), environment: z.string().optional() };
  server.registerTool(`${p}_projects`, { description: `List ${adapter.title} ${noun}s the token can see.`, inputSchema: {} }, async () => text(await adapter.listProjects()));
  server.registerTool(`${p}_inventory`, {
    description: `Read one ${adapter.title} ${noun}: services, databases, volumes, domains, variable names, and how to move each part. Secret values are never returned. Read-only.`,
    inputSchema: { ...idArg, format: z.enum(['markdown', 'json']).default('markdown') },
  }, async (a) => { const { inv, files } = await exportFiles(adapter, a.projectId, { environment: a.environment, terraform: false, extra: false }); return text(a.format === 'json' ? inv : files['inventory.md']); });
  server.registerTool(`${p}_compose`, {
    description: `Draft docker-compose.yml and .env.example that run the ${noun} elsewhere. A starting point for a move.`,
    inputSchema: idArg,
  }, async (a) => { const { files } = await exportFiles(adapter, a.projectId, { environment: a.environment, terraform: false, extra: false }); return text(Object.entries(files).filter(([k]) => /compose|\.env/.test(k)).map(([k, v]) => `${k}\n\n${v}`).join('\n\n')); });
  if (adapter.terraform) {
    server.registerTool(`${p}_terraform`, {
      description: `Write the ${adapter.title} ${noun} as Terraform (${adapter.title}'s own provider) with import blocks, so terraform plan can confirm it matches what runs. Secrets become sensitive variables without values.`,
      inputSchema: idArg,
    }, async (a) => { const { files } = await exportFiles(adapter, a.projectId, { environment: a.environment }); return text(Object.entries(files).filter(([k]) => k.startsWith('terraform/')).map(([k, v]) => `${k}\n\n${v}`).join('\n\n')); });
  }
  if (adapter.extraFiles) {
    server.registerTool(`${p}_config_files`, {
      description: adapter.extraFilesDescription || `Platform-native config files for the ${adapter.title} ${noun} (no secret values).`,
      inputSchema: idArg,
    }, async (a) => {
      const inv = await adapter.inventory(a.projectId, { environment: a.environment, showValues: false });
      return text(Object.entries(adapter.extraFiles(inv, { showValues: false })).map(([k, v]) => `${k}\n\n${v}`).join('\n\n'));
    });
  }
  await server.connect(new StdioServerTransport());
}

// Terraform (HCL) writer for exporters. An adapter describes what runs today as resources of the
// platform's own Terraform provider, plus import blocks, so `terraform plan` after `terraform init`
// shows what Terraform would change. "No changes" means the export captured the setup exactly.
//
// Adapter output (see FORMAT.md):
//   { provider: { name: 'heroku', source: 'heroku/heroku', version: '~> 5.4', config: {}, tokenEnv: 'HEROKU_API_KEY' },
//     resources: [ { type: 'heroku_app', name: 'web', body: {...}, importId: 'my-app', comment: '...' } ],
//     notes: [ 'what could not be expressed' ] }
// Values in body: strings, numbers, booleans, arrays, plain objects (written as maps), and the helpers
// below for references (ref), nested blocks (block), and secrets (secret).

const REF = Symbol('ref');
const BLOCK = Symbol('block');
const SECRET = Symbol('secret');
const JSONENC = Symbol('jsonencode');

/** Unquoted expression, e.g. ref('heroku_app.web.id'). */
export const ref = (expr) => ({ [REF]: expr });
/** Nested block (`name { ... }`). An array of block() values becomes repeated blocks. */
export const block = (body) => ({ [BLOCK]: body });
/** jsonencode({...}) for attributes that take a JSON string (e.g. supabase_settings). */
export const jsonencode = (obj) => ({ [JSONENC]: obj });
/** A secret value: written as var.<name> (sensitive variable), the real value only in terraform.tfvars. */
export const secret = (name, value) => ({ [SECRET]: { name, value } });

export const tfName = (s) => {
  const n = String(s).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[a-z_]/.test(n) ? n || 'r' : `r_${n}`;
};

// Terraform string: escape interpolation so ${{Svc.KEY}} and %{...} stay literal text.
export function str(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')
    .replace(/\$\{/g, () => '$${').replace(/%\{/g, () => '%%{') + '"';
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const pad = (n) => '  '.repeat(n);

function value(v, depth, secrets) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return str(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v[REF]) return v[REF];
  if (v[SECRET]) { secrets.set(v[SECRET].name, v[SECRET].value); return `var.${v[SECRET].name}`; }
  if (v[JSONENC]) return `jsonencode(${value(v[JSONENC], depth, secrets)})`;
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    const items = v.map((x) => value(x, depth + 1, secrets));
    return items.join(', ').length < 80 && !items.some((x) => x.includes('\n')) ? `[${items.join(', ')}]` : `[\n${items.map((x) => pad(depth + 1) + x).join(',\n')},\n${pad(depth)}]`;
  }
  const entries = Object.entries(v).filter(([, x]) => x !== undefined);
  if (!entries.length) return '{}';
  const r = entries.map(([k, x]) => [IDENT.test(k) ? k : str(k), value(x, depth + 1, secrets)]);
  const lines = [];
  let i = 0;
  while (i < r.length) {
    let j = i;
    while (j < r.length && !r[j][1].includes('\n')) j++;
    if (j === i) { lines.push(`${pad(depth + 1)}${r[i][0]} = ${r[i][1]}`); i++; continue; }
    const w = Math.max(...r.slice(i, j).map(([k]) => k.length));
    for (const [k, v] of r.slice(i, j)) lines.push(`${pad(depth + 1)}${k.padEnd(w)} = ${v}`);
    i = j;
  }
  return `{\n${lines.join('\n')}\n${pad(depth)}}`;
}

function body(obj, depth, secrets) {
  const out = [];
  const attrs = [];
  const blocks = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (v[BLOCK] || (Array.isArray(v) && v.length && v.every((x) => x && x[BLOCK]))) blocks.push([k, [].concat(v)]);
    else attrs.push([k, v]);
  }
  // Like terraform fmt: align '=' within runs of single-line attributes; a multi-line value ends the run.
  const rendered = attrs.map(([k, v]) => [k, value(v, depth, secrets)]);
  let i = 0;
  while (i < rendered.length) {
    let j = i;
    while (j < rendered.length && !rendered[j][1].includes('\n')) j++;
    if (j === i) { out.push(`${pad(depth)}${rendered[i][0]} = ${rendered[i][1]}`); i++; continue; }
    const w = Math.max(...rendered.slice(i, j).map(([k]) => k.length));
    for (const [k, v] of rendered.slice(i, j)) out.push(`${pad(depth)}${k.padEnd(w)} = ${v}`);
    i = j;
  }
  for (const [k, list] of blocks) {
    for (const b of list) {
      if (out.length) out.push('');
      out.push(`${pad(depth)}${k} {`, ...body(b[BLOCK], depth + 1, secrets), `${pad(depth)}}`);
    }
  }
  return out;
}

const comment = (text, depth = 0) => String(text).split('\n').map((l) => `${pad(depth)}# ${l}`.trimEnd());

/**
 * Turn an adapter's Terraform description into files.
 * @returns {Record<string,string>} path -> content, under terraform/
 */
export function toTerraform(tf, { showValues = false, header = '' } = {}) {
  const secrets = new Map();
  const p = tf.provider;
  const main = [];
  if (header) main.push(...comment(header), '');
  const seen = new Set();
  for (const r of tf.resources) {
    let name = tfName(r.name);
    while (seen.has(`${r.type}.${name}`)) name += '_2';
    seen.add(`${r.type}.${name}`);
    r._address = `${r.type}.${name}`;
    if (r.comment) main.push(...comment(r.comment));
    main.push(`resource "${r.type}" "${name}" {`, ...body(r.body, 1, secrets), '}', '');
  }
  // References between resources: adapters may use addr(resource) after names are fixed.
  const imports = tf.resources.filter((r) => r.importId !== undefined && r.importId !== null)
    .flatMap((r) => [`import {`, `  to = ${r._address}`, `  id = ${str(r.importId)}`, `}`, '']);

  const versions = [
    'terraform {',
    '  required_version = ">= 1.5" # import blocks',
    '  required_providers {',
    `    ${p.name} = {`,
    `      source  = ${str(p.source)}`,
    ...(p.version ? [`      version = ${str(p.version)}`] : []),
    '    }',
    '  }',
    '}',
    '',
    ...(p.tokenEnv ? comment(`Credentials come from the environment: export ${p.tokenEnv}=...`) : []),
    `provider "${p.name}" {`,
    ...body(p.config || {}, 1, secrets),
    '}',
    '',
  ];

  const files = {
    'terraform/versions.tf': versions.join('\n'),
    'terraform/main.tf': main.join('\n'),
  };
  if (imports.length) files['terraform/imports.tf'] = [...comment('Adopt the existing resources instead of creating new ones. Run: terraform init && terraform plan'), '', ...imports].join('\n');
  if (secrets.size) {
    const names = [...secrets.keys()].sort();
    files['terraform/variables.tf'] = names.map((n) => `variable "${n}" {\n  type      = string\n  sensitive = true\n}\n`).join('\n');
    files['terraform/terraform.tfvars.example'] = names.map((n) => `${n} = ""`).join('\n') + '\n';
    if (showValues) files['terraform/terraform.tfvars'] = names.map((n) => `${n} = ${str(secrets.get(n) ?? '')}`).join('\n') + '\n';
  }
  if (tf.notes?.length) files['terraform/NOTES.md'] = ['# What this Terraform does not cover', '', ...tf.notes.map((n) => `- ${n}`), ''].join('\n');
  return files;
}

/** Short how-to for inventory.md. */
export function terraformHowTo(tf) {
  const env = tf.provider.tokenEnv ? `export ${tf.provider.tokenEnv}=...\n` : '';
  return [
    `The \`terraform/\` folder describes this project with the \`${tf.provider.source}\` provider and imports the existing resources, so nothing is created:`,
    '',
    '```sh',
    `cd terraform\n${env}cp terraform.tfvars.example terraform.tfvars   # fill in the secret values, if there are any`,
    'terraform init && terraform plan',
    '```',
    '',
    '`No changes` means the export matches what runs today. From there the setup is code: review it, keep it in Git, or use it as the source for a move.',
  ].join('\n');
}

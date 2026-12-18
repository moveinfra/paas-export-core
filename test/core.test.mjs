import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { maskVars, classify, dbImage, toMarkdown, toCompose, toTerraform, ref, block, secret, str, HIDDEN, exportFiles } from '../index.mjs';

// masking
const m = maskVars({ PORT: '80', NODE_ENV: 'production', ADMIN: 'hunter2', API_KEY: 'x', URL: '${{db.DATABASE_URL}}', RAILWAY_X: '1', DATA: '/var/lib/data' }, false, { skip: /^RAILWAY_/ });
assert.deepEqual(m, { PORT: '80', NODE_ENV: 'production', ADMIN: HIDDEN, API_KEY: HIDDEN, URL: '${{db.DATABASE_URL}}', DATA: '/var/lib/data' });
assert.equal(classify({ image: 'ghcr.io/railwayapp-templates/postgres-ssl:16' }).image, 'postgres:16');
assert.equal(dbImage('redis', '7.2.4'), 'redis:7.2');

// HCL string escaping keeps ${{...}} literal
assert.equal(str('a ${{X.Y}} %{z} "q"\n'), '"a $${{X.Y}} %%{z} \\"q\\"\\n"');

// Terraform writer
const tf = {
  provider: { name: 'heroku', source: 'heroku/heroku', version: '~> 5.4', tokenEnv: 'HEROKU_API_KEY' },
  resources: [
    { type: 'heroku_app', name: 'shop-web', importId: 'shop-web', comment: 'The app', body: { name: 'shop-web', region: 'eu', organization: block({ name: 'acme' }), buildpacks: ['heroku/nodejs'] } },
    { type: 'heroku_config', name: 'shop-web', body: { vars: { NODE_ENV: 'production', DB: '${{postgres.DATABASE_URL}}' }, sensitive_vars: { API_KEY: secret('shop_web_api_key', 's3cr3t') } } },
    { type: 'heroku_app_config_association', name: 'shop-web', body: { app_id: ref('heroku_app.shop_web.id'), vars: ref('heroku_config.shop_web.vars') } },
  ],
  notes: ['Pipelines are not exported.'],
};
const files = toTerraform(tf);
assert.ok(files['terraform/main.tf'].includes('resource "heroku_app" "shop_web" {'));
assert.ok(files['terraform/main.tf'].includes('API_KEY = var.shop_web_api_key'));
assert.ok(files['terraform/imports.tf'].includes('to = heroku_app.shop_web'));
assert.ok(!Object.values(files).join('').includes('s3cr3t'), 'secret leaked without showValues');
assert.ok(toTerraform(tf, { showValues: true })['terraform/terraform.tfvars'].includes('s3cr3t'));
assert.ok(files['terraform/NOTES.md']);

// terraform fmt accepts the output (syntax check, no provider download needed)
let tfBin = true;
try { execFileSync('terraform', ['version'], { stdio: 'ignore' }); } catch { tfBin = false; }
if (tfBin) {
  const dir = mkdtempSync(join(tmpdir(), 'pec-'));
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  execFileSync('terraform', ['fmt', '-check', '-diff', join(dir, 'terraform')], { stdio: 'inherit' });
  console.log('terraform fmt: ok');
} else console.log('terraform not installed: fmt check skipped');

// exportFiles with a tiny adapter
const inv = {
  exportedAt: new Date().toISOString(), project: { id: 'p', name: 'Shop' }, valuesShown: false,
  environments: [{ id: 'e', name: 'production', sharedVariables: {}, buckets: [], services: [
    { id: 'w', name: 'web', kind: 'app-from-repo', source: { repo: 'acme/shop' }, build: {}, run: { replicas: 1 }, status: 'SUCCESS', domains: { platform: [{ domain: 'shop.example.app', port: 8080 }], custom: [], tcp: [] }, volumes: [], variables: { DATABASE_URL: '${{db.DATABASE_URL}}', SECRET: HIDDEN } },
    { id: 'd', name: 'db', kind: 'postgres', managed: true, suggestedImage: 'postgres:16', source: {}, build: {}, run: { replicas: 1 }, status: 'SUCCESS', domains: { platform: [], custom: [], tcp: [] }, volumes: [], variables: { DATABASE_URL: 'postgresql://u:${{POSTGRES_PASSWORD}}@${{PRIVATE_HOST}}:5432/app', POSTGRES_PASSWORD: HIDDEN } },
  ] }],
};
const adapter = { platform: 'demo', title: 'Demo', tool: 'demo-export', version: '0.0.1', auth: '-', inventory: async () => structuredClone(inv), terraform: () => tf };
const out = await exportFiles(adapter, 'p');
assert.match(out.files['inventory.md'], /# Demo project: Shop/);
assert.match(out.files['inventory.md'], /PostgreSQL database \(managed by Demo\)/);
assert.match(out.files['inventory.md'], /terraform init && terraform plan/);
assert.match(out.files['docker-compose.yml'], /DATABASE_URL: postgresql:\/\/u:\$\{POSTGRES_PASSWORD\}@db:5432\/app/);
assert.equal(JSON.parse(out.files['inventory.json']).format, 'moveinfra.inventory/v1');
assert.match(out.files['docker-compose.yml'], /POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD\}/);
assert.match(out.files['docker-compose.yml'], /db-data:\/var\/lib\/postgresql\/data/);
assert.ok(!/db:\n(.*\n)*?\s+DATABASE_URL/.test(out.files['docker-compose.yml'].split('  web:')[0] + ''), 'db container got client URL');
assert.match(out.files['inventory.md'], /managed by Demo/);
// jsonencode
const { jsonencode } = await import('../index.mjs');
const j = toTerraform({ provider: { name: 'x', source: 'x/x' }, resources: [{ type: 'x_settings', name: 's', body: { api: jsonencode({ db_schema: 'public', max_rows: 1000 }) } }] });
assert.match(j['terraform/main.tf'], /api = jsonencode\(\{/);
console.log('core: all checks passed');

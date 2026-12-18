import { HIDDEN } from './mask.mjs';

// Markdown inventory: what runs where, and one line per service on how to move it.

const KIND_TEXT = {
  postgres: 'PostgreSQL database', valkey: 'Valkey', mysql: 'MySQL database', mariadb: 'MariaDB database', redis: 'Redis', mongodb: 'MongoDB',
  minio: 'MinIO object storage', clickhouse: 'ClickHouse', cron: 'Cron job', job: 'One-off job', 'app-from-repo': 'App built from Git',
  'app-from-image': 'App from a Docker image', 'app-local-upload': 'App deployed from a local folder (not in Git)', 'static-site': 'Static site', function: 'Serverless function', auth: 'Auth service', 'object-storage': 'Object storage', other: 'Other',
};
const MOVE_HINT = {
  postgres: 'Managed PostgreSQL at the new host, or the same image on a VM. Copy with `pg_dump -Fc` / `pg_restore`.',
  mysql: 'Managed MySQL, or the image on a VM. Copy with `mysqldump --single-transaction`.',
  mariadb: 'Managed MariaDB/MySQL or the image. Copy with `mariadb-dump`.',
  redis: 'Managed Redis/Valkey or the image. Copy the RDB file, or start empty if it is only a cache.',
  valkey: 'Managed Valkey/Redis or the image. Copy the RDB file, or start empty if it is only a cache.',
  job: 'A one-off container run: `docker compose run --rm`, a Kubernetes Job, or a deploy step.',
  mongodb: 'The image on a VM, or a managed MongoDB. Copy with `mongodump` / `mongorestore`.',
  minio: 'S3-compatible object storage at the new host. Copy with `rclone sync`.',
  clickhouse: 'The image on a VM. Copy with `BACKUP ... TO` or `clickhouse-backup`.',
  cron: 'A scheduled container: Kubernetes CronJob, systemd timer, or cron on the host.',
  'app-from-repo': 'Build the same repo into a container image (its Dockerfile, or Cloud Native Buildpacks with `pack build`) and run it as a container.',
  'app-from-image': 'Run the same image.',
  'app-local-upload': 'Code lives on someone\'s machine, not in Git. Find it before the move.',
  'static-site': 'Build it the same way and serve the output from any static host, object storage with a CDN, or nginx.',
  function: 'Run it as a small container (most function code runs unchanged behind a thin HTTP wrapper), or on a functions service at the new host.',
  auth: 'Export users with the platform\'s tools; password hashes usually carry over, sessions do not.',
  'object-storage': 'S3-compatible object storage at the new host. Copy with `rclone sync`.',
  other: 'See the notes for this service.',
};

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|');

export function toMarkdown(inv) {
  const title = inv.source?.title || 'Platform';
  const L = [];
  const p = inv.project;
  L.push(`# ${title} ${inv.source?.noun || 'project'}: ${p.name}`, '');
  if (p.description) L.push(p.description, '');
  L.push(`Workspace: ${p.workspace || 'n/a'} · Exported ${inv.exportedAt.slice(0, 16).replace('T', ' ')} UTC · Variable values ${inv.valuesShown ? '**shown**' : 'hidden'}`, '');
  for (const env of inv.environments) {
    const s = env.services;
    const diskMB = s.flatMap((x) => x.volumes).reduce((a, v) => a + (v.usedMB || 0), 0) + env.buckets.reduce((a, b) => a + (b.sizeMB || 0), 0);
    L.push(`## Environment: ${env.name}`, '');
    L.push(`${s.length} service${s.length === 1 ? '' : 's'}, ${s.filter((x) => x.volumes.length).length} with volumes, ${env.buckets.length} bucket${env.buckets.length === 1 ? '' : 's'}, about ${diskMB >= 1024 ? (diskMB / 1024).toFixed(1) + ' GB' : diskMB + ' MB'} of data to copy.`, '');
    L.push('| Service | What it is | Source | Status | Public address | Data |', '|---|---|---|---|---|---|');
    for (const x of s) {
      const src = x.source.repo ? `${x.source.repo}${x.source.rootDirectory ? '/' + x.source.rootDirectory : ''}` : x.source.image || (x.managed ? `managed by ${title}` : 'local upload');
      const addr = [...x.domains.custom.map((d) => d.domain), ...(x.domains.platform || []).map((d) => d.domain), ...x.domains.tcp.map((t) => t.host + ' (TCP)')].join('<br>') || 'private only';
      const data = x.volumes.map((v) => `${v.mountPath || 'disk'}: ${v.usedMB != null ? `${v.usedMB} of ` : ''}${v.sizeMB != null ? `${v.sizeMB} MB` : 'size unknown'}`).join('<br>') || '-';
      L.push(`| ${esc(x.name)} | ${KIND_TEXT[x.kind] || x.kind}${x.managed ? ` (managed by ${title})` : ''}${x.plan ? `, ${esc(x.plan)}` : ''} | ${esc(src)} | ${x.status} | ${esc(addr)} | ${esc(data)} |`);
    }
    L.push('');
    for (const x of s) {
      L.push(`### ${x.name}`, '');
      L.push(`- **Moving it:** ${MOVE_HINT[x.kind] || MOVE_HINT.other}`);
      for (const n of x.notes || []) L.push(`- ${n}`);
      if (x.build.buildCommand) L.push(`- Build: \`${x.build.buildCommand}\` (${x.build.builder})`); else if (x.source.repo) L.push(`- Builder: ${x.build.builder}${x.source.dockerfilePath ? `, Dockerfile ${x.source.dockerfilePath}` : ''}`);
      if (x.run.startCommand) L.push(`- Start: \`${x.run.startCommand}\``);
      if (x.run.preDeployCommand) L.push(`- Before each deploy: \`${[].concat(x.run.preDeployCommand).join(' && ')}\``);
      if (x.run.cronSchedule) L.push(`- Schedule: \`${x.run.cronSchedule}\` (UTC)`);
      L.push(`- Replicas: ${x.run.replicas}${x.run.region ? `, region ${x.run.region}` : ''}${x.run.sleepWhenIdle ? ', sleeps when idle' : ''}`);
      if (x.run.healthcheckPath) L.push(`- Health check: \`${x.run.healthcheckPath}\``);
      if (x.domains.custom.length) L.push(`- DNS to change: ${x.domains.custom.map((d) => d.domain).join(', ')}`);
      const vars = Object.entries(x.variables);
      if (vars.length) {
        L.push(`- Variables (${vars.length}):`, '', '  | Name | Value |', '  |---|---|');
        for (const [k, v] of vars) L.push(`  | \`${k}\` | ${v === HIDDEN ? 'hidden' : '`' + esc(v) + '`'} |`);
      }
      L.push('');
    }
    if (env.buckets.length) {
      L.push('### Buckets', '', '| Bucket | Objects | Size |', '|---|---|---|');
      for (const b of env.buckets) L.push(b.note ? `| ${esc(b.name)} | - | ${b.note} |` : `| ${esc(b.name)} | ${b.objects} | ${b.sizeMB} MB |`);
      L.push('', 'Copy with `rclone sync` to any S3-compatible storage.', '');
    }
    const sv = Object.keys(env.sharedVariables);
    if (sv.length) L.push(`### Shared variables`, '', sv.map((k) => `\`${k}\``).join(', '), '');
  }
  if (inv.notes?.length) L.push('## Not exported', '', ...inv.notes.map((n) => `- ${n}`), '');
  if (inv.terraform) L.push('## Terraform', '', inv.terraform, '');
  L.push('---', 'Values that look like `${{Service.NAME}}` point at another service\'s variable: on the new host they become that service\'s hostname, port or password.', '', `Exported with ${inv.source?.tool || 'paas-export'} ${inv.source?.toolVersion || ''}, format ${inv.format || 'moveinfra.inventory/v1'}.`);
  return L.join('\n');
}

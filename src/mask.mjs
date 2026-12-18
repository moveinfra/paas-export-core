// Service classification and secret masking shared by every exporter.
// Canonical reference syntax across all platforms is Railway's: ${{Service.KEY}}, ${{KEY}} (same service),
// ${{shared.KEY}}. Adapters translate their own linking (Heroku add-on attachments, Render fromDatabase...)
// into it, so the compose and Terraform writers need to know only one form.

export const HIDDEN = '••••';

// Known database and storage images, mapped to the plain upstream image.
const KINDS_LIST = [
  { re: /postgres|postgis|timescale|pgvector/i, kind: 'postgres', image: 'postgres', port: 5432, data: '/var/lib/postgresql/data' },
  { re: /mysql/i, kind: 'mysql', image: 'mysql', port: 3306, data: '/var/lib/mysql' },
  { re: /mariadb/i, kind: 'mariadb', image: 'mariadb', port: 3306, data: '/var/lib/mysql' },
  { re: /valkey/i, kind: 'valkey', image: 'valkey/valkey', port: 6379, data: '/data' },
  { re: /redis/i, kind: 'redis', image: 'redis', port: 6379, data: '/data' },
  { re: /mongo/i, kind: 'mongodb', image: 'mongo', port: 27017, data: '/data/db' },
  { re: /minio/i, kind: 'minio', image: 'minio/minio', port: 9000, data: '/data' },
  { re: /clickhouse/i, kind: 'clickhouse', image: 'clickhouse/clickhouse-server', port: 8123, data: '/var/lib/clickhouse' },
];
export const KINDS = [...KINDS_LIST];

// What a database container needs to start: data path and the env vars its official image reads.
// Values point at .env entries, so passwords are never written into compose files.
const CONTAINER_ENV = {
  postgres: { POSTGRES_USER: '${POSTGRES_USER:-postgres}', POSTGRES_PASSWORD: '${POSTGRES_PASSWORD}', POSTGRES_DB: '${POSTGRES_DB:-app}' },
  mysql: { MYSQL_ROOT_PASSWORD: '${MYSQL_ROOT_PASSWORD}', MYSQL_DATABASE: '${MYSQL_DATABASE:-app}' },
  mariadb: { MARIADB_ROOT_PASSWORD: '${MARIADB_ROOT_PASSWORD}', MARIADB_DATABASE: '${MARIADB_DATABASE:-app}' },
  mongodb: { MONGO_INITDB_ROOT_USERNAME: '${MONGO_INITDB_ROOT_USERNAME:-root}', MONGO_INITDB_ROOT_PASSWORD: '${MONGO_INITDB_ROOT_PASSWORD}' },
  minio: { MINIO_ROOT_USER: '${MINIO_ROOT_USER}', MINIO_ROOT_PASSWORD: '${MINIO_ROOT_PASSWORD}' },
};
export function kindInfo(kind) {
  const k = KINDS_LIST.find((x) => x.kind === kind);
  return k ? { ...k, env: CONTAINER_ENV[kind] || {} } : null;
}
// Classify a service from its image, schedule and source. Adapters for platforms with managed
// databases (Heroku add-ons, Render Postgres) set kind themselves and use DB_IMAGE for the compose image.
export function classify({ image, cronSchedule, repo } = {}) {
  const img = image || '';
  const k = img && KINDS_LIST.find((x) => x.re.test(img));
  if (k) {
    const tag = (img.split(':')[1] || '').match(/^\d+(\.\d+)*/)?.[0];
    return { kind: k.kind, image: tag ? `${k.image}:${tag}` : k.image };
  }
  if (cronSchedule) return { kind: 'cron' };
  if (repo) return { kind: 'app-from-repo' };
  if (img) return { kind: 'app-from-image' };
  return { kind: 'app-local-upload' };
}
// Plain upstream image for a managed database of a given kind and major version.
export function dbImage(kind, version) {
  const k = KINDS_LIST.find((x) => x.kind === kind);
  if (!k) return null;
  const v = String(version || '').match(/^\d+(\.\d+)?/)?.[0];
  return v ? `${k.image}:${v}` : k.image;
}

// A value is safe to show when it is built from Railway references plus short connective text,
// e.g. postgresql://${{PGUSER}}:${{PGPASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{PGDATABASE}}.
// Any literal run of 12+ letters/digits (a key, password, token) keeps the value hidden.
export function refSafe(v) {
  if (typeof v !== 'string' || !v.includes('${{')) return false;
  const literal = v.replace(/\$\{\{[^}]*\}\}/g, ' ');
  return !/[A-Za-z0-9_\-+/=]{12,}/.test(literal);
}

// Plain settings are shown so the inventory is useful (PORT=80, NODE_ENV=production, PGDATA=/var/lib/...).
// Allowlist, not blocklist: a value is shown only when it has a shape no credential has, and the name
// does not sound secret. Everything else, including short words that could be a password, stays hidden.
const SECRET_NAME = /PASS|PWD|\bPW|PIN|SECRET|TOKEN|KEY|PRIVATE|CREDENTIAL|AUTH|SALT|SIGNING|COOKIE|SESSION|DSN|CERT|PEM/i;
const PLAIN_VALUE = [
  /^\d{1,6}$/,                                                     // ports, counts, sizes
  /^(true|false|yes|no|on|off|enabled|disabled|0|1)$/i,
  /^(production|prod|development|dev|staging|stage|test|testing|preview|local|debug|info|warn|warning|error|trace|fatal|silent|verbose)$/i,
  /^\/[\w./-]{0,120}$/,                                            // absolute paths
  /^[\d.]+(ms|s|m|h|d|mb|gb|kb|k|M|G)?$/,                          // durations, sizes, versions
];
export function plainSafe(k, v) {
  return typeof v === 'string' && !SECRET_NAME.test(k) && PLAIN_VALUE.some((re) => re.test(v));
}

// showValues=false keeps names, references in the canonical ${{Service.KEY}} form (${{Postgres.DATABASE_URL}}) and plain settings; hides the rest.
// skip: names injected by the platform itself (e.g. /^RAILWAY_/), left out of the inventory.
export function maskVars(vars, showValues, { skip } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(vars || {})) {
    if (skip && skip.test(k)) continue;
    out[k] = showValues || refSafe(v) || plainSafe(k, v) ? v : '••••';
  }
  return out;
}

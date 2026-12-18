# Inventory format `moveinfra.inventory/v1`

Every exporter (railway-export, heroku-export, render-export, fly-export, digitalocean-export, supabase-export, vercel-export, netlify-export) writes `inventory.json` in this shape, so one set of tools can read any of them.

```jsonc
{
  "format": "moveinfra.inventory/v1",
  "source": { "platform": "heroku", "title": "Heroku", "tool": "heroku-export", "toolVersion": "0.1.0" },
  "exportedAt": "2026-12-18T09:00:00.000Z",
  "project": { "id": "…", "name": "shop", "description": null, "workspace": "acme-team", "createdAt": "…", "updatedAt": "…" },
  "valuesShown": false,            // true only with --show-values
  "notes": ["things the exporter could not read"],
  "environments": [
    {
      "id": "…", "name": "production",
      "sharedVariables": { "KEY": "value or ••••" },
      "buckets": [{ "name": "uploads", "objects": 12840, "sizeMB": 3072 }],
      "services": [
        {
          "id": "…", "name": "web",
          "kind": "app-from-repo",   // see kinds below
          "managed": false,          // true for a database the platform runs (Heroku Postgres, Render Postgres...)
          "plan": "standard-1x",     // size or plan as the platform names it, or null
          "suggestedImage": null,    // upstream image for databases, e.g. "postgres:16"
          "source": { "repo": "acme/shop", "branch": "main", "image": null, "rootDirectory": null, "dockerfilePath": null, "configFile": null },
          "build": { "builder": "heroku/nodejs", "buildCommand": null },
          "run": {
            "startCommand": "node server.js", "preDeployCommand": null, "cronSchedule": null,
            "replicas": 2, "region": "eu", "sleepWhenIdle": false, "healthcheckPath": null,
            "restart": null, "restartMaxRetries": null
          },
          "status": "SUCCESS", "lastDeployAt": "…",
          "domains": {
            "platform": [{ "domain": "shop.herokuapp.com", "port": null }],
            "custom":   [{ "domain": "shop.example.com", "port": null }],
            "tcp":      [{ "host": "x.proxy.example:41234", "appPort": 5432 }]
          },
          "volumes": [{ "name": "data", "mountPath": "/data", "sizeMB": 5000, "usedMB": 1835 }],
          "variables": { "DATABASE_URL": "${{postgres.DATABASE_URL}}", "PORT": "8080", "API_KEY": "••••" },
          "notes": ["anything about this service the reader should know"],
          "fromTemplate": false
        }
      ]
    }
  ]
}
```

## Kinds

`postgres`, `mysql`, `mariadb`, `redis`, `valkey`, `mongodb`, `minio`, `clickhouse` (databases and storage),
`app-from-repo`, `app-from-image`, `app-local-upload`, `cron`, `job` (one-off, e.g. pre-deploy), `static-site`, `function`, `auth`, `object-storage`, `other`.

`run.oneOff: true` marks any service that runs to completion instead of staying up.

## Platform-specific data

An exporter may add one top-level key named after its platform (`"heroku": {...}`) with raw details its Terraform needs. Readers of the format ignore unknown keys. `composeNotes` (array of strings) become comment lines at the top of the compose draft.

## References

Links between services use one syntax on every platform: `${{Service.KEY}}` (another service's variable), `${{KEY}}` (same service), `${{shared.KEY}}` (shared variable). `${{Service.PRIVATE_HOST}}` is the service's private hostname. Exporters translate their platform's linking into this form, for example a Heroku add-on attachment becomes `${{postgres.DATABASE_URL}}`.

## Secrets

Without `--show-values`, a value is kept only when it is a reference, or when its shape cannot be a credential (a number up to 6 digits, true/false, a mode like `production`, an absolute path, a duration or size) and its name does not sound secret. Everything else is `••••`.

## Terraform

Exporters for platforms with a Terraform provider also write `terraform/`: the project as resources of that provider, plus `import` blocks (Terraform 1.5+) so `terraform plan` adopts what exists instead of creating it. Secrets become `sensitive` variables; their values go into `terraform.tfvars` only with `--show-values`.

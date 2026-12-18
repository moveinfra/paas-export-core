# paas-export-core

The shared part of the MoveInfra exporters. Each exporter reads one hosting platform and writes the same files:

- `inventory.md`: what runs there and how to move each part, readable by a person
- `inventory.json`: the same in one format for every platform ([FORMAT.md](FORMAT.md))
- `docker-compose.yml` and `.env.example`: a draft that runs it elsewhere
- `terraform/`: the project as code with the platform's own Terraform provider, with `import` blocks so `terraform plan` checks the export against what runs

| Platform | Tool |
|---|---|
| Railway | [railway-export](https://github.com/moveinfra/railway-export) |
| Heroku | [heroku-export](https://github.com/moveinfra/heroku-export) |
| Render | [render-export](https://github.com/moveinfra/render-export) |
| Fly.io | [fly-export](https://github.com/moveinfra/fly-export) (writes `fly.toml`, Fly has no maintained Terraform provider) |
| DigitalOcean App Platform | [digitalocean-export](https://github.com/moveinfra/digitalocean-export) |
| Supabase | [supabase-export](https://github.com/moveinfra/supabase-export) |
| Vercel | [vercel-export](https://github.com/moveinfra/vercel-export) |
| Netlify | [netlify-export](https://github.com/moveinfra/netlify-export) |

This package has no platform code. An exporter is an adapter object (see `src/run.mjs`) with `listProjects`, `inventory` and optionally `terraform`; `runCli(adapter)` and `runMcp(adapter)` do the rest.

```js
import { runCli, classify, maskVars, ref, block, secret } from 'paas-export-core';
```

Read-only by design: nothing here writes to a platform.

Built by [MoveInfra](https://moveinfra.eu). Apache-2.0.

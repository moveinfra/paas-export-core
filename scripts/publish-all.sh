#!/usr/bin/env bash
# First npm publish of paas-export-core and the exporters (later releases go through each repo's
# release workflow with npm trusted publishing). Run after `npm login` as the moveinfra npm user.
# Publishes the core, then points every exporter at the core's npm version and publishes it.
set -euo pipefail
CODE="${CODE:-$HOME/code}"
TOOLS="railway heroku render fly digitalocean supabase vercel netlify"

npm whoami >/dev/null || { echo "Run: npm login"; exit 1; }

cd "$CODE/paas-export-core"
CORE=$(node -p 'require("./package.json").version')
if npm view "paas-export-core@$CORE" version >/dev/null 2>&1; then echo "paas-export-core $CORE already on npm"
else npm publish --access public; fi

for t in $TOOLS; do
  cd "$CODE/$t-export"
  v=$(node -p 'require("./package.json").version')
  if npm view "$t-export@$v" version >/dev/null 2>&1; then echo "$t-export $v already on npm"; continue; fi
  npm pkg set "dependencies.paas-export-core=^$CORE"
  npm install --silent
  npm publish --access public
  echo "published $t-export $v"
done
echo "Done. Tell Claude, so it commits the dependency change and lists the tools in the MCP registry."

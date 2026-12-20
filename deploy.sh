#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
node_dir="${NVM_DIR:-$HOME/.nvm}/versions/node/v24.24.0/bin"
if [[ -x "$node_dir/node" ]]; then export PATH="$node_dir:$PATH"; fi
case "${1:-}" in
  --sync) ./cloudflare.sh --sync ;;
  "") ./cloudflare.sh ;;
  *) echo "Usage: ./deploy.sh [--sync]"; exit 1 ;;
esac
# Wait for the new backend to reach production before replacing the frontend.
node --input-type=module <<'JS'
import {setTimeout as wait} from "node:timers/promises";
const base = "https://sermonizer-d9w.pages.dev/api/";
const origin = "https://sermonizer.web.app";
for (let attempt = 0; attempt < 15; attempt++) {
  const preflight = await fetch(base+"openai-session", {method:"OPTIONS", headers:{
    Origin:origin, "Access-Control-Request-Method":"POST",
    "Access-Control-Request-Headers":"authorization,content-type,x-sermonizer-model,x-sermonizer-profile"
  }});
  const status = await fetch(base+"status", {headers:{Origin:origin}});
  if ([preflight,status].every(r => r.ok && r.headers.get("access-control-allow-origin") === origin)
      && status.headers.get("X-Sermonizer-GLM") === "bound"
      && (await status.json()).firebase?.projectId === "sermonizer-8f7a6") process.exit(0);
  await wait(3000);
}
throw Error("Cloudflare did not confirm browser access and the Workers AI binding. Check the production AI binding named AI. Hosting was left unchanged.");
JS
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/hosting-dist"
cp index.html favicon.svg audio-capture.js sw.js "$stage/hosting-dist/"
cp firebase.json "$stage/"
cd "$stage"
npx --yes firebase-tools deploy --only hosting --project sermonizer-8f7a6
curl -fsS --retry 3 https://sermonizer.web.app/ -o live.html
grep -Fq 'https://sermonizer-d9w.pages.dev' live.html
echo "Published https://sermonizer.web.app"

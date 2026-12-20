#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/cloudflare"
# Keep npm and Wrangler on the same runtime, even inside Conda.
node_dir="${NVM_DIR:-$HOME/.nvm}/versions/node/v24.24.0/bin"
if [[ -x "$node_dir/node" ]]; then export PATH="$node_dir:$PATH"; fi
node_bin=$(node -p 'process.execPath')
"$node_bin" -e 'if (Number(process.versions.node.split(".")[0]) < 22) throw Error("Node 22+ required"); console.log("Using Node", process.version)'
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
project=sermonizer
wrangler() {
  npx --yes --package=wrangler@4.142.0 -- sh -c 'exec "$0" "$(command -v wrangler)" "$@"' "$node_bin" "$@"
}
case "${1:-}" in
  --setup|--sync)
    node - "$stage/config" <<'JS'
const fs = require("node:fs");
const {firebase, allowedEmails} = require("../.secrets/firebase.json");
const geminiKey = fs.existsSync("../.secrets/gemini.txt")
  ? fs.readFileSync("../.secrets/gemini.txt", "utf8").trim() : "";
const smartFilterKey = fs.existsSync("../.secrets/smartfilter.txt")
  ? fs.readFileSync("../.secrets/smartfilter.txt", "utf8").trim() : "";
const openaiKey = fs.readFileSync("../.secrets/key.txt", "utf8").trim();
if (!openaiKey || firebase.projectId !== "sermonizer-8f7a6" || !allowedEmails.length ||
    !allowedEmails.every(email => email.includes("@"))) throw Error("Check the OpenAI key and Firebase configuration.");
fs.writeFileSync(process.argv[2], JSON.stringify({firebase, openaiKey, geminiKey, smartFilterKey,
  allowedEmails: allowedEmails.map(email => email.trim().toLowerCase())}), {mode: 0o600});
JS
    ;;
  "") ;;
  *) echo "Usage: ./cloudflare.sh [--setup|--sync]"; exit 1 ;;
esac
npm install --ignore-scripts --no-audit --no-fund
node --test worker.test.js ../functions/api.test.js ../tests/live.test.js
mkdir "$stage/site"
cp ../index.html ../favicon.svg ../audio-capture.js ../sw.js _headers "$stage/site/"
if [[ ${1:-} == --setup ]]; then
  wrangler login
  wrangler pages project create "$project" --production-branch main --compatibility-date 2025-10-01
fi
if [[ -f "$stage/config" ]]; then
  wrangler pages secret put SERMONIZER_CONFIG --project-name "$project" < "$stage/config"
  rm "$stage/config"
fi
wrangler pages deploy "$stage/site" --project-name "$project" --branch main --commit-dirty=true
wrangler pages project list --json > "$stage/projects.json"
domain=$(node -e 'const row=require(process.argv[1]).find(p=>p["Project Name"]==="sermonizer");
const domain=row?.["Project Domains"].split(", ").find(d=>/^[a-z0-9-]+\.pages\.dev$/.test(d));
if(!domain) throw Error("Check the production domain in Cloudflare Pages.");
console.log(domain)' "$stage/projects.json")

echo "Backend https://$domain"
curl -fsS --retry 4 --retry-all-errors "https://$domain/api/status" | node -e '
let data=""; process.stdin.on("data",chunk=>data+=chunk).on("end",()=>{
if (!data.startsWith("{") || JSON.parse(data).firebase?.projectId !== "sermonizer-8f7a6")
throw Error("Hosted API is not ready yet.");
console.log("Hosted API ready."); });'

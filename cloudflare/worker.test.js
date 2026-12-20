import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPair, SignJWT} from "jose";
import {onRequest, verifyFirebase} from "./functions/api/[[path]].js";

test("check signed Firebase claims and reject a different audience or signature", async () => {
  const {privateKey, publicKey} = await generateKeyPair("RS256");
  const now = Math.floor(Date.now()/1000);
  const token = await new SignJWT({auth_time:now}).setProtectedHeader({alg:"RS256"})
    .setSubject("operator").setAudience("demo").setIssuer("https://securetoken.google.com/demo")
    .setIssuedAt().setExpirationTime(now+60).sign(privateKey);
  assert.equal((await verifyFirebase(token,"demo",publicKey)).sub,"operator");
  await assert.rejects(verifyFirebase(token,"wrong",publicKey));
  await assert.rejects(verifyFirebase(token,"demo",(await generateKeyPair("RS256")).publicKey));
});
test("Pages exposes only public config and protects session routes", async () => {
  const env = {SERMONIZER_CONFIG:JSON.stringify({firebase:{projectId:"demo"},openaiKey:"private",allowedEmails:["private"]})};
  const call = (path,opts) => onRequest({env,request:new Request("https://example.org/api/"+path,opts)});
  const status = await call("status");
  assert.deepEqual(await status.json(),{firebase:{projectId:"demo"}});
  assert.match(status.headers.get("Cache-Control"),/no-store/);
  assert.equal(status.headers.get("X-Sermonizer-Profile-Version"), "Coptic sermon v5.2");
  assert.equal((await call("authorize",{method:"POST"})).status,401);
  const post = body => call("openai-session",{method:"POST",headers:{"Content-Type":"application/sdp"},body});
  assert.equal((await post("v=0\r\n")).status,401);
  assert.equal((await post("x".repeat(65537))).status,413);
});

test("Firebase can read API results and errors, other sites cannot", async () => {
  const env = {SERMONIZER_CONFIG:JSON.stringify({firebase:{projectId:"demo"}})};
  const origin = "https://sermonizer.web.app";
  const call = (method, path, from = origin) => onRequest({env, request:new Request(
    "https://sermonizer-d9w.pages.dev/api/"+path, {method,headers:{Origin:from}})});
  for (const [method,path,code] of [["OPTIONS","openai-session",204],["GET","status",200],["POST","authorize",401]]) {
    const response = await call(method,path);
    assert.equal(response.status,code);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"),origin);
    if (method === "OPTIONS") assert.match(response.headers.get("Access-Control-Allow-Headers"), /Authorization.*X-Sermonizer-Profile/);
  }
  const denied = await call("OPTIONS","openai-session",origin+".example.org");
  assert.equal(denied.status,403);
  assert.equal(denied.headers.has("Access-Control-Allow-Origin"),false);
});

test("Gemini accepts empty startup streams and JSON reconnects before checking authentication", async () => {
  const env = {SERMONIZER_CONFIG:"{}"};
  const post = (body, headers) => onRequest({env,request:new Request(
    "https://example.org/api/gemini-session", {method:"POST",body,headers})});
  assert.equal((await post(new Uint8Array(0))).status,401);
  assert.equal((await post("")).status,401);
  assert.equal((await post(undefined)).status,401);
  assert.equal((await post(JSON.stringify({source:"صلاة",translation:"Prayer"}),
    {"Content-Type":"application/json; charset=utf-8"})).status,401);
  assert.equal((await post("wrong type")).status,415);
  assert.equal((await post("x".repeat(8193),{"Content-Type":"application/json"})).status,413);
});

test("deployment check verifies the AI binding without running inference",async()=>{
  const env={SERMONIZER_CONFIG:JSON.stringify({firebase:{projectId:"demo"}})};
  const status=()=>onRequest({env,request:new Request("https://example.org/api/status")});
  assert.equal((await status()).headers.get("X-Sermonizer-GLM"),"missing");
  env.AI={run(){assert.fail("unexpected inference")}};
  assert.equal((await status()).headers.get("X-Sermonizer-GLM"),"bound");
});

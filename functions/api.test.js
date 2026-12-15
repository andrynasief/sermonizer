const test = require("node:test");
const assert = require("node:assert/strict");
const {handle} = require("./api");
const config = {firebase: {projectId: "demo"}, allowedEmails: ["test@example.org"], openaiKey: "private"};
const user = {email: "Test@example.org", email_verified: true, firebase: {sign_in_provider: "google.com"}};

async function run(path, claims = user, sdp = "v=0\r\n", token = "Bearer test") {
  const headers = {Authorization: token, "X-Sermonizer-Model": "gpt-realtime-translate", "X-Sermonizer-Profile": "andry"};
  const req = {path: "/api/" + path, method: path === "status" ? "GET" : "POST",
    get: name => headers[name], rawBody: Buffer.from(sdp), is: type => type === "application/sdp"};
  const res = {code: 200, calls: [], set() {}, status(code) {this.code = code; return this;},
    type() {return this;}, json(data) {this.body = data;}, send(data) {this.body = data;}};
  await handle(req, res, config, async () => {
    if (!claims) throw Error();
    return claims;
  }, async (url, options) => {
    assert.equal(options.redirect, "manual");
    res.calls.push(options.headers.Authorization);
    return url.endsWith("/calls") ? new Response("answer") : Response.json({value: "temporary"});
  });
  return res;
}
test("public settings exclude private values", async () => {
  assert.equal(JSON.stringify((await run("status")).body), JSON.stringify({firebase: config.firebase}));
});
test("reject unauthorized sessions before contacting OpenAI", async () => {
  for (const [claims, code] of [[null,401], [{...user,email_verified:false},403],
    [{...user,email:"other@example.org"},403], [{...user,firebase:{}},403]]) {
    const res = await run("openai-session", claims);
    assert.equal(res.code, code);
    assert.deepEqual(res.calls, []);
  }
  assert.equal((await run("authorize",user,"","")).code,401);
});
test("approve sign-in, validate offers and exchange credentials server-side", async () => {
  assert.equal((await run("authorize")).body.provider,"openai");
  assert.deepEqual((await run("openai-connect")).body,{connected:true});
  assert.equal((await run("openai-session",user,"invalid")).code,400);
  const res = await run("openai-session");
  assert.deepEqual(res.calls,["Bearer private","Bearer temporary"]);
  assert.equal(res.body,"answer");
});

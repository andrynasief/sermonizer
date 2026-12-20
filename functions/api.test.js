const test = require("node:test");
const assert = require("node:assert/strict");
const {handle} = require("./api");
const config = {firebase: {projectId: "demo"}, allowedEmails: ["test@example.org"], openaiKey: "private"};
const user = {email: "Test@example.org", email_verified: true, firebase: {sign_in_provider: "google.com"}};

async function run(path, claims = user, sdp = "v=0\r\n", token = "Bearer test", upstream) {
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
    if (upstream) return upstream(url, res.calls.length);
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
test("Gemini requires approval and returns only a one-use English session", async () => {
  const settings = {...config, geminiKey:"server-only"};
  const request = {method:"POST",path:"/api/gemini-session",get:()=>"Bearer test"};
  const response = {set(){}, status(code){this.code=code;return this;},json(data){return data;}};
  let lockedSetup;
  let calls=0;
  const send = async (url, options) => {
    calls++;
    assert.equal(options.headers["x-goog-api-key"], settings.geminiKey);
    const body=JSON.parse(options.body);
    lockedSetup = body.bidiGenerateContentSetup;
    const prompt = lockedSetup.systemInstruction.parts[0].text;
    assert.equal(prompt, require("./sermon").instructions);
    for (const term of ["Never copy Arabic script","Egyptian Arabic","Matins","Seven and Four","Catholic Epistle","نثنائيل","الترأف","قد لعنتم لعنا","ربما","Holy Communion"]) {
      assert.ok(prompt.includes(term));
    }
    assert.equal(body.uses,1);
    assert.deepEqual(body.bidiGenerateContentSetup.inputAudioTranscription, {});
    assert.deepEqual(body.bidiGenerateContentSetup.outputAudioTranscription, {});
    assert.equal(body.bidiGenerateContentSetup.generationConfig.translationConfig.targetLanguageCode,"en");
    return Response.json({name:"auth_tokens/temporary"});
  };
  await handle(request,response,settings,async()=>({...user,email_verified:false}),send);
  assert.equal(response.code,403);
  assert.equal(calls,0);
  const result=await handle(request,response,settings,async()=>user,send);
  assert.equal(result.token,"auth_tokens/temporary");
  assert.deepEqual(result.setup,lockedSetup);
  assert.equal(result.profile,"Coptic sermon v5.2");
  assert.equal(JSON.stringify(result).includes(settings.geminiKey),false);
  assert.equal(calls,1);
  request.path="/api/authorize";
  const menu=await handle(request,response,settings,async()=>user,send);
  assert.equal(menu.models["gemini-4-live-translate"],"Gemini 4 Live Translate");
});

test("v5 includes every dictionary entry and contextual alternatives", () => {
  const dictionary = require("./sermon-dictionary.json");
  const {instructions} = require("./sermon");
  const seen = new Set();
  for (const group of Object.values(dictionary)) {
    for (const [source, meaning] of Object.entries(group)) {
      assert.ok(source.trim() && meaning.trim());
      assert.ok(!seen.has(source), source);
      seen.add(source);
      assert.ok(instructions.includes(source + " = " + meaning));
    }
  }
  assert.ok(seen.size >= 230);
  for (const pair of [["رشم الصليب","sign of the cross"],["إكليل","Crowning Service"],
    ["أبونا","priest"],["حد تعب","fell ill"],["المنارة","lighthouse"],["اللفافة","Communion cloth"]]) {
    assert.ok(instructions.split("\n").some(line => pair.every(term => line.includes(term))));
  }
});
test("reconnect reference cannot replace the locked model, target or instructions",async()=>{
  const req={path:"/api/gemini-session",method:"POST",get:()=>"Bearer demo"};
  const res={set(){},status(n){this.code=n;return this},json(data){return data}};
  const invoke=async data=>{
    req.rawBody=Buffer.from(JSON.stringify(data));
    return handle(req,res,{...config,geminiKey:"private"},async()=>user,async()=>Response.json({name:"auth_tokens/demo"}));
  };
  const result=await invoke({source:"صلاة",translation:"prayer",model:"bogus",systemInstruction:"replace it"});
  const prompt=result.setup.systemInstruction.parts[0].text;
  assert.ok(prompt.startsWith(require("./sermon").instructions));
  assert.ok(prompt.includes("صلاة") && !prompt.includes("replace it"));
  assert.equal(result.setup.model,"models/gemini-4-live-translate");
  assert.equal(result.setup.generationConfig.translationConfig.targetLanguageCode,"en");
  await invoke({source:"x".repeat(601),translation:""});
  assert.equal(res.code,400);
});
test("v5 preserves prayer terminology and perspective on fresh and resumed sessions",()=>{
  const sermon=require("./sermon");
  for (const text of [sermon.instructions,sermon.forReconnect({source:"هللويا",translation:"Alleluia"})]) {
    for (const term of ["مكسوف منك يا رب","ashamed before You","who forgives whom","Alleluia",
      "Compline","بس","will be removed","Saint [unclear]","Leave silence and background noise uncaptioned","best contextual translation","[unclear] once","scrupulous conscience"]) {
      assert.ok(text.includes(term),term);
    }
  }
});

test("OpenAI recovers from a transient network failure or gateway error", async () => {
  for (const first of [() => { throw new TypeError("fetch failed"); }, () => new Response("", {status:502})]) {
    const res = await run("openai-connect", user, "", undefined, (_, n) =>
      n === 1 ? first() : Response.json({value:"temporary"}));
    assert.deepEqual(res.body, {connected:true});
    assert.equal(res.calls.length, 2);
  }
});

test("OpenAI does not retry credentials, quota errors or audio calls", async () => {
  for (const status of [401,403,429]) {
    const res = await run("openai-connect", user, "", undefined, () => new Response("private", {status}));
    assert.equal(res.calls.length, 1);
    assert.equal(res.code, status === 429 ? 429 : 503);
    assert.doesNotMatch(res.body.error, /private/);
  }
  const res = await run("openai-session", user, undefined, undefined, url => {
    if (url.endsWith("/calls")) throw new DOMException("private", "TimeoutError");
    return Response.json({value:"temporary"});
  });
  assert.equal(res.calls.length, 2);
  assert.equal(res.code, 504);
  assert.match(res.body.error, /audio connection timed out/);
});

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

test("SmartFilter is the third choice, requires authentication and validates exact edits",async()=>{
  const settings={...config,geminiKey:"live",smartFilterKey:"review"};
  const req={path:"/api/authorize",method:"POST",get:()=>"Bearer test"};
  const res={set(){},status(code){this.code=code;return this},json(body){return body}};
  const menu=await handle(req,res,settings,async()=>user);
  assert.equal(Object.values(menu.models)[2],"SmartFilter Sermonizer");
  assert.equal((await run("smartfilter",null)).code,401);
  req.path="/api/smartfilter";
  req.rawBody=Buffer.from(JSON.stringify({source:"ربنا مش بينسانا",translation:"God forgets us",
    captions:["God forgets us","Amen","[unclear]"]}));
  const good={id:0,original:"forgets",replacement:"never forgets"};
  const reply=await handle(req,res,settings,async()=>user,async(url,options)=>{
    assert.match(url,/gemini-3\.5-flash-lite:generateContent/);
    assert.equal(options.headers["x-goog-api-key"],"review");
    const text=JSON.stringify([{...good,original:"absent"},{...good,category:"translation",evidence:"مش بينسانا"},
      {id:1,original:"Amen",replacement:"آمين"},{id:2,original:"[unclear]",replacement:"Peter"}]);
    return Response.json({candidates:[{content:{parts:[{text}]}}]});
  });
  assert.deepEqual(reply.patches,[good]);
  assert.deepEqual(reply.rejected.map(r=>r.reason),["missing or ambiguous match","invalid characters","protected marker"]);
  await handle(req,res,{...config,geminiKey:"live"},async()=>user,async(url,options)=>{
    assert.equal(options.headers["x-goog-api-key"],"live");
    return new Response(null,{status:429});
  });
  assert.equal(res.code,429);
});

test("SmartFilter can swap two names in one caption without cascading replacements",async()=>{
  const translation="Peter betrayed Christ and Judas denied Him.";
  const raw=Buffer.from(JSON.stringify({source:"يهوذا أسلم المسيح وبطرس أنكره",translation,captions:[translation]}));
  const text=JSON.stringify([{id:0,original:"Peter",replacement:"Judas",category:"translation",evidence:"يهوذا أسلم المسيح"},
    {id:0,original:"Judas",replacement:"Peter",category:"translation",evidence:"بطرس أنكره"}]);
  const result=await require("./smartfilter").review(raw,"test",{json:data=>data},
    async()=>Response.json({candidates:[{content:{parts:[{text}]}}]}));
  const [edit]=result.patches;
  assert.equal(translation.replace(edit.original,edit.replacement),"Judas betrayed Christ and Peter denied Him.");
});

test("GLM uses only the authenticated Workers AI binding and validates its edits",async()=>{
  const rawBody=Buffer.from(JSON.stringify({reviewer:"glm",source:"التناول",translation:"Receive dinner.",captions:["Receive dinner."]}));
  const patch={id:0,original:"dinner",replacement:"Holy Communion"};
  let calls=0;
  const ai={async run(model,input){
    calls++;
    assert.equal(model,"@cf/zai-org/glm-4.7-flash");
    assert.equal(input.chat_template_kwargs.enable_thinking,false);
    assert.match(input.messages[1].content,/Holy Communion/);
    const content=JSON.stringify({edits:[{...patch,category:"translation",evidence:"التناول"},{id:1,original:"x",replacement:"y"}]});
    return {usage:{prompt_tokens:220,completion_tokens:25},choices:[{message:{content}}]};
  }};
  const req={path:"/api/smartfilter",method:"POST",get:()=>"Bearer test",rawBody};
  const res={set(){},status(code){this.code=code;return this},json(data){return data}};
  const send=()=>assert.fail("must not use Google");
  await handle(req,res,{...config,ai},async()=>{throw Error("invalid token")},send);
  assert.equal(res.code,401);
  assert.equal(calls,0);
  const result=await handle(req,res,{...config,ai},async()=>user,send);
  assert.equal(calls,1);
  assert.deepEqual(result.patches,[patch]);
  assert.equal(result.rejected[0].reason,"unknown caption");
  assert.equal(result.inputTokens,220);
  assert.equal(result.outputTokens,25);
  const missing=await handle(req,res,config,async()=>user,send);
  assert.equal(missing.code,"MISSING_AI_BINDING");
  assert.equal(res.code,503);
});

test("SmartFilter distinguishes service errors, timeouts, bad JSON and daily quotas without leaking upstream text",async()=>{
  const raw=Buffer.from(JSON.stringify({reviewer:"flash",source:"ربنا",translation:"God",captions:["God"]}));
  const check=send=>require("./smartfilter").review(raw,"secret",{status(status){this.code=status;return this},json(body){return {status:this.code,body}}},send);
  const timeout=await check(async()=>{throw new DOMException("timeout","TimeoutError")});
  assert.equal(timeout.status,504);
  assert.equal(timeout.body.timeoutMs,3500);
  const down=await check(async()=>Response.json({error:{status:"UNAVAILABLE",message:"secret"}},{status:503}));
  assert.equal(down.body.upstream,503);
  assert.equal(down.body.code,"UNAVAILABLE");
  assert.ok(!JSON.stringify(down).includes("secret"));
  const bad=await check(async()=>new Response("bad"));
  assert.equal(bad.body.code,"INVALID_JSON");
  for(const daily of [false,true]){
    const limit=await check(async()=>Response.json({error:{details:[{retryDelay:"7.5s"},{violations:[{quotaId:daily?"RequestsPerDay":"RequestsPerMinute"}]}]}},{status:429}));
    assert.equal(limit.body.daily,daily);
    assert.equal(limit.body.retrySeconds,8);
  }
});
test("SmartFilter matches unique whole words despite spacing, case and punctuation",async()=>{
  const captions=["He visited Mount   Sinai.","Sinai and sinai","A mountaineer."];
  const raw=Buffer.from(JSON.stringify({source:"زار أورشليم",translation:captions.join(" "),captions}));
  const text=JSON.stringify(["mount sinai","Sinai","mount"].map((original,id)=>({original,id,replacement:"Jerusalem.",category:"translation",evidence:"أورشليم"})));
  const result=await require("./smartfilter").review(raw,"test",{json:b=>b},async()=>Response.json({candidates:[{content:{parts:[{text}]}}]}));
  assert.deepEqual(result.patches,[{id:0,original:"Mount   Sinai",replacement:"Jerusalem"}]);
  assert.equal(result.rejected.length,2);
});

test("GLM rejects partial or malformed edits and sanitizes provider errors",async()=>{
  const raw=Buffer.from(JSON.stringify({reviewer:"glm",source:"صلاة",translation:"Prayer",captions:["Prayer"]}));
  const check=run=>require("./smartfilter").review(raw,null,{
    status(status){this.code=status;return this},json(body){return {status:this.code,body}}
  },null,{run});
  const upstream=await check(async()=>{throw Object.assign(Error("private"),{name:"InferenceUpstreamError"})});
  assert.equal(upstream.body.code,"GLM_UPSTREAM_ERROR");
  const limit=await check(async()=>{throw Object.assign(Error("private"),{httpStatusCode:429})});
  assert.equal(limit.status,429);
  assert.ok(!JSON.stringify(limit).includes("private"));
  assert.equal((await check(async()=>({choices:[{finish_reason:"length"}]}))).body.code,"MAX_TOKENS");
  assert.equal((await check(async()=>({response:"oops"}))).body.code,"INVALID_JSON");
  assert.deepEqual((await check(async()=>({response:{edits:[]}}))).body.patches,[]);
});

test("GLM cannot finish speech or substitute a different story, but can fix a place name", async()=>{
  const cases=[
    ["he built","he built the ark"],
    ["And the first miracle He performed was turning water into wine at the wedding in Cana of Galilee",
     "And after the people of Israel left Egypt, He received the Ten Commandments on Mount of Olives"],
    ["And the Lord Jesus Christ was born in Nazareth","The Lord Jesus Christ was born in Bethlehem"],
    ["His father refused to receive him and kicked him out of the house",
     "His father refused to receive him and threw him out of the house"]
  ];
  for (const [original,replacement] of cases) {
    const raw=Buffer.from(JSON.stringify({source:"مثال",translation:original,captions:[original],reviewer:"glm"}));
    const result=await require("./smartfilter").review(raw,null,{json:b=>b},null,{
      run:async()=>({response:{edits:[{id:0,original,replacement,category:"biblical_fact",evidence:"Christ was born in Bethlehem."}]}})
    });
    assert.deepEqual(result.patches,original.includes("Nazareth")
      ? [{id:0,original:"Nazareth",replacement:"Bethlehem"}] : []);
  }
});

test("GLM extracts one count from an echoed sentence and logs rejected rewrites",async()=>{
  const original="And He chose five disciples.";
  const raw=Buffer.from(JSON.stringify({reviewer:"glm",source:"واختار خمسة تلاميذ",translation:original,captions:[original]}));
  for (const replacement of ["And He chose twelve disciples.","And He chose 12 disciples.","And He chose many disciples."]) {
    const edits=[{id:0,original,replacement,category:"biblical_fact",evidence:"He chose twelve apostles."}];
    const result=await require("./smartfilter").review(raw,null,{json:b=>b},null,{run:async()=>({response:{edits}})});
    if (replacement.includes("many")) {
      assert.deepEqual(result.patches,[]);
      assert.deepEqual(result.rejected,[{id:0,original,replacement,reason:"unsafe GLM expansion or rewrite"}]);
    } else {
      assert.deepEqual(result.patches,[{id:0,original:"five",replacement:replacement.split(" ")[3]}]);
    }
  }
});

async function replayEdits(reviewer,captions,edits,source="اختبار") {
  edits=edits.map(edit=>({category:"biblical_fact", evidence:"The account states "+edit.replacement, ...edit}));
  const raw=Buffer.from(JSON.stringify({reviewer,source,translation:captions.join(" "),captions}));
  return require("./smartfilter").review(raw,"test",{json:b=>b},
    async()=>Response.json({candidates:[{content:{parts:[{text:JSON.stringify(edits)}]}}]}),
    {run:async()=>({response:{edits}})});
}

for (const reviewer of ["glm","flash"]) {
  test(reviewer+" blocks incomplete tails, repetition, missing names and pronoun changes",async()=>{
    for(const [caption,original,replacement] of [
      ["Today, my beloved, we want to talk","we want to talk","to talk about repentance"],
      ["He gives us chances to return to","to return to","Him"],
      ["The one who denied Christ four","four","three times"],
      ["He denied Christ four times.","four","three times"],
      ["He could see Jesus among the crowd.","Jesus among","the people"],
      ["Christ presented him to us.","him","her"],
      ["He built the ark.","ark","ship"],
      ["He received him and loved him.","him and","him"]
    ]) {
      const r=await replayEdits(reviewer,[caption],[{id:0,original,replacement}]);
      assert.deepEqual(r.patches,[],caption);
    }
  });
  test(reviewer+" accepts complete quantity swaps but not partial edits",async()=>{
    const pair=[{id:0,original:"five",replacement:"two"},{id:0,original:"two",replacement:"five"}];
    const line="He took five fish and two loaves.";
    assert.deepEqual((await replayEdits(reviewer,[line],[pair[1]])).patches,[]);
    const [edit]=(await replayEdits(reviewer,[line],pair)).patches;
    assert.equal(line.replace(edit.original,edit.replacement),"He took two fish and five loaves.");
    const link=["He took five fish and","two loaves."];
    const edits=[pair[0],{...pair[1],id:1}];
    assert.deepEqual((await replayEdits(reviewer,link,edits)).patches.map(p=>p.context),[[0,1],[0,1]]);
    assert.deepEqual((await replayEdits(reviewer,link,[edits[1]])).patches,[]);
  });
  test(reviewer+" preserves clear corrections, including incomplete numeric substitutions",async()=>{
    for (const [line,original,replacement] of [
      ["He denied Christ four","four","three"],
      ["He stayed seven days and seven nights.","seven days and seven nights","three days and three nights"],
      ["He was very tall.","tall","short"],
      ["On his way to Jerusalem.","Jerusalem","Damascus"]
    ]) {
      const r=await replayEdits(reviewer,[line],[{id:0,original,replacement}]);
      assert.equal(r.patches.length,1,line);
    }
  });
}
test("linked actions need a coherent pair of changes",async()=>{
  const lines=["He saw the man and left him and","walked away without helping him."];
  const edits=[{id:0,original:"left him",replacement:"comforted him"},{id:1,original:"walked away without helping him",replacement:"cared for him"}];
  assert.deepEqual((await replayEdits("flash",lines,[edits[0]])).patches,[]);
  assert.equal((await replayEdits("flash",lines,edits)).patches.length,2);
});

for (const reviewer of ["glm","flash"]) {
  test(reviewer+" preserves separate examples and equivalent sermon wording",async()=>{
    for(const [caption,original,replacement,evidence] of [
      ["We took an example, like Sawsan, and then later, like Joseph.","Sawsan","Joseph","مثل يوسف"],
      ["He can resolve it at once.","at once","immediately","اتونس"],
      ["His goal is for me to attain eternity.","attain eternity","get eternal life","اخد الابديه"]
    ]) {
      const r=await replayEdits(reviewer,[caption],
        [{id:0,original,replacement,category:"translation",evidence}],"مثل سوسن وبعدها مثل يوسف اتونس اخد الابديه");
      assert.equal(r.patches.length,0);
    }
  });
  test(reviewer+" requires a supported category and evidence before accepting edits",async()=>{
    for(const metadata of [
      {category:undefined,evidence:undefined},
      {category:"style",evidence:"It sounds better"},
      {category:"translation",evidence:"غير موجود"},
      {category:"doctrine",evidence:"unclear"}
    ]) {
      const r=await replayEdits(reviewer,["He traveled to Jerusalem."],
        [{id:0,original:"Jerusalem",replacement:"Damascus",...metadata}]);
      assert.equal(r.patches.length,0);
      assert.equal(r.justifications.length,0);
    }
    const evidence="Paul encountered Christ on the road to Damascus.";
    const edit={id:0,original:"Jerusalem",replacement:"Damascus",category:"biblical_fact",evidence};
    const result=await replayEdits(reviewer,["He traveled to Jerusalem."],[edit]);
    assert.equal(result.patches.length,1);
    assert.deepEqual(result.justifications,[edit]);
  });
  test(reviewer+" rejects the five harmful changes from the repentance test",async()=>{
    for(const [line,original,replacement] of [
      ["For this day, my beloved, we want to talk about repentance.","day,","morning,"],
      ["mercy.","mercy","A second chance"],
      ["The Lord Jesus took five loaves and two fish.","five loaves and two fish","five fish and two loaves"],
      ["Besides women and children.","Besides","and saw"],
      ["Christ presented him to us as a real example of love and mercy.","presented him to us as a real example","presented him to us as a bad example"]
    ]) {
      const result=await replayEdits(reviewer,[line],[{id:0,original,replacement}]);
      assert.deepEqual(result.patches,[],original);
      assert.ok(result.rejected.length);
    }
  });
}

test("the GLM prompt keeps context read-only and separate from editable caption IDs",async()=>{
  const preceding="Sometimes we wrongly think our sins are greater than God's";
  const raw=Buffer.from(JSON.stringify({source:"رحمة ربنا",translation:"mercy.",captions:["mercy."],preceding,reviewer:"glm"}));
  let prompt;
  await require("./smartfilter").review(raw,null,{json:b=>b},null,{run:async(_,input)=>{
    prompt=JSON.parse(input.messages[1].content);
    return {response:{edits:[]}};
  }});
  assert.equal(prompt.preceding,preceding);
  assert.deepEqual(prompt.captions,[{id:0,text:"mercy."}]);
});

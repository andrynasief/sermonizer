const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const html = fs.readFileSync(__dirname + "/../index.html", "utf8");
const section = (a,b) => html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const code = section("const reviewSessions =", "reviewButton.addEventListener") +
  section("function stopListening(", "function stopAudioPreview(") +
  section("function captionWriter(", "async function startOpenAI(");

function run() {
  const sockets = [], timers = new Map();
  let next = 1;
  const state = {
    session:{controller:new AbortController(),capture:{port:{}}}, tokenCount:0,
    performance, AbortController, AbortSignal, TextDecoder, btoa, transcript:[], reviewButton:{}, copyButton:{},
    connectionLabel:{}, startLabel:{}, startIcon:{setAttribute(){}}, audioSource:{},captionStream:{},
    saveText(){},updateCaptionDepth(){},showToast(){},showLive(){state.starts++},starts:0,
    pushCaptionChunk(){return {isConnected:true}},
    setTimeout(fn,delay){timers.set(next,{fn,delay});return next++},
    clearTimeout(id){timers.delete(id)},
    async authorizedFetch(){return Response.json({token:"test"+(++state.tokenCount),profile:"Coptic sermon v5.2",setup:{}})},
    WebSocket:class {
      static OPEN=1;
      constructor(){sockets.push(this);this.readyState=1;this.sent=[]}
      send(value){this.sent.push(JSON.parse(value))}
      close(){this.readyState=3}
      emit(message){this.onmessage({data:JSON.stringify(message)})}
    },
  };
  vm.runInNewContext(code,state);
  async function retry(){
    const [id,{fn}]=[...timers].find(([,t])=>t.delay<10000);
    timers.delete(id); fn(); await new Promise(resolve=>setImmediate(resolve));
  }
  return {state,sockets,timers,retry};
}
test("format English without changing time, decimals or contractions",()=>{
  const {state}=run();
  assert.equal(state.formatEnglish('He said,"How long?"We heard "greatness"mean "good."'), 'He said, "How long?" We heard "greatness" mean "good."');
  assert.equal(state.formatEnglish("It's 2.5 at 4:30,yes!"),"It's 2.5 at 4:30, yes!");
});
test("1011 retries with a fresh token, retains captions, logs downtime and limits queued audio",async()=>{
  const {state,sockets,retry}=run();
  const current=state.session;
  await state.startGemini(current);
  sockets[0].emit({setupComplete:{}});
  sockets[0].emit({serverContent:{inputTranscription:{text:"الله"},outputTranscription:{text:'God said,"Go."'}}});
  sockets[0].onclose({code:1011,reason:"Internal error"});
  const audio=()=>current.capture.port.onmessage({data:new Float32Array(1600).buffer});
  for(let i=0;i<101;i++)audio();
  await retry();
  sockets[1].emit({setupComplete:{}});
  sockets[0].emit({serverContent:{outputTranscription:{text:"STALE"}}});
  sockets[1].emit({serverContent:{outputTranscription:{text:"We listened."}}});
  audio();
  assert.equal(sockets[1].sent.length,2);
  assert.equal(state.starts,1);
  assert.equal(state.tokenCount,2);
  state.stopListening();
  const report=state.reviewText();
  for(const text of ["الله",'God said, "Go." We listened.',"1011","Internal error","Connection 2 ready","discarded 0.1s","duration"])assert.ok(report.includes(text),text);
  assert.ok(!report.includes("STALE"));
});
test("manual stop cancels pending reconnect",async()=>{
  const {state,sockets,timers}=run();
  await state.startGemini(state.session);
  sockets[0].onclose({code:1006});
  state.stopListening();
  assert.equal(timers.size,0);
});
test("retry limit and permanent errors end recovery",async()=>{
  const {state,sockets,retry,timers}=run();
  await state.startGemini(state.session);
  for(let i=0;i<6;i++){
    sockets[i].onclose({code:1011});
    if(i<5)await retry();
  }
  assert.equal(state.session,null);
  assert.equal(timers.size,0);
  const b=run();
  await b.state.startGemini(b.state.session);
  b.sockets[0].onclose({code:1008,reason:"quota"});
  assert.equal(b.state.session,null);
  assert.equal(b.timers.size,0);
});
test("v5 separates independent reconnect fragments and sends only recent context",async()=>{
  const {state,sockets,retry}=run();
  const bodies=[];
  state.authorizedFetch=async (_,opts)=>{
    assert.equal(opts.headers["Content-Type"],"application/json");
    bodies.push(opts.body);
    return Response.json({token:"fake",profile:"Coptic sermon v5.2",setup:{}});
  };
  await state.startGemini(state.session);
  sockets[0].emit({setupComplete:{}});
  sockets[0].emit({serverContent:{inputTranscription:{text:"ربنا"},outputTranscription:{text:"disrespect"}}});
  sockets[0].onclose({code:1011});
  await retry();
  assert.deepEqual(JSON.parse(bodies[0]),{source:"",translation:""});
  assert.deepEqual(JSON.parse(bodies[1]),{source:"ربنا",translation:"disrespect"});
  sockets[1].emit({setupComplete:{}});
  sockets[1].emit({serverContent:{inputTranscription:{text:"حنين"}}});
  sockets[1].emit({serverContent:{outputTranscription:{text:"He"}}});
  sockets[1].emit({serverContent:{outputTranscription:{text:"lp"}}});
  assert.ok(state.reviewText().includes("ربنا حنين"));
  assert.equal(state.transcript[0].text,"disrespect Help");
  assert.equal(state.joinAfterReconnect([{text:"hello"}],","),",");
  assert.equal(state.joinAfterReconnect([{text:"hello"}]," world")," world");
  assert.equal(state.recentContext({start:performance.now()-60000,source:[{seconds:0,text:"old"}],translation:[]}),null);
  assert.equal(state.recentContext({start:performance.now(),source:[{seconds:0,text:"x".repeat(900)}],translation:[]}).source.length,600);
  state.stopListening();
});
test("v5 keeps prayer spelling and quotation spacing consistent",()=>{
  const {state}=run();
  assert.equal(state.formatEnglish('Hallelujah! Halleluia. Alleluia.'),'Alleluia! Alleluia. Alleluia.');
  assert.equal(state.formatEnglish('The word" My yoke is easy."'), 'The word "My yoke is easy."');
  assert.equal(state.formatEnglish('He said, "Take My yoke, "and paused.'),'He said, "Take My yoke," and paused.');
  const current=state.session;
  let shown;
  state.pushCaptionChunk=text=>shown={isConnected:true,textContent:text};
  const write=state.captionWriter(current);
  write("Halle"); write("lujah.");
  assert.equal(shown.textContent,"Alleluia.");
});
test("v5 shows a break for likely restarts while retaining continuing phrases",()=>{
  const {state}=run();
  const lines=[{text:"while carrying your burden"}];
  assert.equal(state.resumeEnglish(lines," But if"),"… But if");
  assert.equal(state.resumeEnglish(lines,"alone")," alone");
  assert.equal(state.resumeEnglish(lines,","),",");
  assert.equal(state.resumeEnglish([{text:"He said."}],"You")," You");
  assert.equal(state.resumeEnglish([{text:"the Lord"}],"Jesus")," Jesus");
});

test("Gemini keeps Arabic in the source only, even across partial captions", async () => {
  const {state,sockets}=run();
  const current=state.session;
  const paints=[];
  state.pushCaptionChunk=text=>{paints.push(text);return {isConnected:true,set textContent(t){paints.push(t)}}};
  await state.startGemini(current);
  sockets[0].emit({setupComplete:{}});
  sockets[0].emit({serverContent:{inputTranscription:{text:"حياتنا حياة الصلاة"}}});
  for (const text of ["This حيا","تنا حَيَاةُ", " الصلاة\u200f", " is prayer."]) {
    sockets[0].emit({serverContent:{outputTranscription:{text}}});
  }
  assert.ok(paints.length);
  for (const paint of paints) assert.doesNotMatch(paint,/\p{Script_Extensions=Arabic}/u);
  assert.equal(state.transcript[0].text,"This [unclear] is prayer.");
  assert.equal(current.review.translation[0].text,"This [unclear] is prayer.");
  assert.equal(current.review.source[0].text,"حياتنا حياة الصلاة");
  assert.equal(state.geminiCaptionFilter()("John ٣:۱۶؟"),"John 3:16?");
});

test("Gemini marks separate gaps and preserves explicit markers and punctuation", () => {
  const filter = run().state.geminiCaptionFilter();
  assert.equal(filter(undefined), "");
  assert.equal(["Saint", "فلان", "،", " then ", "قال", "Amen."].map(filter).join(""),
    "Saint [unclear], then [unclear] Amen.");
  assert.equal([" [unc", "lear]", " today."].map(filter).join(""), " [unclear] today.");
});

function fullscreenCaptions() {
  const {state,timers}=run();
  const children=[];
  const stream={children,get lastElementChild(){return children.at(-1)},replaceChildren(){children.length=0}};
  const stage={};
  let press;
  Object.assign(state,{stage,captionStream:stream,getComputedStyle:()=>({lineHeight:"30px"}),
    document:{fullscreenElement:stage,addEventListener(_,fn){press=fn},
      createRange(){return {
        setStart(node,index){this.top=30*node.starts.filter(n=>n<=index).length},
        setEnd(){},getBoundingClientRect(){return {top:this.top}}
      }}},
    pushCaptionChunk(text){
      const chunk={dataset:{},textContent:text,firstChild:{starts:[0]},
        get isConnected(){return children.includes(this)},
        remove(){children.splice(children.indexOf(this),1)}};
      children.push(chunk);
      return chunk;
    }});
  vm.runInNewContext(section("function rowStarts(", "function updateCaptionDepth("),state);
  const write=state.captionWriter(state.session);
  return {state,children,timers,write,key:(key,extra={})=>press({key,preventDefault(){},...extra})};
}

test("fullscreen F filters two wrapped rows, logs the original and lets captions continue",async()=>{
  const {state,children,key}=fullscreenCaptions();
  await state.startGemini(state.session);
  const socket=state.session.socket;
  socket.emit({setupComplete:{}});
  const emit=text=>socket.emit({serverContent:{outputTranscription:{text}}});
  emit("First row Middle row Last row");
  children[0].firstChild.starts=[0,10,21];
  key("f",{repeat:true});
  key("c",{metaKey:true});
  state.document.fullscreenElement=null;
  key("F");key("C");
  assert.equal(children[0].textContent,"First row Middle row Last row");
  state.document.fullscreenElement=state.stage;
  key("F");key("f");
  emit(" Next");
  assert.deepEqual(children.map(c=>c.textContent),["First row","[unclear]","Next"]);
  key("c");
  assert.equal(children.length,0);
  assert.equal(state.transcript[0].text,"First row Middle row Last row Next");
  assert.match(state.reviewText(),/First row Middle row Last row Next/);
  assert.match(state.reviewText(),/Manually filtered to \[unclear\]: "Middle row Last row"/);
});

test("F spans two paragraphs and C discards the screen backlog only",()=>{
  const {state,children,timers,write,key}=fullscreenCaptions();
  state.pushCaptionChunk("Older");
  state.pushCaptionChunk("Previous");
  write("Latest. Waiting.");
  key("f");
  assert.deepEqual(children.map(c=>c.textContent),["Older","[unclear]"]);
  key("C");
  assert.equal(timers.size,0);
  write(" Fresh");
  assert.deepEqual(children.map(c=>c.textContent),["Fresh"]);
  assert.equal(state.transcript[0].text,"Latest. Waiting. Fresh");
});

async function smartSession() {
  const {state,sockets,timers} = run();
  const nodes = [];
  state.pushCaptionChunk = text => {
    const node = {isConnected:true,dataset:{},textContent:text};
    nodes.push(node);
    return node;
  };
  await state.startGemini(state.session,true);
  sockets[0].emit({setupComplete:{}});
  function speak(text) {
    sockets[0].emit({serverContent:{inputTranscription:{text:"ربنا مش بينسانا"},
      outputTranscription:{text}}});
  }
  function tick(delay) {
    const [id,timer] = [...timers].find(([,t])=>t.delay===(delay ?? 1500));
    timers.delete(id);
    return timer.fn();
  }
  return {state,nodes,speak,tick,timers};
}
test("SmartFilter reviews new captions once, keeps the original and preserves patches as speech continues",async()=>{
  const {state,nodes,speak,tick}=await smartSession();
  let calls=0;
  state.authorizedFetch=async(path,options)=>{
    calls++;
    assert.equal(path,"/api/smartfilter");
    assert.deepEqual(JSON.parse(options.body).captions,["God forgets us"]);
    return Response.json({patches:[{id:0,original:"forgets",replacement:"never forgets"}]});
  };
  await tick();
  assert.equal(calls,0);
  speak("God forgets us");
  assert.equal(nodes[0].textContent,"God forgets us");
  await tick();
  await tick();
  assert.equal(calls,1);
  speak(" even now.");
  assert.equal(nodes[0].textContent,"God never forgets us even now.");
  assert.match(state.reviewText(),/God forgets us/);
  assert.match(state.reviewText(),/never forgets/);
});
test("quota pauses only the affected reviewer",async()=>{
  const {state,nodes,speak,tick,timers}=await smartSession();
  state.authorizedFetch=async()=>new Response(null,{status:429});
  speak("God");
  await tick();
  assert.ok([...timers.values()].some(t=>t.delay===60000));
  speak(" loves us.");
  assert.equal(nodes[0].textContent,"God loves us.");
  assert.match(state.reviewText(),/quota reached/);
});
test("display resets invalidate in-flight SmartFilter edits",async()=>{
  const {state,nodes,speak,tick}=await smartSession();
  speak("God forgets us");
  state.authorizedFetch=async()=>Response.json({patches:[{id:0,original:"forgets",replacement:"never forgets"}]});
  const request=tick();
  state.session.resetDisplay(true);
  await request;
  assert.equal(nodes[0].textContent,"God forgets us");
});

test("a pending or failed reviewer never blocks the socket or subsequent captions",async()=>{
  const {state,nodes,speak,tick}=await smartSession();
  let fail;
  state.authorizedFetch=()=>new Promise((_,reject)=>{fail=reject});
  speak("God");
  const request=tick();
  speak(" loves");
  assert.equal(nodes[0].textContent,"God loves");
  fail(new Error("timeout"));
  await request;
  speak(" us.");
  assert.equal(nodes[0].textContent,"God loves us.");
  assert.equal(state.session.controller.signal.aborted,false);
});
test("a longer correction cannot split the original Gemini stream",async()=>{
  const {state,nodes,speak,tick}=await smartSession();
  const original="God forgets us " + "today ".repeat(14).trimEnd();
  speak(original);
  state.authorizedFetch=async()=>Response.json({patches:[{id:0,original:"forgets",replacement:"does not ever forget"}]});
  await tick();
  speak(" now.");
  assert.equal(nodes[0].textContent,original.replace("forgets","does not ever forget")+" now.");
  assert.equal(state.transcript[0].text,original+" now.");
});

test("corrected copy and export retain original speech separately across display resets",async()=>{
  const {state,speak,tick}=await smartSession();
  state.authorizedFetch=async()=>Response.json({patches:[{id:0,original:"forgets",replacement:"never forgets"}]});
  speak("God forgets us.");
  await tick();
  state.session.resetDisplay(true);
  speak("God forgets us.");
  state.authorizedFetch=async()=>Response.json({patches:[]});
  await tick();
  assert.equal(state.transcript[0].corrected(),"God never forgets us. God forgets us.");
  assert.match(state.reviewText(),/SmartFilter English\nGod never forgets us\. God forgets us\./);
  assert.match(state.reviewText(),/English translation\n.*God forgets us\. God forgets us\./);
  assert.match(state.reviewText(),/applied 0 of 0 edits/);
});

test("v3 rechecks a previous caption with new context and expires it after 12 seconds",async()=>{
  const {state,nodes,speak,tick,timers}=await smartSession();
  let now=state.session.review.start;
  state.performance={now:()=>now};
  const batches=[];
  state.authorizedFetch=async(path,options)=>{
    const {captions}=JSON.parse(options.body);
    batches.push(captions);
    return Response.json(batches.length===2
      ? {patches:[{id:0,original:"David",replacement:"Moses"}]}
      : {patches:[],rejected:[{id:0,reason:"ambiguous match"}]});
  };
  const first="We heard the story about the prophet David and how he rescued the people of Israel when they were trapped";
  speak(first+" at the shore");
  const [id,paint]=[...timers].find(([,t])=>t.delay===170);
  timers.delete(id);
  paint.fn();
  now+=4000;
  await tick();
  assert.equal(batches[0].length,2);
  now+=4000;
  speak(" by parting the Red Sea.");
  await tick();
  assert.match(batches[1][0],/David/);
  assert.match(batches[1][1],/Red Sea/);
  assert.match(nodes[0].textContent,/Moses/);
  assert.match(state.transcript[0].corrected(),/Moses/);
  assert.match(state.transcript[0].text,/David/);
  now+=4000;
  await tick();
  assert.equal(batches.length,2);
  now+=1;
  speak(" Then");
  await tick();
  assert.ok(batches[2].every(text=>!text.includes("Moses")));
  assert.match(state.reviewText(),/SmartFilter #2 submitted .*David.*Red Sea/);
  assert.match(state.reviewText(),/rejected .*ambiguous match/);
});

test("v3 ignores an edit that expires while the request is in flight",async()=>{
  const {state,nodes,speak,tick}=await smartSession();
  let now=state.session.review.start;
  state.performance={now:()=>now};
  state.authorizedFetch=async()=>{
    now+=2000;
    return Response.json({patches:[{id:0,original:"forgets",replacement:"never forgets"}]});
  };
  speak("God forgets us.");
  now+=11000;
  await tick();
  assert.equal(nodes[0].textContent,"God forgets us.");
  assert.match(state.reviewText(),/skipped caption 0/);
});

test("SmartFilter applies the newest eligible caption first at the 12-second boundary",async()=>{
  const {state,nodes,speak,tick,timers}=await smartSession();
  let now=state.session.review.start;
  state.performance={now:()=>now};
  speak("First. Second.");
  const [id,paint]=[...timers].find(([,t])=>t.delay===170);
  timers.delete(id);
  paint.fn();
  const order=[];
  const patch=state.session.patchCaption;
  state.session.patchCaption=(node,text)=>{order.push(nodes.indexOf(node)); patch(node,text)};
  state.authorizedFetch=async()=>Response.json({patches:[
    {id:0,original:"First",replacement:"Earlier"},
    {id:1,original:"Second",replacement:"Latest"}
  ]});
  now+=12000;
  await tick();
  assert.deepEqual(order,[1,0]);
  assert.equal(state.transcript[0].corrected(),"Earlier. Latest.");
});

test("GLM cannot overwrite a faster Flash correction or undo it later",async()=>{
  const {state,speak,nodes,tick}=await smartSession();
  let finish;
  const calls=[];
  const patch=(original,replacement)=>Response.json({patches:[{id:0,original,replacement}]});
  state.authorizedFetch=async(path,options)=>{
    calls.push(JSON.parse(options.body).reviewer);
    if (calls.length===1) return new Promise(resolve=>{finish=resolve});
    if (calls.length===2) return patch("Moses","Noah");
    return patch("Noah","Moses");
  };
  speak("Moses built");
  const slow=tick(1500);
  await tick();
  speak(" the ark");
  await tick();
  finish(patch("built","made"));
  await slow;
  speak(" for his family.");
  await tick(1500);
  assert.deepEqual(calls,["glm","flash","glm"]);
  assert.equal(nodes[0].textContent,"Noah built the ark for his family.");
  assert.match(state.reviewText(),/skipped conflicting correction/);
});

test("one clock rotates GLM, GLM, Flash and skips unchanged text across both reviewers",async()=>{
  const {state,speak,tick,timers}=await smartSession();
  const calls=[];
  state.authorizedFetch=async(path,options)=>{
    calls.push(JSON.parse(options.body).reviewer);
    return Response.json({patches:[],inputTokens:300,outputTokens:20});
  };
  for (const word of ["God"," loves"," us"," and"," forgives"," us."]) {
    speak(word);
    assert.equal([...timers.values()].filter(t=>t.delay===1500).length,1);
    await tick();
  }
  for (let i=0;i<3;i++) await tick();
  assert.deepEqual(calls,["glm","glm","flash","glm","glm","flash"]);
  assert.match(state.reviewText(),/estimated session neurons 3/);
  state.session.controller.abort();
  assert.ok(![...timers.values()].some(t=>t.delay===1500));
});

test("GLM quota leaves Flash and the live stream active",async()=>{
  const {state,speak,tick,nodes}=await smartSession();
  state.authorizedFetch=async(path,options)=>JSON.parse(options.body).reviewer==="glm"
    ? new Response(null,{status:429})
    : Response.json({patches:[{id:0,original:"forgets",replacement:"never forgets"}]});
  speak("God forgets us");
  await tick();
  await tick();
  await tick();
  speak(" even now.");
  assert.equal(nodes[0].textContent,"God never forgets us even now.");
});

test("temporary GLM quota keeps Flash active and automatically resumes GLM",async()=>{
  const {state,speak,tick,timers}=await smartSession();
  const calls=[];
  state.authorizedFetch=async(path,options)=>{
    calls.push(JSON.parse(options.body).reviewer);
    if(calls.length===1) return Response.json({retrySeconds:7},{status:429});
    return Response.json({patches:[]});
  };
  speak("God");
  await tick();
  await tick();
  await tick();
  assert.ok([...timers.values()].some(t=>t.delay===1500));
  speak(" loves us");
  await tick();
  await tick(7000);
  assert.deepEqual(calls,["glm","flash"]);
  await tick();
  assert.deepEqual(calls,["glm","flash","glm"]);
  assert.match(state.reviewText(),/glm review resumed/);
});
test("confirmed daily exhaustion stops only Flash for the session",async()=>{
  const {state,speak,tick,timers}=await smartSession();
  const calls=[];
  state.authorizedFetch=async(_,options)=>{
    const {reviewer}=JSON.parse(options.body);
    calls.push(reviewer);
    return reviewer==="flash" ? Response.json({daily:true},{status:429}) : Response.json({patches:[]});
  };
  await tick();
  await tick();
  speak("God");
  await tick();
  assert.match(state.reviewText(),/flash daily quota reached/);
  await tick();
  speak(" loves");
  await tick();
  speak(" us");
  await tick();
  assert.deepEqual(calls,["flash","glm","glm","glm"]);
  assert.equal(state.session.controller.signal.aborted,false);
});

test("GLM caps at three, releases a slot, and ignores an older conflicting response",async()=>{
  const {state,speak,tick,nodes}=await smartSession();
  const replies=[];
  state.authorizedFetch=async(path,options)=>{
    if (JSON.parse(options.body).reviewer==="flash") return Response.json({daily:true},{status:429});
    return new Promise(resolve=>replies.push(resolve));
  };
  await tick();
  await tick();
  speak("Moses");
  await tick();
  const requests=[tick()];
  for (const part of [" built"," the ark"]) {
    speak(part);
    requests.push(tick(1500));
  }
  speak(" for his family.");
  await tick(1500);
  assert.equal(replies.length,3);
  assert.equal(nodes[0].textContent,"Moses built the ark for his family.");
  replies[2](Response.json({patches:[{id:0,original:"Moses",replacement:"Noah"}]}));
  await requests[2];
  requests.push(tick(1500));
  assert.equal(replies.length,4);
  replies[0](Response.json({patches:[{id:0,original:"Moses",replacement:"David"}]}));
  for (const i of [1,3]) replies[i](Response.json({patches:[]}));
  await Promise.all(requests);
  assert.equal(nodes[0].textContent,"Noah built the ark for his family.");
});

test("an older failure cannot trigger a redundant Flash review after newer success",async()=>{
  const {state,speak,tick}=await smartSession();
  let finish, calls=0;
  state.authorizedFetch=async()=>++calls===1
    ? new Promise(resolve=>{finish=resolve}) : Response.json({patches:[]});
  speak("God");
  const pending=tick();
  speak(" loves us.");
  await tick();
  finish(new Response(null,{status:502}));
  await pending;
  await tick();
  assert.equal(calls,2);
});

test("a late GLM response cannot change a caption after another request triggers cooldown",async()=>{
  const {state,speak,tick,nodes}=await smartSession();
  let finish;
  state.authorizedFetch=()=>new Promise(resolve=>{finish=resolve});
  speak("God forgets");
  const pending=tick(1500);
  speak(" us.");
  state.authorizedFetch=async()=>Response.json({retrySeconds:30},{status:429});
  await tick(1500);
  finish(Response.json({patches:[{id:0,original:"forgets",replacement:"never forgets"}]}));
  await pending;
  assert.equal(nodes[0].textContent,"God forgets us.");
});

test("late corrections cannot duplicate newly streamed words",async()=>{
  const {state,speak,tick,nodes}=await smartSession();
  let finish;
  state.authorizedFetch=()=>new Promise(resolve=>{finish=resolve});
  speak("Peter denied Christ four");
  const request=tick();
  speak(" times.");
  finish(Response.json({patches:[{id:0,original:"four",replacement:"three times"}]}));
  await request;
  assert.equal(nodes[0].textContent,"Peter denied Christ four times.");
  assert.match(state.reviewText(),/overlapping continuation/);
});

test("a removed caption cancels both halves of a linked correction",async()=>{
  const {state,speak,tick,nodes,timers}=await smartSession();
  speak("First. Second.");
  const [id,paint]=[...timers].find(([,t])=>t.delay===170);
  timers.delete(id);
  paint.fn();
  state.authorizedFetch=async()=>Response.json({patches:[
    {id:0,original:"First",replacement:"Earlier",context:[0,1]},
    {id:1,original:"Second",replacement:"Latest",context:[0,1]}
  ]});
  const request=tick();
  nodes[0].isConnected=false;
  await request;
  assert.equal(nodes[1].textContent,"Second.");
});

test("both reviewers keep an offscreen sentence beginning as read-only context",async()=>{
  const {state,speak,tick,nodes,timers}=await smartSession();
  const beginning="And sometimes one of us thinks that God is not able to forgive him, and that his sins are greater than God's";
  speak(beginning+" mercy.");
  const [id,timer]=[...timers].find(([,t])=>t.delay===170);
  timers.delete(id);
  timer.fn();
  nodes[0].isConnected=false;
  const requests=[];
  state.authorizedFetch=async(_,options)=>{
    requests.push(JSON.parse(options.body));
    return Response.json({patches:[]});
  };
  await tick();
  await tick();
  state.session.trackCaption(nodes[1]);
  await tick();
  assert.deepEqual(requests.map(r=>r.reviewer),["glm","flash"]);
  for(const request of requests){
    assert.equal(request.preceding,beginning);
    assert.deepEqual(request.captions,["mercy."]);
  }
});

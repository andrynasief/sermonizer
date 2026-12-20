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
    performance, AbortController, TextDecoder, btoa, transcript:[], reviewButton:{}, copyButton:{},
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

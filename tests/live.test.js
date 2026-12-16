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
    async authorizedFetch(){return Response.json({token:"test"+(++state.tokenCount),profile:"Coptic sermon v5",setup:{}})},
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
    return Response.json({token:"fake",profile:"Coptic sermon v5",setup:{}});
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

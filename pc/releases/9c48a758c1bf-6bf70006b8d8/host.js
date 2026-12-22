"use strict";
(async function () {
  const $ = id => document.getElementById(id);
  const screen = $("screen"), draft = $("draft"), choices = $("choices"), status = $("status");
  const enc = new TextEncoder(), dec = new TextDecoder("utf-8", {fatal:true});
  const roles = new Set(["plain","title","narration","object","exit","prompt","input","success","error","muted"]);
  const append = (value, role="plain") => {
    const span = document.createElement("span");
    span.className = roles.has(role) ? role : "plain";
    span.textContent = value;
    screen.append(span);
  };
  let api, mem, admitted = false, failed = false;
  const report = msg => { status.textContent = msg; };
  const trim = () => {
    while (screen.childNodes.length > 5000) screen.firstChild.remove();
    screen.scrollTop = screen.scrollHeight;
  };
  function controls() {
    const active = !failed && !!api && api.web_active() === 1;
    for (const id of ["draft","send","complete","help"]) $(id).disabled = !active;
    $("resume").disabled = failed || !admitted || active;
    $("save").disabled = failed || !admitted;
    $("open").disabled = $("reset").disabled = !api || failed;
  }
  function output() {
    const len = api.web_output_length();
    return new Uint8Array(mem.memory.buffer, api.web_output(), len).slice();
  }
  function input(bytes) {
    if (bytes.length > api.web_input_limit()) throw Error("Input exceeds the 1 MiB specimen limit.");
    new Uint8Array(mem.memory.buffer, api.web_input(), bytes.length).set(bytes);
    return bytes.length;
  }
  function render() {
    const events = JSON.parse(dec.decode(output()));
    for (const event of events || []) {
      for (const span of event.spans || []) append(span.text, span.role);
      if (event.newline) screen.append(document.createTextNode("\n"));
    }
    trim();
  }
  function fatal(err) {
    failed = true; choices.replaceChildren();
    report("Runtime stopped: " + err.message + ". Reload to restart. Unsaved memory may be lost.");
    for (const id of ["draft","send","complete","help","resume","save","open","reset"]) $(id).disabled=true;
  }
  function call(fn) {
    if (failed) return;
    try { fn(); controls(); } catch (err) { fatal(err); }
  }
  function open(bytes) {
    if (bytes.length > api.web_input_limit()) { report("World exceeds the 1 MiB limit."); return; }
    if (api.web_open(input(bytes)) !== 1) { report("World admission or attachment refused."); return; }
    admitted = true; screen.replaceChildren(); choices.replaceChildren(); render();
    report("World admitted. Try look, help, pet marmalade, or /dig east New Room."); controls(); draft.focus();
  }
  async function demo() {
    const r = await fetch("demo.json");
    if (!r.ok) throw Error("Demo unavailable (HTTP " + r.status + ")");
    open(new Uint8Array(await r.arrayBuffer()));
  }
  function submit(command) {
    if (!command.trim()) return;
    const bytes=enc.encode(command);
    if (bytes.length>4096) { report("Command exceeds 4096 bytes."); return; }
    choices.replaceChildren(); append("> "+command+"\n","input");
    if (api.web_submit(input(bytes)) !== 1) { report("Command or output refused; do not replay automatically."); trim(); return; }
    render(); report("Ready."); draft.value=""; draft.focus();
  }
  function complete() {
    // Crawler's range is UTF-8 bytes, not JS UTF-16 indices. EOL only.
    if (draft.selectionEnd!==draft.value.length || draft.selectionStart!==draft.selectionEnd) {
      report("Move caret to the end to request suggestions."); return;
    }
    const original=draft.value, bytes=enc.encode(original);
    if (bytes.length>4096 || api.web_complete(input(bytes))!==1) { report("Completion unavailable."); return; }
    const result=JSON.parse(dec.decode(output()));
    choices.replaceChildren();
    for (const choice of result.choices || []) {
      const b=document.createElement("button");
      b.type="button"; b.textContent=choice.label; b.title=choice.detail;
      b.onclick=()=>{ if(draft.value!==original)return;
        draft.value=dec.decode(bytes.slice(0,result.start))+choice.insert+dec.decode(bytes.slice(result.end));
        choices.replaceChildren(); draft.focus(); draft.setSelectionRange(draft.value.length,draft.value.length);
      };
      choices.append(b);
    }
    report(choices.childNodes.length ? "Select a suggestion; Enter submits." : "No suggestions.");
  }
  // Deliberately only runs on the bundled public demo, before a user
  // opens a local world. It tests the wasm exports, not JS game logic.
  function browserWitness() {
    const expect=(ok,label)=>{if(!ok)throw Error("WEB0 witness: "+label);};
    const ask=command=>{
      expect(api.web_submit(input(enc.encode(command)))===1,command);
      return (JSON.parse(dec.decode(output()))||[]).flatMap(e=>(e.spans||[]).map(s=>s.text)).join(" ");
    };
    const snapshot=()=>{
      expect(api.web_export_world()===1,"encode world");
      return output();
    };
    expect(api.web_active()===1,"linked client");
    expect(ask("look").includes("The Traveller's Desk"),"initial room");
    expect(ask("read handbook welcome").includes("Type help"),"named knowledge");
    expect(api.web_complete(input(enc.encode("read handbook wel")))===1,"completion");
    expect(JSON.parse(dec.decode(output())).choices.some(c=>c.label==="welcome"),"knowledge topic choice");
    for(let i=0;i<6;i++)ask("pet marmalade");
    expect(ask("pet marmalade").includes("HSSSSS!"),"conditional verb");
    ask("/dig north Workshop");
    ask("north");
    const saved=snapshot(), data=JSON.parse(dec.decode(saved));
    expect(data.rooms[data.player.room].name==="Workshop","authored room and travel");
    expect(data.things.find(t=>t.keyword==="marmalade").axes.find(a=>a.name==="annoyance").value===70,"authored axis state");
    expect(api.web_open(input(enc.encode("{}")))===0 && api.web_active()===1,"invalid import preserves live client");
    expect(api.web_open(input(saved))===1,"reopen exact exported bytes");
    const round=JSON.parse(dec.decode(snapshot()));
    expect(round.player.room===data.player.room && round.turn===data.turn,"reopened position and turn");
    expect(round.things.find(t=>t.keyword==="marmalade").axes.find(a=>a.name==="annoyance").value===70,"reopened mood");
    expect(ask("exit").includes("World retained"),"detach");
    expect(api.web_active()===0 && api.web_resume()===1,"reattach");
    append("\nWEB0 BROWSER PASS: knowledge, completion, conditions, authoring, snapshot roundtrip, invalid refusal, detach/attach.\n","success");
    render();report("WEB0 BROWSER PASS. This is a disposable witness world; New demo restores the public specimen.");
    controls();
  }
  try {
    mem=new odin.WasmMemoryInterface();
    mem.setIntSize(4);
    const r=await fetch("stein.wasm");
    if(!r.ok) throw Error("WASM unavailable (HTTP "+r.status+")");
    // Keep the runtime alive between explicit host calls. runWasm without
    // a step callback invokes _end immediately, which is not our lifecycle.
    const result=await WebAssembly.instantiate(await r.arrayBuffer(),odin.setupDefaultImports(mem,null,mem.memory));
    api=result.instance.exports; mem.setExports(api);
    if (!api.memory || !api._start) throw Error("Expected an exported-memory Odin module");
    mem.setMemory(api.memory); api._start();
    await demo(); controls();
    if (new URLSearchParams(location.search).get("test")==="1") browserWitness();
    $("command").onsubmit=e=>{e.preventDefault();call(()=>submit(draft.value));};
    $("complete").onclick=()=>call(complete);
    draft.onkeydown=e=>{if(e.key==="Tab"){e.preventDefault();call(complete);}};
    draft.oninput=()=>choices.replaceChildren();
    $("help").onclick=()=>call(()=>submit("help"));
    $("resume").onclick=()=>call(()=>{if(api.web_resume()===1){render();draft.focus();report("Ready.");}else report("Attach refused.");});
    $("save").onclick=()=>call(()=>{
      if(api.web_export_world()!==1){report("World export refused.");return;}
      const url=URL.createObjectURL(new Blob([output()],{type:"application/json"}));
      const a=document.createElement("a");a.href=url;a.download="stein-world.json";a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      report("World download requested. Keep the file to reopen it.");
    });
    $("open").onclick=()=>{$("file").click();};
    $("file").onchange=async()=>{
      const f=$("file").files[0];$("file").value="";
      if(!f || (admitted&&!confirm("Replace the current in-memory world? Download it first to keep your changes.")))return;
      if(f.size>api.web_input_limit()){report("File exceeds the 1 MiB limit.");return;}
      try{const bytes=new Uint8Array(await f.arrayBuffer());call(()=>open(bytes));}catch(err){report("File read failed: "+err.message);}
    };
    $("reset").onclick=async()=>{if(admitted&&!confirm("Start a fresh demo? Download your current world first."))return;try{await demo();}catch(err){fatal(err);}};
    window.addEventListener("beforeunload",e=>{if(admitted&&!failed){e.preventDefault();e.returnValue="";}});
  } catch(err) { fatal(err); }
})();
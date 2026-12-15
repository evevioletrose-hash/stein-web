"use strict";
(async function () {
  const $=id=>document.getElementById(id), canvas=$("face"), status=$("status");
  const ctx=canvas.getContext("2d",{alpha:false});
  const enc=new TextEncoder(), dec=new TextDecoder();
  let mem,api,ready=false,admitted=false,failed=false,initializing=true;
  const booting=()=>ready&&api.face_boot_phase()!==0;
  const params=new URLSearchParams(location.search);
  const editionPath=params.get("edition"),bundlePath=params.get("bundle");
  const netTesting=params.get("nettest")==="1";
  const bootTesting=params.get("boottest")==="1",badBundle=params.get("bad");
  const personalTesting=params.get("personaltest")==="1";
  const cacheTesting=params.get("cachetest")==="1",cachedPin=params.get("cached");
  const cachedBytes=new Map(); // at most one original envelope per resident slot
  const CACHE_DB="stein.ygg.cache.v1",CACHE_LIMIT=16;
  let cacheRows=[];
  const toolbarTesting=params.get("toolbartest")==="1";
  const selectionTesting=params.get("selectiontest")==="1";
  const panelOpen=()=>!$("host-panel").hidden;
  let loadingBundle=false,bundleReceipt="",launchSlot=0;
  const otherBundle=params.get("other");
  let edition=null,editionBase=null,themeSerial=0;
  const keyCodes={Enter:256,Tab:257,Escape:258,ArrowUp:259,ArrowDown:260,ArrowLeft:261,ArrowRight:262,Home:263,End:264,Backspace:265,Delete:266,PageUp:267,PageDown:268,F1:269,F2:274,F4:270,F10:271,F3:272};
  const report=(msg,error=false)=>{status.textContent=msg;status.classList.toggle("error",error);};
  function controls(){
    const active=ready&&!failed&&!loadingBundle&&api.web_active()===1;
    const boot=booting();
    for(const b of document.querySelectorAll("[data-key]"))b.disabled=!active||(boot&&!["256","258"].includes(b.dataset.key));
    $("resume").disabled=!ready||failed||loadingBundle||!admitted||active;
    $("save").disabled=!ready||failed||loadingBundle||!admitted||boot;
    $("open").disabled=$("reset").disabled=!ready||failed||loadingBundle||boot;
    $("theme").disabled=boot||loadingBundle||(ready&&api.net_computer_title()===1);
    if(edition) $("resume").hidden=active||!admitted;
    const busy=!ready||failed||loadingBundle||boot;
    $("bundle-fetch").disabled=busy;
    const slot=Number($("bundle-shelf").value);
    $("bundle-shelf").disabled=busy;
    $("bundle-inspect").disabled=busy||!slot;
    $("bundle-drop").disabled=busy||!slot;
    $("bundle-boot").disabled=busy||!slot||api.net_slot_world(slot)!==1;
    $("cache-remember").disabled=busy||!slot||!cachedBytes.has(slot);
    const cached=!!$("cache-shelf").value;
    $("cache-shelf").disabled=busy;
    $("cache-mount").disabled=busy||!cached;
    $("cache-forget").disabled=busy||!cached;
    $("cache-link").disabled=busy||!cached;
    const personal=!busy&&api.personal_available()===1;
    for(const id of ["personal-save","personal-load","personal-download","personal-open"])$(id).disabled=!personal;
  }
  function fail(err){failed=true;report("FACE stopped: "+err.message+". Reload to recover; unsaved memory may be lost.",true);controls();}
  function bytesIn(bytes){
    if(bytes.length>api.web_input_limit())throw Error("Input exceeds 1 MiB.");
    const ptr=api.web_input();
    new Uint8Array(mem.memory.buffer,ptr,bytes.length).set(bytes);
    return bytes.length;
  }
  function bytesOut(){
    const ptr=api.web_output(),length=api.web_output_length();
    return new Uint8Array(mem.memory.buffer,ptr,length).slice();
  }
  // A WASM call may grow linear memory and detach its previous ArrayBuffer.
  // Obtain the buffer AFTER all exports return; copy snapshots before any
  // subsequent WASM call. Never retain a borrowed view across calls.
  function frameSnapshot(){
    const ptr=api.face_pixels(),w=api.face_width(),h=api.face_height();
    return new Uint8Array(mem.memory.buffer,ptr,w*h*4).slice();
  }
  function paint(){
    if(initializing)return;
    const ptr=api.face_pixels(),w=api.face_width(),h=api.face_height();
    const pixels=new Uint8ClampedArray(mem.memory.buffer,ptr,w*h*4);
    ctx.imageSmoothingEnabled=false;
    ctx.putImageData(new ImageData(pixels,w,h),0,0);
  }
  function call(fn){
    if(!ready||failed||loadingBundle)return;
    try{fn();paint();controls();}catch(err){fail(err);}
  }
  function key(code){call(()=>{const was=booting();api.face_key(code);if(was&&!booting())report("Click screen to type.");});takeToolbar();}
  function focus(){
    if(panelOpen()){
      if(!$("host-panel").contains(document.activeElement))$("panel-close").focus({preventScroll:true});
      return;
    }
    canvas.focus({preventScroll:true});
  }
  function closePanel(){
    $("host-panel").hidden=true;delete document.body.dataset.tools;
    canvas.inert=false;
    api.face_toolbar_close();paint();focus();
  }
  function showPanel(action){
    if(action<1||action>5||loadingBundle||booting())return;
    cancelPointer();
    $("panel-title").textContent=["","World","Library","Personal","Keyboard","Display"][action];
    for(const group of document.querySelectorAll("[data-panel]"))group.hidden=Number(group.dataset.panel)!==action;
    $("host-panel").hidden=false;document.body.dataset.tools="true";
    canvas.inert=true;controls();paint();$("panel-close").focus({preventScroll:true});
  }
  function takeToolbar(){if(ready&&!failed){const action=api.face_toolbar_take();if(action)showPanel(action);}}
  let pointerId=null,pointerObserved=false,buttonObserved=false,wheelObserved=false,cancelObserved=false,lastBox="";
  function pointerSample(clientX,clientY,down,focused,wheel=0){
    const r=canvas.getBoundingClientRect(),w=api.face_width(),h=api.face_height();
    const boxKey=[r.left,r.top,r.width,r.height].join(",");
    if(lastBox!==boxKey){
      if(lastBox!=="")api.face_pointer(0,0,0,0,0,0,0);
      lastBox=boxKey;
      const scale=Math.min(r.width/w,r.height/h);
      console.info("BIAS0 BROWSER VIEWPORT: CSS box",r.width,r.height,
        "logical",w,h,"content", (r.width-w*scale)/2,(r.height-h*scale)/2,w*scale,h*scale);
    }
    const changed=api.face_pointer(clientX-r.left,clientY-r.top,r.width,r.height,wheel,down?1:0,focused?1:0);
    return changed;
  }
  function cancelPointer(event){
    if(!ready||failed)return;
    if(event?.isTrusted&&!cancelObserved){cancelObserved=true;console.info("BIAS0 BROWSER: observed cancellation signal");}
    const id=pointerId;pointerId=null;
    const changed=api.face_pointer(0,0,0,0,0,0,0);
    if(changed===1)paint();
    if(id!==null&&canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
  }
  function pointerEvent(e){
    if(!ready||failed||loadingBundle||panelOpen()||e.pointerType!=="mouse")return;
    if(pointerId!==null&&e.pointerId!==pointerId)return;
    if(e.isTrusted&&!pointerObserved){
      pointerObserved=true;console.info("BIAS0 BROWSER: observed mouse-class pointer; physical identity unknown");
    }
    try{
      if(e.type==="pointerdown"){
        if(e.button!==0)return;
        e.preventDefault();focus();
        pointerId=e.pointerId;
        try{canvas.setPointerCapture(pointerId);}
        catch(_){cancelPointer();report("Pointer capture unavailable; keyboard remains available.",true);return;}
      }
      const changed=pointerSample(e.clientX,e.clientY,(e.buttons&1)!==0,document.hasFocus()&&document.activeElement===canvas);
      if(e.isTrusted&&!buttonObserved&&(api.face_pointer_flags()&6)!==0){
        buttonObserved=true;console.info("BIAS0 BROWSER: observed logical primary transition");
      }
      if(changed===1)paint();
      if(e.type==="pointerup"&&e.button===0&&pointerId!==null){
        const id=pointerId;pointerId=null;
        if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
      }
      takeToolbar();
    }catch(err){cancelPointer();fail(err);}
  }
  function pointerWitness(expect){
    const r=canvas.getBoundingClientRect(),w=api.face_width(),h=api.face_height();
    const scale=Math.min(r.width/w,r.height/h),left=(r.width-w*scale)/2,top=(r.height-h*scale)/2;
    api.face_pointer(0,0,0,0,0,0,0);
    pointerSample(r.left+left+368*scale,r.top+top+198*scale,false,true);
    expect((api.face_pointer_flags()&33)===33&&Math.abs(api.face_pointer_x()-368)<.001&&Math.abs(api.face_pointer_y()-198)<.001,"CSS viewport transform");
    pointerSample(r.left+left+368*scale,r.top+top+198*scale,true,true);
    expect((api.face_pointer_flags()&3)===3,"logical primary press");
    pointerSample(r.right+10,r.bottom+10,false,true);
    expect((api.face_pointer_flags()&5)===4,"captured outside release");
    api.face_pointer(0,0,0,0,0,0,0);
    expect((api.face_pointer_flags()&8)===8,"focus cancellation");
    api.face_pointer(0,0,1200,1000,0,0,1);
    expect((api.face_pointer_flags()&1)===0,"letterbox rejection");
    api.face_pointer(0,0,0,0,0,0,0);
    console.info("BIAS0 BROWSER POINTER PASS: actual CSS box transform, press, outside release, cancel, letterbox (synthetic input).");
  }
  function open(bytes){
    if(bytes.length>api.web_input_limit()){report("World exceeds the 1 MiB limit.",true);return;}
    if(api.face_open(bytesIn(bytes))!==1){report("World admission or attachment refused.",true);return;}
    admitted=true;document.title=edition?edition.title:"STEIN / TERMINUS";paint();controls();report(edition?"Click screen to type.":"FACE / browser specimen · Click screen to type.");focus();
  }
  // A web edition admits only bounded same-origin, relative public resources.
  function resource(base,path){
    if(typeof path!=="string"||! /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.json$/.test(path))throw Error("Invalid edition resource path");
    const url=new URL(path,base);
    if(url.origin!==location.origin)throw Error("Cross-origin edition resource");
    return url;
  }
  async function bounded(url,limit,signal){
    const r=await fetch(url,{credentials:"omit",redirect:"error",cache:"no-cache",referrerPolicy:"no-referrer",signal});
    if(!r.ok||!r.body)throw Error("Resource unavailable: "+r.status);
    const reader=r.body.getReader(),chunks=[];let size=0;
    try{
      while(true){const {done,value}=await reader.read();if(done)break;
        size+=value.length;if(size>limit){await reader.cancel();throw Error("Resource exceeds limit");}
        chunks.push(value);}
    }finally{reader.releaseLock();}
    const bytes=new Uint8Array(size);let at=0;
    for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}
    return bytes;
  }
  async function selectTheme(index){
    const serial=++themeSerial;
    if(index===-1){
      if(api.face_theme(0)!==1)throw Error("Default theme refused");
      document.documentElement.style.removeProperty("--edition-bg");
      document.documentElement.style.removeProperty("--edition-panel");
      document.documentElement.style.removeProperty("--edition-accent");
      document.documentElement.style.removeProperty("--edition-text");
      paint();return;
    }
    const theme=edition.themes[index];
    const palette=await bounded(resource(editionBase,theme.palette),65536);
    if(serial!==themeSerial||failed)return;
    const prefix=enc.encode(theme.roles.join("\n")+"\n"),payload=new Uint8Array(prefix.length+palette.length);
    payload.set(prefix);payload.set(palette,prefix.length);
    if(api.face_theme(bytesIn(payload))!==1)throw Error("Native palette or theme refused");
    // Read native rendered pixels for the background; other browser chrome
    // stays deliberately neutral until semantic theme roles are exported.
    paint();
    const pixelPtr=api.face_pixels();
    const px=new Uint8Array(mem.memory.buffer,pixelPtr,4);
    document.documentElement.style.setProperty("--edition-bg",`rgb(${px[0]},${px[1]},${px[2]})`);
    report("Theme: "+theme.label);
  }
  async function initEdition(){
    if(!editionPath)return;
    if(!/^editions\/[a-z0-9_-]+\/edition\.json$/.test(editionPath))throw Error("Invalid edition address");
    const url=resource(location.href,editionPath);
    editionBase=new URL(".",url);
    const data=JSON.parse(dec.decode(await bounded(url,16384)));
    if(data.format!=="stein.web.edition"||data.version!==1||typeof data.title!=="string"||! /^[ -~]{1,48}$/.test(data.title)||!Array.isArray(data.themes)||data.themes.length>16)throw Error("Edition format refused");
    resource(editionBase,data.world);
    for(const t of data.themes){
      if(!t||typeof t.label!=="string"||t.label.length>64||!Array.isArray(t.roles)||t.roles.length!==4||t.roles.some(x=>typeof x!=="string"||! /^[ -~]{1,130}$/.test(x)))throw Error("Invalid theme declaration");
      resource(editionBase,t.palette);
    }
    if(!Number.isInteger(data.defaultTheme)||data.defaultTheme < -1||data.defaultTheme>=data.themes.length)throw Error("Invalid default theme");
    if(!api.face_edition||!api.face_theme||api.face_edition(bytesIn(enc.encode(data.title)))!==1)throw Error("Edition requires WEB2 runtime");
    edition=data;document.title=data.title;document.body.dataset.edition="true";
    const choices=$("theme");choices.hidden=false;
    for(const [i,t] of data.themes.entries()){const option=document.createElement("option");option.value=String(i);option.textContent=t.label;choices.append(option);}
    choices.value=String(data.defaultTheme);
  }
  // HTTP acquisition is a byte provider. Odin alone parses manifests,
  // resolves member paths, verifies hashes and decides admissibility.
  const loopback=u=>u.hostname==="127.0.0.1"||u.hostname==="localhost"||u.hostname==="[::1]";
  function bundleAddress(value){
    if(!value||value.length>2048)throw Error("Invalid bundle address");
    const u=new URL(value,location.href);
    if(u.username||u.password||u.search||u.hash||!u.pathname.endsWith("/bundle.json"))
      throw Error("Expected a bundle.json address without credentials, query or fragment");
    if(u.protocol!=="https:"&&!(u.protocol==="http:"&&loopback(u)&&loopback(location)))
      throw Error("HTTPS required (loopback lab HTTP allowed)");
    if(loopback(u)&&!loopback(location))throw Error("Public client cannot visit loopback");
    return u;
  }
  function bundleMember(root,path){
    // Defense in depth; the canonical path originates in YGG, not JSON in JS.
    if(!/^packages\/[a-z0-9._-]+\/[1-9][0-9]*\/(?:[a-z0-9][a-z0-9_.-]*\/)*[a-z0-9][a-z0-9_.-]*$/.test(path))
      throw Error("Invalid verified member path");
    const base=new URL(".",root),u=new URL(path,base);
    if(u.origin!==root.origin||!u.pathname.startsWith(base.pathname))throw Error("Bundle path escapes root");
    return u;
  }
  const netReply=()=>dec.decode(bytesOut());
  const netCheck=(ok)=>{if(ok!==1)throw Error("YGG refused: "+netReply());};
  // A byte provider is selected by the host, never by package content.
  // Both providers use the same staged Odin verifier and shelf admission.
  async function receiveBundle(root,read,expectedPin="",corrupt=""){
    const record={source:root.href,pin:"",header:null,manifest:null,members:[]};
    function checked(bytes,limit){
      if(!(bytes instanceof Uint8Array)||bytes.length>limit)throw Error("Cached resource exceeds limit or is not bytes");
      return bytes.slice();
    }
    try{
      record.header=checked(await read("bundle.json",root,65536),65536);
      netCheck(api.net_begin(bytesIn(record.header)));
      const manifestPath=netReply();
      netCheck(api.net_pending_pin());record.pin=netReply();
      if(expectedPin&&record.pin!==expectedPin)throw Error("Cached root pin mismatch");
      const manifest=checked(await read(manifestPath,bundleMember(root,manifestPath),65536),65536);
      if(corrupt==="manifest"&&manifest.length)manifest[0]^=1;
      record.manifest=manifest;
      netCheck(api.net_manifest(bytesIn(manifest)));
      const count=api.net_count();
      if(count<0||count>64)throw Error("Invalid core member count");
      for(let i=0;i<count;i++){
        const size=api.net_next();
        if(size<0||size>65536)throw Error("Invalid core member budget");
        const path=netReply(),member=checked(await read(path,bundleMember(root,path),size),size);
        if(corrupt==="member"&&i===0&&member.length)member[0]^=1;
        record.members.push({path,bytes:member});
        netCheck(api.net_member(bytesIn(member)));
      }
      if(api.net_next()!==-1)throw Error("Incomplete acquisition");
      const slot=api.net_mount(bytesIn(enc.encode(root.href)));
      if(slot<=0)throw Error("YGG refused: "+netReply());
      bundleReceipt=netReply();
      if(!cachedBytes.has(slot))cachedBytes.set(slot,record);
      console.info(bundleReceipt,"Source:",root.href);
      return slot;
    }finally{api.net_cancel();}
  }
  async function acquireBundle(value,corrupt=""){
    const root=bundleAddress(value);
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000);
    try{return await receiveBundle(root,(_path,url,limit)=>bounded(url,limit,controller.signal),"",corrupt);}
    finally{clearTimeout(timeout);}
  }
  function forgetSlot(slot){
    const result=api.net_unmount(slot);
    if(result===1)cachedBytes.delete(slot);
    return result;
  }
  // The cache stores original structured-clone byte arrays. A cache hit is
  // not a verification result, and never falls through to an HTTP request.
  async function replayBundle(record,expectedPin){
    if(!record||record.pin!==expectedPin||typeof record.source!=="string"||
       !Array.isArray(record.members)||record.members.length>64)throw Error("Invalid cached envelope");
    const root=bundleAddress(record.source);
    let stage=0,member=0,total=0;
    return receiveBundle(root,async(path,_url,limit)=>{
      if(stage++===0)return record.header;
      if(stage===2)return record.manifest;
      const entry=record.members[member++];
      if(!entry||entry.path!==path||!(entry.bytes instanceof Uint8Array))throw Error("Cached member inventory mismatch");
      total+=entry.bytes.length;
      if(total>65536||entry.bytes.length!==limit)throw Error("Cached member budget mismatch");
      return entry.bytes;
    },expectedPin);
  }
  function openCache(name=CACHE_DB){
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open(name,1);
      request.onupgradeneeded=()=>request.result.createObjectStore("releases",{keyPath:"pin"});
      request.onerror=()=>reject(request.error||Error("Cache open failed"));
      request.onblocked=()=>reject(Error("Cache database blocked"));
      request.onsuccess=()=>resolve(request.result);
    });
  }
  async function cacheOperation(mode,work,name=CACHE_DB){
    const db=await openCache(name);
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction("releases",mode),store=tx.objectStore("releases");
      let result,error;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(error||tx.error||Error("Cache transaction aborted"));
      tx.onerror=()=>{};
      const fail=err=>{error=err;tx.abort();};
      try{work(store,value=>{result=value;},fail);}catch(err){fail(err);}
    });}finally{db.close();}
  }
  const cacheGet=(pin,name)=>cacheOperation("readonly",(s,done)=>{const q=s.get(pin);q.onsuccess=()=>done(q.result);},name);
  const cacheList=name=>cacheOperation("readonly",(s,done)=>{const q=s.getAllKeys();q.onsuccess=()=>done(q.result);},name);
  const cacheDelete=(pin,name)=>cacheOperation("readwrite",(s,done)=>{const q=s.delete(pin);q.onsuccess=()=>done(true);},name);
  function cachePut(record,name){
    return cacheOperation("readwrite",(s,done,fail)=>{
      const keys=s.getAllKeys();
      keys.onsuccess=()=>{
        if(!keys.result.includes(record.pin)&&keys.result.length>=CACHE_LIMIT){fail(Error("Cache full: forget an old release first"));return;}
        const q=s.put(record);q.onsuccess=()=>done(true);
      };
    },name);
  }
  async function refreshCache(preferred=$("cache-shelf").value){
    const select=$("cache-shelf");
    try{cacheRows=await cacheList();}
    catch(err){cacheRows=[];console.warn("YGG cache unavailable",err);}
    select.replaceChildren();
    const blank=document.createElement("option");blank.value="";blank.textContent="Remembered releases";select.append(blank);
    for(const pin of cacheRows){
      if(typeof pin!=="string"||pin.length>256)continue;
      const option=document.createElement("option");option.value=pin;option.textContent=pin.split(" | ")[0];select.append(option);
    }
    select.value=preferred;if(!select.value)select.value="";
    controls();
  }
  async function openCached(pin){
    const record=await cacheGet(pin);
    if(!record)throw Error("Remembered release missing");
    return replayBundle(record,pin);
  }
  async function cacheWitness(){
    const expect=(ok,label)=>{if(!ok)throw Error("NET4 witness: "+label);};
    const snapshot=()=>{expect(api.web_export_world()===1,"export");return dec.decode(bytesOut());};
    const before=snapshot(),slot=launchSlot,record=cachedBytes.get(slot);
    expect(!!record,"original envelope retained");
    const name=CACHE_DB+".witness."+crypto.getRandomValues(new Uint32Array(2)).join(".");
    try{
      await cachePut(record,name);
      expect((await cacheList(name)).length===1,"durable transaction");
      expect(forgetSlot(slot)===1&&api.net_resident_count()===0,"resident copy removed");
      const saved=await cacheGet(record.pin,name);
      expect(!!saved&&saved.pin===record.pin,"reopened database");
      expect(api.face_paste(bytesIn(enc.encode("look")))===1,"live draft");
      const corrupt=structuredClone(saved);
      corrupt.manifest[0]^=1;
      let refused=false;
      try{await replayBundle(corrupt,record.pin);}catch(err){refused=err.message.includes("manifest seal");}
      expect(refused&&api.net_resident_count()===0&&snapshot()===before&&api.face_draft_length()===4,"tampered cache refused");
      refused=false;
      try{await replayBundle(saved,record.pin+"x");}catch(err){refused=true;}
      expect(refused&&api.net_resident_count()===0,"wrong cache pin refused");
      launchSlot=await replayBundle(saved,record.pin);
      expect(api.net_resident_count()===1&&snapshot()===before&&api.face_draft_length()===4,"cache mount passive");
      bootSlot(launchSlot);
      expect(snapshot()===before&&api.face_draft_length()===0,"cached boot exact");
      await cacheDelete(record.pin,name);
      expect(!(await cacheGet(record.pin,name))&&api.net_resident_count()===1,"forget independent of mounted release");
      refreshShelf(launchSlot);paint();
      const message="NET4 BROWSER PASS: durable envelope, reopened cache, reverified offline mount, tamper refusal, independent forget.";
      report(message);console.info(message);
    }finally{
      await new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase(name);q.onsuccess=resolve;q.onerror=()=>reject(q.error);q.onblocked=()=>reject(Error("Witness cache cleanup blocked"));});
    }
  }
  function refreshShelf(preferred=Number($("bundle-shelf").value)){
    const select=$("bundle-shelf");
    select.replaceChildren();
    const blank=document.createElement("option");blank.value="";blank.textContent="Resident bundles";select.append(blank);
    for(let slot=1;slot<=api.net_slots();slot++){
      if(api.net_slot_id(slot)!==1)continue;
      const option=document.createElement("option");option.value=String(slot);option.textContent=netReply();select.append(option);
    }
    select.value=String(preferred);
    if(!select.value)select.value="";
    $("bundle-details").hidden=true;
    controls();
  }
  function bootSlot(slot){
    netCheck(api.net_boot_world(slot));
    bundleReceipt=netReply();
    admitted=true;
    document.title=api.net_computer_title()===1?netReply():(edition?edition.title:"STEIN / TERMINUS");
    report(bundleReceipt);console.info(bundleReceipt);
  }
  async function openBundle(){
    if(loadingBundle)return;
    loadingBundle=true;cancelPointer();controls();report("YGG / Acquiring bundle…");
    try{
      launchSlot=await acquireBundle(bundlePath);
      bootSlot(launchSlot);
    }finally{loadingBundle=false;refreshShelf(launchSlot);paint();controls();focus();}
  }
  async function networkWitness(){
    const expect=(ok,label)=>{if(!ok)throw Error("NET2 witness: "+label);};
    const snapshot=()=>{expect(api.web_export_world()===1,"export");return dec.decode(bytesOut());};
    expect(bundleReceipt.startsWith("YGG VERIFIED ")&&api.web_active()===1&&api.face_room_available()===1,"verified world admitted");
    const before=snapshot();
    const originalSlot=launchSlot;
    expect(api.net_resident_count()===1,"initial resident release");
    expect(api.face_paste(bytesIn(enc.encode("look")))===1,"retained draft");
    for(const kind of ["manifest","member"]){
      let refused=false;
      try{await acquireBundle(bundlePath,kind);}catch(err){refused=err.message.includes(kind==="manifest"?"manifest seal":"member integrity");}
      expect(refused,"tampered "+kind+" refused");
      expect(snapshot()===before&&api.face_draft_length()===4&&api.web_active()===1&&api.net_resident_count()===1,"prior world, shelf and draft preserved");
    }
    const again=await acquireBundle(bundlePath);
    expect(again===originalSlot&&api.net_resident_count()===1&&snapshot()===before&&api.face_draft_length()===4,"duplicate acquisition passive and idempotent");
    expect(api.net_inspect(originalSlot)===1&&netReply().includes("stein.atlas.world"),"retained asset inventory");
    if(otherBundle){
      const second=await acquireBundle(otherBundle);
      expect(second!==originalSlot&&api.net_resident_count()===2&&snapshot()===before&&api.face_draft_length()===4,"second release coexists without boot");
      bootSlot(second);
      expect(api.face_draft_length()===0&&api.net_resident_count()===2,"explicit second boot");
      expect(forgetSlot(second)===1&&api.web_active()===1&&api.net_resident_count()===1,"unmount leaves decoded world alive");
    }
    bootSlot(originalSlot);
    expect(snapshot()===before&&api.face_draft_length()===0,"resident boot without network");
    expect(forgetSlot(originalSlot)===1&&api.net_resident_count()===0&&snapshot()===before,"drop leaves active copy intact");
    expect(api.net_boot_world(originalSlot)===0&&snapshot()===before,"missing slot boot refused");
    launchSlot=await acquireBundle(bundlePath);
    bootSlot(launchSlot);refreshShelf(launchSlot);paint();
    const old="YGG-NET2 BROWSER PASS: sealed HTTP bundle, ATLAS admission, tamper refusal, prior world preserved.";
    console.info(old);
    const message="YGG-NET3 BROWSER PASS: owned shelf, passive mount, deduplication, inspection, independent boot and unmount"+(otherBundle?", two releases coexist.":".");
    report(message);console.info(message);
  }
  async function computerWitness(){
    const expect=(ok,label)=>{if(!ok)throw Error("BOOT1 witness: "+label);};
    const snapshot=()=>{expect(api.web_export_world()===1,"export");return dec.decode(bytesOut());};
    const title=()=>api.net_computer_title()===1?netReply():"";
    const pin=()=>api.net_computer_pin()===1?netReply():"";
    const originalTitle=title(),originalPin=pin(),originalSlot=launchSlot;
    expect(originalTitle&&originalPin&&bundleReceipt.includes("COMPUTER READY"),"authored computer active");
    const before=snapshot(),pixels=frameSnapshot();
    expect(api.face_paste(bytesIn(enc.encode("look")))===1,"draft");
    if(badBundle){
      const bad=await acquireBundle(badBundle);
      expect(bad!==originalSlot&&api.net_slot_world(bad)===0,"invalid computer mounted passively");
      expect(api.net_boot_world(bad)===0&&snapshot()===before&&api.face_draft_length()===4&&title()===originalTitle&&pin()===originalPin,"bad boot preserves live environment");
      expect(forgetSlot(bad)===1,"remove refused computer");
    }
    expect(forgetSlot(originalSlot)===1&&title()===originalTitle&&pin()===originalPin&&snapshot()===before,"running environment owns identity and world");
    if(otherBundle){
      const plain=await acquireBundle(otherBundle);
      expect(title()===originalTitle&&api.face_draft_length()===4,"plain mount passive");
      bootSlot(plain);
      expect(title()===""&&pin()===""&&api.face_draft_length()===0,"plain boot clears computer identity");
      expect(forgetSlot(plain)===1,"plain release removed");
    }
    launchSlot=await acquireBundle(bundlePath);
    bootSlot(launchSlot);
    expect(title()===originalTitle&&pin()===originalPin&&snapshot()===before,"computer reboots exact source");
    const restored=frameSnapshot();
    expect(restored[0]===pixels[0]&&restored[1]===pixels[1]&&restored[2]===pixels[2],"authored background restored");
    refreshShelf(launchSlot);paint();
    const message="BOOT1 BROWSER PASS: authored computer, pinned environment, passive mount, independent boot"+(badBundle?", refused invalid definition":"")+(otherBundle?", plain-world return":"")+".";
    report(message);console.info(message);
  }
  // Browser storage is an operator-selected provider, not guest authority.
  // Exact-pin key; no startup scripts, automatic saves, uploads or migration.
  function personalKey(){
    if(api.net_computer_pin()!==1)throw Error("No authored computer is active");
    return "stein.workspace.v1:"+netReply();
  }
  function personalBytes(){
    if(api.personal_export()!==1)throw Error("Personal checkpoint unavailable or exceeds 1 MiB");
    return bytesOut();
  }
  function restorePersonal(bytes){
    if(api.personal_restore(bytesIn(bytes))!==1)throw Error("Checkpoint refused: wrong computer pin or invalid ATLAS document");
    report("Personal checkpoint restored. Authored computer unchanged.");
  }
  function downloadPersonal(){
    const url=URL.createObjectURL(new Blob([personalBytes()],{type:"application/octet-stream"}));
    const a=document.createElement("a");a.href=url;a.download="stein-workspace.stw";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    report("Personal checkpoint download requested.");
  }
  function personalWitness(){
    const expect=(ok,label)=>{if(!ok)throw Error("BOOT2 witness: "+label);};
    const snapshot=()=>{expect(api.web_export_world()===1,"export");return dec.decode(bytesOut());};
    expect(api.personal_available()===1,"authored computer active");
    const pin=personalKey(),base=snapshot();
    const pixels=frameSnapshot();
    expect(api.face_paste(bytesIn(enc.encode("wait")))===1&&api.face_key(256)===1,"change working world");
    const changed=snapshot();
    expect(changed!==base,"working document changed");
    const saved=personalBytes();
    expect(dec.decode(saved).startsWith("STEIN-WORKSPACE/1\n"),"checkpoint header");
    bootSlot(launchSlot);
    expect(snapshot()===base,"publisher base unchanged by personal work");
    expect(api.face_paste(bytesIn(enc.encode("look")))===1,"draft before refusal");
    const wrong=saved.slice();wrong[0]^=1;
    expect(api.personal_restore(bytesIn(wrong))===0&&snapshot()===base&&api.face_draft_length()===4&&personalKey()===pin,"invalid checkpoint passive");
    restorePersonal(saved);
    expect(snapshot()===changed&&api.face_draft_length()===0&&personalKey()===pin,"working copy restored under exact pin");
    const after=frameSnapshot();
    expect(after[0]===pixels[0]&&after[1]===pixels[1]&&after[2]===pixels[2],"computer presentation retained");
    expect(forgetSlot(launchSlot)===1,"source removed");
    restorePersonal(saved);
    expect(snapshot()===changed&&personalKey()===pin,"restore without resident release");
    refreshShelf();paint();
    const message="BOOT2 BROWSER PASS: authored base isolated, pinned personal checkpoint, refusal, restore without source.";
    report(message);console.info(message);
  }
  async function demo(){
    if(cachedPin){launchSlot=await openCached(cachedPin);bootSlot(launchSlot);refreshShelf(launchSlot);return;}
    if(bundlePath){await openBundle();return;}
    const url=edition?resource(editionBase,edition.world):new URL("demo.json",location.href);
    open(await bounded(url,api.web_input_limit()));
    if(!admitted)throw Error("Initial world admission refused");
  }
  function selectionWitness(){
    const expect=(ok,label)=>{if(!ok)throw Error("SELECTION1 witness: "+label);};
    const snapshot=()=>{expect(api.web_export_world()===1,"export");return dec.decode(bytesOut());};
    const before=snapshot();
    expect(api.face_room_rich()===1,"rich view");
    expect(api.face_paste(bytesIn(enc.encode("look")))===1,"draft");
    const r=canvas.getBoundingClientRect(),scale=Math.min(r.width/1088,r.height/760);
    const at=(x,y,down=false)=>pointerSample(r.left+(r.width-1088*scale)/2+x*scale,r.top+(r.height-760*scale)/2+y*scale,down,true);
    api.face_pointer(0,0,0,0,0,0,0);
    at(33,116);at(33,116,true);at(102,116,true);at(102,116);
    expect(api.face_selection_active()===1&&api.face_selection_copy()===1,"room cells selected");
    const selected=dec.decode(bytesOut());
    expect(Array.from(selected).length===6,"six-cell rectangle");
    expect(snapshot()===before&&api.face_draft_length()===4,"copy passive");
    api.face_key(258);
    expect(api.face_selection_active()===0&&api.face_draft_length()===4,"Esc retires selection not draft");
    api.face_key(273);
    at(25,85);at(25,85,true);at(94,107,true);at(94,107);
    expect(api.face_selection_copy()===1&&dec.decode(bytesOut()).includes("\n"),"classic rectangular rows");
    expect(snapshot()===before&&api.face_draft_length()===4,"classic copy passive");
    api.face_key(258);api.face_key(258);api.face_key(273);
    paint();controls();
    const message="SELECTION1 BROWSER PASS: room and classic rectangle, passive copy, draft isolation.";
    report(message);console.info(message);
  }
  function toolbarWitness(){
    const expect=(ok,label)=>{if(!ok)throw Error("TOOLBAR1 witness: "+label);};
    const snapshot=()=>{expect(api.web_export_world()===1,"export");return dec.decode(bytesOut());};
    const before=snapshot(),bounds=canvas.getBoundingClientRect(),geometry=()=>{const r=canvas.getBoundingClientRect();return [r.left,r.top,r.width,r.height].join(",");},original=geometry();
    expect(!panelOpen()&&api.face_toolbar_shown()===0,"hidden initially");
    expect(api.face_paste(bytesIn(enc.encode("look")))===1,"draft");
    expect(api.face_key(274)===1&&api.face_toolbar_shown()===1,"keyboard reveal");
    expect(api.face_key(262)===1&&api.face_key(256)===1,"select Library");
    takeToolbar();
    expect(panelOpen()&&$("panel-title").textContent==="Library"&&geometry()===original,"host sheet overlay does not reflow");
    closePanel();
    expect(!panelOpen()&&snapshot()===before&&api.face_draft_length()===4,"draft and world preserved");
    expect(api.face_key(274)===1&&api.face_key(258)===1&&api.face_draft_length()===4,"escape dismisses tools not draft");
    const scale=Math.min(bounds.width/1088,bounds.height/760);
    const at=(x,y,down=false)=>pointerSample(bounds.left+(bounds.width-1088*scale)/2+x*scale,bounds.top+(bounds.height-760*scale)/2+y*scale,down,true);
    api.face_pointer(0,0,0,0,0,0,0);
    at(100,100);at(100,2,true);
    expect(api.face_toolbar_shown()===0,"held press cannot reveal");
    at(100,2);at(100,3);
    expect(api.face_toolbar_shown()===1,"hover reveals");
    at(100,22,true);at(100,120);
    expect(api.face_toolbar_shown()===0&&api.face_toolbar_take()===0,"outside release no action");
    at(100,2);at(100,22,true);at(100,22);
    takeToolbar();
    expect(panelOpen()&&$("panel-title").textContent==="World"&&geometry()===original,"mouse category overlay");
    closePanel();
    expect(snapshot()===before&&api.face_draft_length()===4,"no command or world change");
    api.face_key(258);paint();controls();
    const message="TOOLBAR1 BROWSER PASS: hidden FACE bar, keyboard and hover reveal, capture refusal, overlay geometry, draft isolation.";
    report(message);console.info(message);
  }
  function witness(){
    const expect=(ok,label)=>{if(!ok)throw Error("WEB1 witness: "+label);};
    const paste=s=>expect(api.face_paste(bytesIn(enc.encode(s)))===1,"paste draft");
    const press=k=>expect(api.face_key(k)===1,"key "+k);
    const snapshot=()=>{expect(api.web_export_world()===1,"export");return JSON.parse(dec.decode(bytesOut()));};
    const initial=snapshot();
    expect(api.face_boot_begin(10)===1&&api.face_boot_phase()===1,"First Light begins");
    const bootPixels=frameSnapshot();
    expect(api.face_key(97)===1&&api.face_draft_length()===0,"boot consumes command keys");
    expect(api.face_paste(bytesIn(enc.encode("look")))===0,"boot refuses paste");
    expect(api.face_tick(11.7)===1&&api.face_boot_phase()===2,"DOGS welcome");
    expect(frameSnapshot().some((v,i)=>v!==bootPixels[i]),"distinct boot frames");
    expect(api.face_key(256)===1&&api.face_boot_phase()===0&&api.face_draft_length()===0,"skip consumed");
    expect(api.face_boot_begin(20)===0&&JSON.stringify(snapshot())===JSON.stringify(initial),"boot once, world unchanged");
    console.info("BIAS1 WEB FIRST LIGHT PASS: shared artwork, phases, input isolation, skip, unchanged world.");
    pointerWitness(expect);
    expect(api.face_width()===1088&&api.face_height()===760,"logical dimensions");
    expect(api.face_room_rich()===1&&api.face_room_available()===1&&api.face_map_seen()===1,"initial rich room and map");
    expect(api.face_classic_rows()>api.face_activity_rows(),"room events retained, activity filtered");
    const first=frameSnapshot();
    paste("look");press(273);
    expect(api.face_room_rich()===0&&api.face_draft_length()===4&&JSON.stringify(snapshot())===JSON.stringify(initial),"passive classic toggle");
    expect(frameSnapshot().some((v,i)=>v!==first[i]),"distinct room and classic surfaces");
    // Every subsequent synthetic gesture uses the actual CSS box.
    // Changing to an artificial 1088x760 host viewport cancels capture
    // and requires a neutral rearm sample before another press.
    const logicalSample=(x,y,down=false,wheel=0)=>{
      const r=canvas.getBoundingClientRect(),scale=Math.min(r.width/1088,r.height/760);
      return pointerSample(r.left+(r.width-1088*scale)/2+x*scale,
        r.top+(r.height-760*scale)/2+y*scale,down,true,wheel);
    };
    api.face_pointer(0,0,0,0,0,0,0);
    logicalSample(900,30);
    logicalSample(900,30,true);
    logicalSample(900,30);
    expect(api.face_room_rich()===1,"captured button returns to room");press(258);
    expect(first[0]===12&&first[1]===19&&first[2]===17&&first[3]===255,"native palette");
    expect(api.face_paste(bytesIn(enc.encode("é█📍")))===0,"non-ASCII command paste refused");
    expect(api.face_draft_length()===0,"refusal preserves empty draft");
    // The real shared completion control, driven through the CSS viewport
    // adapter. Multiple choices permit observing a passive row selection.
    paste("examine ");
    press(257);
    expect(api.face_choices()>1,"pointer completion specimen");
    const b=canvas.getBoundingClientRect(),scale=Math.min(b.width/1088,b.height/760);
    const px=b.left+(b.width-1088*scale)/2+40*scale;
    const count=Math.min(api.face_choices(),6),rowY=606-count*48-12+6+48+8;
    const py=b.top+(b.height-760*scale)/2+rowY*scale;
    pointerSample(px,py,false,true);
    pointerSample(px,py,true,true);
    const choiceRelease=pointerSample(px,py,false,true);
    expect(choiceRelease===1&&api.face_selected_choice()===1,`passive FACE row activation (release=${choiceRelease}, selected=${api.face_selected_choice()}, flags=${api.face_pointer_flags()}, logical=${api.face_pointer_x()},${api.face_pointer_y()})`);
    expect(api.face_draft_length()===8&&JSON.stringify(snapshot())===JSON.stringify(initial),"pointer leaves draft/world unchanged");
    expect(api.face_key(273)===0&&api.face_room_rich()===1,"completion blocks view toggle");
    const selected=api.face_selected_choice(),choices=api.face_choices();
    press(272);expect(api.face_inspector_active()===1,"retained choice inspector");
    press(256);press(257);press(97);
    expect(api.face_paste(bytesIn(enc.encode("look")))===0,"inspection refuses paste");
    expect(api.face_draft_length()===8&&api.face_choices()===choices&&api.face_selected_choice()===selected,"inspection preserves draft and choice");
    press(258);expect(api.face_inspector_active()===0,"inspection closes");
    expect(JSON.stringify(snapshot())===JSON.stringify(initial),"inspection leaves world unchanged");
    console.info("FACE A4 WEB PASS: retained inspection, modal input isolation, unchanged world.");
    press(258);press(258);
    console.info("FACE0 BROWSER POINTER PASS: passive completion row, CSS mapping, no submission (synthetic input).");
    paste("read handbook wel");
    press(257);expect(api.face_choices()>0,"native completion panel");
    press(257);expect(api.face_draft_length()>17,"accepted completion");
    expect(snapshot().turn===initial.turn,"completion passive");
    press(256);expect(api.face_draft_length()===0,"submitted draft");
    press(269);press(258);
    paste("pet marmalade");press(256);
    expect(snapshot().things.find(t=>t.keyword==="marmalade").axes.find(a=>a.name==="annoyance").value===10,"real conditional world");
    paste("/dig north Workshop");press(256);paste("north");press(256);
    const saved=snapshot();expect(saved.rooms[saved.player.room].name==="Workshop","authoring and travel");
    expect(api.face_room_available()===1&&api.face_map_seen()===2&&api.face_map_visited()>=2,"map records travel after graph edit");
    paste("look");
    const beforeScroll=snapshot();
    const priorMapOffset=api.face_map_offset();
    logicalSample(900,200,false,-1);
    expect(api.face_map_offset()>priorMapOffset,"map scroll advances");
    expect(api.face_draft_length()===4&&JSON.stringify(snapshot())===JSON.stringify(beforeScroll),"passive map wheel");
    press(258);
    const next=frameSnapshot();
    expect(next.some((v,i)=>v!==first[i]),"surface changes after commands");
    press(271);expect(api.web_active()===0&&api.face_map_seen()===0&&api.face_room_available()===0,"detach clears map");
    expect(api.face_resume()===1&&api.face_room_rich()===1&&api.face_map_seen()===1,"resume fresh room map");
    console.info("WEB2B SPEAKING ROOM PASS: retained transcript, passive view toggle, travel, map lifecycle, scroll isolation.");
    paint();controls();report("WEB1 BROWSER PASS: pixels, keyboard, passive completion, help, authoring, detach/resume.");
    console.info(status.textContent);
  }
  try{
    mem=new odin.WasmMemoryInterface();mem.setIntSize(4);
    const r=await fetch("stein.wasm");if(!r.ok)throw Error("WASM unavailable: "+r.status);
    const result=await WebAssembly.instantiate(await r.arrayBuffer(),odin.setupDefaultImports(mem,null,mem.memory));
    api=result.instance.exports;mem.setExports(api);
    if(!api.memory||!api._start||!api.face_pixels||!api.face_boot_begin||!api.face_boot_phase)throw Error("Expected WEB1 Odin module");
    mem.setMemory(api.memory);api._start();ready=true;
    canvas.width=api.face_width();canvas.height=api.face_height();
    if(Number(!!bundlePath)+Number(!!editionPath)+Number(!!cachedPin)>1)throw Error("Choose one bundle, cache pin or edition");
    if((netTesting||bootTesting||personalTesting||cacheTesting)&&(!bundlePath||!loopback(location)))throw Error("Network witness requires a loopback bundle launch");
    if(Number(netTesting)+Number(bootTesting)+Number(personalTesting)+Number(cacheTesting)+Number(toolbarTesting)+Number(selectionTesting)>1)throw Error("Choose one witness");
    if((toolbarTesting||selectionTesting)&&!loopback(location))throw Error("Toolbar witness is loopback only");
    await initEdition();
    await demo();
    if(edition)await selectTheme(edition.defaultTheme);
    const testing=!edition&&!bundlePath&&!cachedPin&&params.get("test")==="1";
    if(testing||netTesting||bootTesting||personalTesting||cacheTesting||toolbarTesting||selectionTesting)document.body.dataset.witness="true";
    delete document.body.dataset.starting;
    initializing=false;
    if(!testing&&!netTesting&&!bootTesting&&!personalTesting&&!cacheTesting&&!toolbarTesting&&!selectionTesting){
      if(api.face_boot_begin(performance.now()/1000)!==1)throw Error("Startup presentation refused");
      report("First Light · Enter / Esc to continue");
    }
    paint();controls();
    const box=canvas.getBoundingClientRect();
    console.info("BIAS0 BROWSER: CSS box",box.width,box.height,"logical",api.face_width(),api.face_height(),"contain; mouse-class absolute/primary/wheel/focus declared; touch/gamepad/relative adapters unsupported");
    for(const type of ["pointerdown","pointermove","pointerup"])canvas.addEventListener(type,pointerEvent);
    canvas.addEventListener("pointercancel",cancelPointer);
    canvas.addEventListener("pointerleave",()=>{if(pointerId===null&&!panelOpen())cancelPointer();});
    canvas.addEventListener("lostpointercapture",e=>{if(pointerId!==null)cancelPointer(e);});
    canvas.addEventListener("blur",cancelPointer);
    window.addEventListener("blur",cancelPointer);
    if(testing)witness();
    if(netTesting)await networkWitness();
    else if(bootTesting)await computerWitness();
    else if(personalTesting)personalWitness();
    else if(cacheTesting)await cacheWitness();
    else if(toolbarTesting)toolbarWitness();
    else if(selectionTesting)selectionWitness();
    else refreshShelf(launchSlot);
    await refreshCache(cachedPin||"");
    canvas.addEventListener("keydown",e=>{
      if(panelOpen())return;
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==="c"&&api.face_selection_copy()===1){
        e.preventDefault();
        const value=dec.decode(bytesOut());
        if(!navigator.clipboard?.writeText){report("Clipboard unavailable in this host",true);return;}
        navigator.clipboard.writeText(value).then(()=>report("Selected cells copied."),err=>report("Clipboard refused: "+err.message,true));
        return;
      }
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==="t"){e.preventDefault();if(!e.repeat)key(273);return;}
      if(e.ctrlKey||e.metaKey||e.altKey)return;
      const code=keyCodes[e.key]??(e.key.length===1&&e.key.charCodeAt(0)>=32&&e.key.charCodeAt(0)<=126?e.key.charCodeAt(0):null);
      if(code===null)return;e.preventDefault();
      if(e.repeat&&(code===256||code===258||code===272||code===274))return;
      key(code);
    });
    canvas.addEventListener("paste",e=>{
      e.preventDefault();
      const data=enc.encode(e.clipboardData?.getData("text/plain")??"");
      if(data.length>4096){report("Paste exceeds 4096 bytes.",true);return;}
      call(()=>{if(api.face_paste(bytesIn(data))!==1)report("Paste refused: printable ASCII only.",true);});
    });
    canvas.addEventListener("wheel",e=>{
      e.preventDefault();
      if(!ready||failed||loadingBundle||panelOpen())return;
      const changed=pointerSample(e.clientX,e.clientY,(e.buttons&1)!==0,document.hasFocus()&&document.activeElement===canvas,-Math.sign(e.deltaY));
      // Preserve page scroll inside the logical viewport, not its letterbox.
      if((api.face_pointer_flags()&1)!==0&&e.deltaY!==0){
        if(e.isTrusted&&!wheelObserved){wheelObserved=true;console.info("BIAS0 BROWSER: observed wheel");}
        if(changed===1)paint();
      }
    },{passive:false});
    $("focus").onclick=closePanel;
    $("panel-close").onclick=closePanel;
    $("host-panel").addEventListener("keydown",e=>{
      if(e.key==="Escape"||e.key==="F2"){e.preventDefault();closePanel();return;}
      if(e.key==="Tab"){
        const nodes=Array.from($("host-panel").querySelectorAll("button,select,a[href]")).filter(n=>!n.disabled&&n.getClientRects().length);
        if(!nodes.length)return;
        const at=nodes.indexOf(document.activeElement);
        if((e.shiftKey&&at<=0)||(!e.shiftKey&&at===nodes.length-1)){e.preventDefault();nodes[e.shiftKey?nodes.length-1:0].focus();}
      }
    });
    $("personal-save").onclick=()=>call(()=>{
      try{
        const key=personalKey(),bytes=personalBytes();
        if(localStorage.getItem(key)!==null&&!confirm("Replace the saved personal checkpoint for this exact computer revision?"))return;
        const value=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
        localStorage.setItem(key,value);
        report("Personal checkpoint saved in this browser. Download a backup for portability.");
      }catch(err){report("Personal save refused: "+err.message,true);}
      focus();
    });
    $("personal-load").onclick=()=>call(()=>{
      try{
        const value=localStorage.getItem(personalKey());
        if(value===null)throw Error("No saved checkpoint for this exact computer revision");
        if(!confirm("Restore personal checkpoint? Unsaved working changes will be replaced."))return;
        restorePersonal(enc.encode(value));
      }catch(err){report(err.message,true);}
      focus();
    });
    $("personal-download").onclick=()=>call(()=>{try{downloadPersonal();}catch(err){report(err.message,true);}focus();});
    $("personal-open").onclick=()=>$("personal-file").click();
    $("personal-file").onchange=async()=>{
      const file=$("personal-file").files[0];$("personal-file").value="";
      if(!file||loadingBundle||booting()||api.personal_available()!==1)return;
      if(file.size>api.web_input_limit()){report("Checkpoint exceeds 1 MiB",true);return;}
      if(!confirm("Restore this personal checkpoint? Unsaved working changes will be replaced."))return;
      loadingBundle=true;cancelPointer();controls();
      try{restorePersonal(new Uint8Array(await file.arrayBuffer()));}
      catch(err){report(err.message,true);}
      finally{loadingBundle=false;paint();controls();focus();}
    };
    async function cacheAction(work){
      if(loadingBundle||booting())return;
      loadingBundle=true;cancelPointer();controls();
      try{await work();}
      catch(err){report("Cache: "+err.message,true);}
      finally{loadingBundle=false;paint();controls();focus();}
    }
    $("cache-shelf").onchange=controls;
    $("cache-remember").onclick=()=>cacheAction(async()=>{
      const slot=Number($("bundle-shelf").value),record=cachedBytes.get(slot);
      if(!record||api.net_slot_pin(slot)!==1||netReply()!==record.pin)throw Error("Resident envelope missing");
      await cachePut(record);await refreshCache(record.pin);
      report("Remembered "+record.pin+" · available without publisher");
    });
    $("cache-mount").onclick=()=>cacheAction(async()=>{
      const pin=$("cache-shelf").value,slot=await openCached(pin);
      refreshShelf(slot);
      report(bundleReceipt+" · from cache");
    });
    $("cache-forget").onclick=()=>cacheAction(async()=>{
      const pin=$("cache-shelf").value;
      if(!confirm("Forget this remembered release? Personal checkpoints and mounted copies are unaffected."))return;
      await cacheDelete(pin);await refreshCache("");report("Remembered release removed.");
    });
    $("cache-link").onclick=()=>{
      const pin=$("cache-shelf").value;if(!pin)return;
      const url=new URL("face.html",location.href);url.searchParams.set("cached",pin);
      prompt("Copy this offline computer address (same browser origin):",url.href);
    };
    $("bundle-shelf").onchange=()=>{$("bundle-details").hidden=true;controls();};
    $("bundle-fetch").onclick=async()=>{
      if(loadingBundle||booting())return;
      const address=prompt("YGG bundle.json address",bundlePath||"https://");if(!address)return;
      loadingBundle=true;cancelPointer();controls();report("YGG / Acquiring bundle…");
      let slot=0;
      try{slot=await acquireBundle(address);report(bundleReceipt);}
      catch(err){report(err.message,true);}
      finally{loadingBundle=false;refreshShelf(slot||undefined);paint();focus();}
    };
    $("bundle-inspect").onclick=()=>{const slot=Number($("bundle-shelf").value);if(api.net_inspect(slot)!==1)return;const d=$("bundle-details");d.textContent=netReply();d.hidden=false;};
    $("bundle-boot").onclick=()=>{const slot=Number($("bundle-shelf").value);if(admitted&&!confirm("Boot this mounted release? Download your current world first if needed."))return;call(()=>{try{bootSlot(slot);}catch(err){report(err.message,true);}focus();});};
    $("bundle-drop").onclick=()=>{const slot=Number($("bundle-shelf").value);call(()=>{if(forgetSlot(slot)===1)report("Bundle unmounted. Active world unchanged.");refreshShelf();focus();});};
    $("theme").onchange=async()=>{const select=$("theme"),prior=select.dataset.applied??String(edition.defaultTheme);select.disabled=true;try{await selectTheme(Number(select.value));select.dataset.applied=select.value;}catch(err){select.value=prior;report(err.message,true);}finally{select.disabled=false;focus();}};
    for(const b of document.querySelectorAll("[data-key]"))b.onclick=()=>{closePanel();key(Number(b.dataset.key));focus();};
    $("resume").onclick=()=>call(()=>{if(api.face_resume()!==1)report("Attach refused.",true);focus();});
    $("save").onclick=()=>call(()=>{
      if(api.web_export_world()!==1){report("Export refused.",true);return;}
      const url=URL.createObjectURL(new Blob([bytesOut()],{type:"application/json"}));
      const a=document.createElement("a");a.href=url;a.download="stein-world.json";a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);report("World download requested. Keep the file to reopen it.");
    });
    $("open").onclick=()=>$("file").click();
    $("file").onchange=async()=>{
      const f=$("file").files[0];$("file").value="";
      if(!f||(admitted&&!confirm("Replace this world? Download your current world first.")))return;
      if(f.size>api.web_input_limit()){report("File exceeds 1 MiB.",true);return;}
      try{const bytes=new Uint8Array(await f.arrayBuffer());call(()=>open(bytes));}catch(err){report("Read failed: "+err.message,true);}
    };
    $("reset").onclick=async()=>{if(loadingBundle||admitted&&!confirm(edition||bundlePath?"Restart this world? Unsaved session changes will be lost.":"Start a fresh demo? Download your current world first."))return;try{await demo();}catch(err){if((bundlePath||cachedPin)&&admitted)report(err.message,true);else fail(err);}};
    window.addEventListener("beforeunload",e=>{if(!edition&&admitted&&!failed){e.preventDefault();e.returnValue="";}});
    function tick(now){
      if(failed)return;
      try{
        const was=booting();
        if(!loadingBundle&&!panelOpen()&&api.face_tick(now/1000)===1)paint();
        if(was&&!booting()){controls();report("Click screen to type.");}
      }catch(err){fail(err);return;}
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    focus();
  }catch(err){fail(err);}
})();
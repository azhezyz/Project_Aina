(() => {
  "use strict";
  const {t} = window.atlasLocale;
  const cloud = window.atlasStorage.cloud;
  const scope = window.AINA_CONFIG?.cloudUserScope;
  const id = () => crypto.randomUUID().replaceAll("-","");
  const place = key => window.atlasSavedPlaces.byId.get(key);
  const title = (s,i) => s.label || place(s.id)?.name || t("地点 ","Stop ") + (i+1);
  const route = key => api.routes().find(r => r.id === key);
  const today = () => new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
  const limit = t("每次旅行最多 6 张照片，整个相册最多 80 张照片、160 次旅行。请尝试减少照片或文字。","Limit of 6 photos per trip, 80 photos and 160 trips per library. Try fewer photos or shorter notes.");
  const conflict = t("另一台设备已更新回忆。请先复制未保存的日记，关闭后重新打开。","Memories changed on another device. Copy your unsaved notes, close and reopen.");
  const offline = t("无法访问旅行记忆，请检查网络或登录状态后重试。","Could not access memories. Check your connection and sign-in, then retry.");
  let api, dialog, body, status, index, dirty = false, busy = false, page = 0;
  let search = "";
  const urls = new Map();

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = "am-" + cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(label, action, cls="button") {
    const node = el("button",cls,label);
    node.type = "button";
    node.addEventListener("click",action);
    return node;
  }
  function release() {
    page++;
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
  }
  function reset() {
    release();
    body.replaceChildren();
    dialog.scrollTop = 0;
    dirty = false;
    status.textContent = "";
  }
  function leave() {
    return !busy && (!dirty || confirm(t("放弃尚未保存的修改？","Discard unsaved changes?")));
  }
  async function run(fn) {
    if (busy) return;
    busy = true;
    body.inert = true;
    status.textContent = t("处理中…","Working…");
    try { await fn(); status.textContent = ""; }
    catch (error) { status.textContent = error.userMessage || offline; }
    finally { busy = false; body.inert = false; }
  }
  function fail(message) { throw Object.assign(new Error(message), {userMessage:message}); }

  // In local mode use IndexedDB so photo blobs don't fill route localStorage.
  let opening;
  async function local(operation, write=false) {
    opening ??= new Promise((resolve,reject) => {
      const req = indexedDB.open("aina.travel.v1",1);
      req.onupgradeneeded = () => req.result.createObjectStore("journal");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await opening;
    return new Promise((resolve,reject) => {
      const tx = db.transaction("journal",write ? "readwrite" : "readonly");
      const store = tx.objectStore("journal");
      let result;
      const request = store.get(operation.photo || "index");
      request.onsuccess = () => {
        result = request.result;
        if (operation.photo) return;
        result ??= {version:0,items:[]};
        if (!write) return;
        try {
          if (result.version !== index.version) fail(conflict);
          const {item,key,uploads} = operation;
          const old = result.items.find(x=>x.id===key);
          result.items = result.items.filter(x=>x.id!==key);
          if (item) result.items.unshift(item);
          if (result.items.length>160 || result.items.flatMap(x=>x.photos).length>80) fail(limit);
          for (const p of old?.photos || []) if (!item?.photos.includes(p)) store.delete(p);
          for (const [key,blob] of uploads) store.put(blob,key);
          result.version++;
          store.put(result,"index");
        } catch (e) { reject(e); tx.abort(); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
  }
  async function remote(path="", payload) {
    if (!scope) fail(offline);
    const response = await fetch("/api/memories"+path, {
      method:payload ? "POST" : "GET",cache:"no-store",redirect:"error",
      headers:{"X-Aina-Scope":scope,...(payload ? {"Content-Type":"application/json"} : {})},
      body:payload ? JSON.stringify(payload) : undefined
    });
    if (!response.ok) fail(response.status===409 ? conflict : response.status===413 ? limit : offline);
    return path ? response.blob() : response.json();
  }
  function base64(blob) {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function save(key,item,uploads=new Map()) {
    if (cloud) {
      const data = {version:index.version,id:key,item,uploads:{}};
      for (const [key,blob] of uploads) data.uploads[key] = await base64(blob);
      index = await remote("",data);
    } else index = await local({key,item,uploads},true);
    library();
    api.notify(t(item ? "旅行记忆已保存" : "已删除回忆",item ? "Memory saved" : "Memory deleted"));
  }
  async function compress(file) {
    const bad = t("无法读取照片，请选择不超过 20 MB 的 JPEG、PNG 或 WebP 图片。","Choose a readable JPEG, PNG or WebP up to 20 MB.");
    if (file.size>20*1024*1024 || !/^image\/(jpeg|png|webp)$/.test(file.type)) fail(bad);
    const img = new Image(), url = URL.createObjectURL(file);
    try {
      img.src = url;
      await img.decode();
      const c = el("canvas");
      for (const side of [1440,1080,800,560]) {
        const scale = Math.min(1,side/Math.max(img.naturalWidth,img.naturalHeight));
        c.width = Math.max(1,Math.round(img.naturalWidth*scale));
        c.height = Math.max(1,Math.round(img.naturalHeight*scale));
        const ctx = c.getContext("2d");
        ctx.fillStyle = "white"; ctx.fillRect(0,0,c.width,c.height);
        ctx.drawImage(img,0,0,c.width,c.height);
        const blob = await new Promise(resolve=>c.toBlob(resolve,"image/jpeg",.81));
        if (blob && blob.size<=320*1024) return blob;
      }
      fail(bad);
    } catch { fail(bad); }
    finally { URL.revokeObjectURL(url); }
  }
  async function photoURL(key, token) {
    if (urls.has(key)) return urls.get(key);
    const blob = cloud ? await remote("/photos/"+key) : await local({photo:key});
    if (!blob || token !== page) throw new Error();
    if (!urls.has(key)) urls.set(key,URL.createObjectURL(blob));
    return urls.get(key);
  }

  function snapshot(r) {
    const first=place(r.stops[0]);
    // Keep personal labels, but don't archive a title generated from live provider data.
    const name=r.defaultName && first?.dynamic && !first.label ? r.defaultName : r.name;
    return {routeId:r.id,title:name,color:r.color,km:Number.isFinite(r.km) ? r.km : null,
      stops:r.stops.map(key => {
        const p = place(key);
        return {id:key,label:p?.dynamic ? p.label || "" : p?.name || ""};
      }),visited:[]};
  }
  function library() {
    reset();
    const add = button(t("＋ 记录旅行","＋ New memory"),()=>editor(), "primary");
    const items = [...index.items].sort((a,b)=>b.date.localeCompare(a.date));
    const stats = el("div","stats");
    const norm = s=>s.trim().toLocaleLowerCase();
    const km = items.filter(x=>x.km!=null);
    for (const [value,label] of [
      [items.length,t("次旅行","Trips")],
      [new Set(items.map(x=>norm(x.country)+" / "+norm(x.city))).size,t("座城市","Cities")],
      [new Set(items.flatMap(x=>x.visited)).size,t("打卡地点","Places visited")],
      [km.length ? km.reduce((sum,x)=>sum+x.km,0).toFixed(1) : "—",t("计划公里","Planned km")]
    ]) {
      const cell = el("div");
      cell.append(el("strong","",value),el("span","",label));
      stats.append(cell);
    }
    const tools = el("div","row"), input = el("input","search"), list = el("div","list");
    input.type = "search";
    input.placeholder = t("城市、国家、日期或路线","City, country, date or route");
    input.setAttribute("aria-label",input.placeholder);
    input.value = search;
    function filter() {
      list.replaceChildren();
      for (const x of items) {
        if (!norm([x.city,x.country,x.date,x.title,x.note].join(" ")).includes(norm(search))) continue;
        const card = button("",()=>editor(x),"entry");
        card.style.setProperty("--ink",x.color);
        card.append(el("small","",x.date+"  ·  "+x.country),el("strong","",x.city),
          el("span","",x.title),el("small","",t(x.visited.length+" 处打卡  ·  "+x.photos.length+" 张照片",x.visited.length+" visited  ·  "+x.photos.length+" photos")));
        if (x.note) card.append(el("p","",x.note));
        list.append(card);
      }
      if (!list.childElementCount) list.append(el("p","empty",items.length ? t("没有匹配的旅行。","No matching trips.") :
        t("从一条路线开始，留住你走过的地方。","Choose a route to remember where you went.")));
    }
    input.addEventListener("input",()=>{search=input.value;filter();});
    if (items.length) tools.append(input);
    tools.append(add);
    body.append(stats,tools,list);
    if (km.length<items.length) body.append(el("small","hint",t("计划里程仅统计已知距离，未记录实际轨迹。","Only known planned distances are counted. No GPS tracks are recorded.")));
    filter();
  }

  function editor(saved, routeId) {
    reset();
    const data = saved ? structuredClone(saved) : {id:id(),date:today(),city:"",country:"",note:"",photos:[],stops:[],visited:[]};
    const uploads = new Map(), form = el("form","form");
    const back = button(t("‹ 全部旅行","‹ All trips"),()=>{if (leave()) library();},"link");
    const heading = el("div","row");
    heading.append(back,el("small","hint",saved ? t("旅行回顾","Trip journal") : t("记录旅行","New memory")));
    body.append(heading,form);
    const fields = el("div","fields"), stops = el("div","stops"), gallery = el("div","gallery");
    function field(parent,label,node) {
      const wrapper = el("label","field");
      wrapper.append(el("span","",label),node);
      parent.append(wrapper);
      return node;
    }
    function input(parent,label,key,type="text") {
      const node = field(parent,label,el(type==="textarea" ? type : "input"));
      if (type!=="textarea") node.type=type;
      node.value=data[key];
      node.maxLength=key==="note" ? 4000 : 80;
      node.required=key!=="note";
      node.addEventListener("input",()=>{data[key]=node.value.trim();dirty=true;node.setCustomValidity("");});
      return node;
    }
    const city = input(fields,t("城市","City"),"city"), country = input(fields,t("国家或地区","Country or region"),"country");
    const day = input(fields,t("旅行日期","Travel date"),"date","date");
    day.max=today();
    form.append(fields);
    function drawStops() {
      stops.replaceChildren();
      data.stops.forEach((s,i)=>{
        const label=el("label","stop"), box=el("input");
        box.type="checkbox"; box.checked=data.visited.includes(s.id);
        box.addEventListener("change",()=>{
          data.visited=box.checked ? [...new Set([...data.visited,s.id])] : data.visited.filter(key=>key!==s.id);
          dirty=true;
          for (const [n,input] of [...stops.querySelectorAll("input")].entries()) input.checked=data.visited.includes(data.stops[n].id);
        });
        label.append(box,el("span","",String(i+1).padStart(2,"0")),el("strong","",title(s,i)));
        stops.append(label);
      });
    }
    if (saved) {
      const row=el("div","row"), live=route(data.routeId);
      row.append(el("strong","route",data.title));
      if (data.km!=null) row.append(el("small","hint",t("计划 ","Planned ")+data.km+" km"));
      form.append(row);
      const actions=el("div","row");
      const unchanged=live && JSON.stringify(live.stops)===JSON.stringify(data.stops.map(s=>s.id));
      actions.append(button(t("地图回顾","View on map"),()=>{
        if (!leave()) return;
        dialog.close();
        if (unchanged) api.focus(data.routeId);
        else api.preview({id:data.routeId,name:data.title,color:data.color,stops:data.stops.map(s=>s.id),km:data.km});
      }));
      if (live && live.stops.length>=2) actions.append(button(unchanged ? t("AI 路线海报","AI route poster") : t("用当前路线生成 AI 海报","AI poster of current route"),()=>{
        if (!leave()) return;
        dialog.close();
        api.art(data.routeId);
      }));
      if (!unchanged) form.append(el("small","hint",t("原路线已更改或删除，回忆保留当时的站序。","The original route changed or was deleted. Your saved stop order is preserved.")));
      form.append(actions);
    } else {
      const choices=api.routes().filter(r=>r.stops.length>0 && r.stops.length<=300);
      if (!choices.length) {
        form.replaceChildren(el("p","empty",t("先在地图上规划一条有地点的路线，再来记录旅行。","Plan a route with at least one stop on the map first.")));
        return;
      }
      const select=field(form,t("关联路线","Saved route"),el("select"));
      for (const r of choices) select.append(new Option(r.name+" · "+r.stops.length+t(" 站"," stops"),r.id));
      if (choices.some(r=>r.id===routeId)) select.value=routeId;
      const choose=()=>{Object.assign(data,snapshot(route(select.value)));drawStops();};
      select.addEventListener("change",()=>{dirty=true;choose();});
      choose();
    }
    drawStops();
    form.append(el("strong","label",t("勾选去过的地方","Check the places you visited")),stops);
    const note=input(form,t("旅行日记","Travel journal"),"note","textarea");
    note.placeholder=t("还记得那天的什么细节？","What do you remember about that day?");
    const files=el("input");
    files.type="file"; files.multiple=true; files.accept="image/jpeg,image/png,image/webp"; files.hidden=true;
    const addPhoto=button(t("＋ 添加照片","＋ Add photos"),()=>files.click());
    const tip=el("small","hint",t("最多 6 张，每张原图不超过 20 MB。仅保存压缩副本，纪念海报选用前 3 张。","Up to 6 photos, 20 MB each. Only compressed copies are saved. The keepsake uses the first 3."));
    const photos=el("div","row");
    photos.append(addPhoto,files);
    form.append(photos,tip,gallery);
    function showPhotos() {
      gallery.replaceChildren();
      addPhoto.disabled=data.photos.length>=6;
      const token=page;
      data.photos.forEach((key,i)=>{
        const tile=el("div","tile"), img=el("img"), view=button("",()=>{},"view");
        img.alt=t("旅行照片 ","Trip photo ")+(i+1);
        view.append(img);
        view.addEventListener("click",()=>{
          if (!img.src) return;
          const overlay=el("dialog","preview"), image=el("img");
          image.src=img.src; image.alt=img.alt;
          overlay.append(image,button(t("关闭","Close"),()=>overlay.close()));
          overlay.addEventListener("close",()=>overlay.remove());
          document.body.append(overlay);
          overlay.showModal();
        });
        const remove=button("×",()=>{
          data.photos=data.photos.filter(p=>p!==key);
          uploads.delete(key);
          if (urls.has(key)) URL.revokeObjectURL(urls.get(key));
          urls.delete(key);
          dirty=true;
          showPhotos();
        },"remove");
        remove.setAttribute("aria-label",t("移除照片 ","Remove photo ")+(i+1));
        tile.append(view,remove);
        gallery.append(tile);
        photoURL(key,token).then(url=>{if (tile.isConnected) img.src=url;}).catch(()=>{if (tile.isConnected) img.alt=t("照片加载失败","Photo unavailable");});
      });
    }
    showPhotos();
    files.addEventListener("change",()=>{
      const selected=[...files.files];
      files.value="";
      run(async()=>{
        if (selected.length+data.photos.length>6) fail(limit);
        const images=[];
        for (const file of selected) images.push(await compress(file));
        for (const blob of images) {
          const key=id();
          uploads.set(key,blob);
          urls.set(key,URL.createObjectURL(blob));
          data.photos.push(key);
          dirty=true;
        }
        showPhotos();
      });
    });
    const actions=el("div","row"), submit=el("button","primary",t("保存回忆","Save memory"));
    submit.type="submit";
    const valid=()=>{
      for (const node of [city,country]) node.setCustomValidity(node.value.trim() ? "" : t("请填写此项","Please fill in this field"));
      return form.reportValidity();
    };
    actions.append(submit,button(t("下载纪念海报","Download keepsake"),()=>{if (valid()) run(()=>poster(data));}));
    if (saved) actions.append(button(t("删除回忆","Delete memory"),()=>{
      if (confirm(t("永久删除这篇日记和其中的照片？原路线会保留。","Permanently delete this journal and its photos? The original route will remain."))) run(()=>save(data.id,null));
    },"danger"));
    form.append(actions);
    form.addEventListener("submit",event=>{
      event.preventDefault();
      if (valid()) run(()=>{search="";return save(data.id,data,uploads);});
    });
  }

  // A local print-size composition. The ordered stop line is a schematic, not GPS history.
  async function poster(data) {
    const canvas=el("canvas");
    canvas.width=1200; canvas.height=1600;
    const ctx=canvas.getContext("2d"), ink="#163f36", accent="#ba572e";
    ctx.fillStyle="#faf6e9"; ctx.fillRect(0,0,1200,1600);
    function line(text,x,y,size,width,color=ink,serif=false) {
      ctx.fillStyle=color;
      ctx.font="600 "+size+"px "+(serif ? "Georgia, serif" : "system-ui, sans-serif");
      let value=String(text);
      if (ctx.measureText(value).width>width) {
        const chars=Array.from(value);
        while (chars.length && ctx.measureText(chars.join("")+"…").width>width) chars.pop();
        value=chars.join("")+"…";
      }
      ctx.fillText(value,x,y);
    }
    line("A I N A    /    TRAVEL JOURNAL",72,90,24,680,accent);
    line(data.date,890,90,28,240);
    line(data.city,72,221,104,1056,ink,true);
    line(data.country+"   /   "+data.title,76,285,34,1050);
    const pictures=data.photos.slice(0,3);
    if (pictures.length) {
      for (const [i,key] of pictures.entries()) {
        const img=new Image();
        img.src=await photoURL(key,page);
        await img.decode();
        const rect=pictures.length===1 ? [72,343,1056,595] : i===0 ? [72,343,662,595] :
          [750,i===1?343:648,378,pictures.length===2 ? 595 : 290];
        const [x,y,w,h]=rect, ratio=Math.max(w/img.width,h/img.height);
        ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
        ctx.drawImage(img,x+(w-img.width*ratio)/2,y+(h-img.height*ratio)/2,img.width*ratio,img.height*ratio);
        ctx.restore();
      }
    } else {
      ctx.fillStyle=ink;ctx.fillRect(72,343,1056,595);
      line(String(data.visited.length).padStart(2,"0"),135,698,310,810,"#fcf4d9",true);
      line(t("处打卡地点","PLACES VISITED"),145,815,39,880,"#fcf4d9");
    }
    line(t("旅行站序","ITINERARY"),72,1013,24,500,accent);
    const count=Math.min(6,data.stops.length), gap=1056/count;
    ctx.strokeStyle=data.color;ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(88,1075);ctx.lineTo(88+(count-1)*gap,1075);ctx.stroke();
    for (let i=0;i<count;i++) {
      const s=data.stops[i], x=88+i*gap;
      ctx.beginPath();ctx.arc(x,1075,13,0,Math.PI*2);
      ctx.fillStyle=data.visited.includes(s.id) ? data.color : "#faf6e9";
      ctx.fill();ctx.stroke();
      line(i===5 && data.stops.length>6 ? "+"+(data.stops.length-5)+t(" 站"," stops") : title(s,i),x-14,1140,26,gap-15);
    }
    let text="", y=1240;
    for (const char of Array.from(data.note || data.title)) {
      ctx.font="600 36px Georgia, serif";
      if (char==="\n" || ctx.measureText(text+char).width>1040) {
        line(text,72,y,36,1056,ink,true);
        text=""; y+=54;
        if (y>1430) {line("…",72,y,36,100);break;}
      }
      if (char!=="\n") text+=char;
    }
    if (text) line(text,72,y,36,1056,ink,true);
    line(data.visited.length+" / "+data.stops.length+t(" 处已打卡"," places visited"),72,1534,24,570,accent);
    if (data.km!=null) line(t("计划距离 ","Planned distance ")+data.km+" km",720,1534,24,408,accent);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    if (!blob) fail(t("海报生成失败","Could not create the poster"));
    const link=el("a");
    link.download="Aina-"+data.date+".png";
    link.href=URL.createObjectURL(blob);link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }

  function start(options) {
    api=options;
    if (dialog) return;
    dialog=el("dialog","dialog");
    const header=el("header","header"), label=el("div"), heading=el("h2","",t("旅行记忆","Travel memories"));
    heading.id="am-heading";dialog.setAttribute("aria-labelledby",heading.id);
    label.append(el("small","eyebrow",cloud ? t("AINA  /  仅自己可见","AINA  /  PRIVATE") : t("AINA  /  仅保存在此浏览器","AINA  /  THIS BROWSER ONLY")),heading);
    const close=button("×",()=>{if(leave()) dialog.close();},"close");
    close.setAttribute("aria-label",t("关闭","Close"));
    header.append(label,close);
    status=el("p","status");
    status.setAttribute("role","status");
    body=el("div","body");
    dialog.append(header,status,body);
    document.body.append(dialog);
    dialog.addEventListener("cancel",e=>{if(!leave())e.preventDefault();});
    dialog.addEventListener("close",()=>{release();dirty=false;body.replaceChildren();});
  }
  function open(routeId) {
    if (!dialog || busy || (dialog.open && !leave())) return;
    reset();
    if (!dialog.open) dialog.showModal();
    search="";
    run(async()=>{
      body.append(button(t("重新加载","Reload"),()=>open(routeId)));
      index=cloud ? await remote() : await local({});
      if (routeId && route(routeId)?.stops.length) editor(null,routeId);
      else library();
    });
  }
  window.atlasMemories={start,open};
})();

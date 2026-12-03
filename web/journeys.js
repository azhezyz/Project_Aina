(() => {
  "use strict";
  const palette = ["#137966","#bf6136","#416db0","#915894","#a8822d","#478343","#b44864","#54608b","#297f93","#836448"];
  const MAX_DAYS = 90, MAX_TRIPS = 100;
  const failure = code => { throw new Error(code); };
  const routeById = (data,id) => data.routes.find(r=>r.id===id);
  const freeRoutes = data => {
    const used = new Set(data.journeys.flatMap(j=>j.days));
    return data.routes.filter(r=>!used.has(r.id));
  };
  function dateAt(start,offset) {
    if (!start) return "";
    const d = new Date(start+"T00:00:00Z");
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10)!==start || d.getUTCFullYear()<1) return "";
    d.setUTCDate(d.getUTCDate()+offset);
    return d.getUTCFullYear()<=9999 ? d.toISOString().slice(0,10) : "";
  }
  function colorFor(data,trip,preferred) {
    const used = new Set(trip.days.map(key=>routeById(data,key)?.color.toLowerCase()));
    if (preferred && !used.has(preferred.toLowerCase())) return preferred;
    const first = palette.find(c=>!used.has(c));
    if (first) return first;
    // Keep separate route colors even for trips longer than the initial palette.
    for (let i=0;;i++) {
      const rgb = [0,2,4].map(n=>Math.round(112+62*Math.cos(i*2.4+n)).toString(16).padStart(2,"0"));
      const color = "#"+rgb.join("");
      if (!used.has(color)) return color;
    }
  }
  function addDay(data,trip,existingId) {
    if (trip.days.length>=MAX_DAYS) failure("days");
    if (trip.startDate && !dateAt(trip.startDate,trip.days.length)) failure("date");
    let route;
    if (existingId) {
      route = freeRoutes(data).find(r=>r.id===existingId);
      if (!route) failure("taken");
      route.color = colorFor(data,trip,route.color);
    } else {
      let n = 1;
      const names = new Set(data.routes.map(r=>r.defaultName || r.name));
      while (names.has("步行路线 "+n)) n++;
      const name = "步行路线 "+n;
      route = {id:crypto.randomUUID(),name,defaultName:name,stops:[],status:"draft",km:0,minutes:0,
        color:colorFor(data,trip),schedule:{start:540,stays:{},hours:{}}};
      data.routes.push(route);
    }
    trip.days.push(route.id);
    if (!data.visibleIds.includes(route.id)) data.visibleIds.push(route.id);
    return route.id;
  }
  function details(data,trip,name,startDate,count=0) {
    name = name.trim();
    if (!name || name.length>60) failure("name");
    if (!Number.isInteger(count) || count<0 || count>MAX_DAYS) failure("days");
    if (startDate && !dateAt(startDate,Math.max(0,(trip?.days.length || count)-1))) failure("date");
    if (!trip) {
      if (data.journeys.length>=MAX_TRIPS) failure("trips");
      trip = {id:crypto.randomUUID(),days:[],unassigned:[]};
      data.journeys.unshift(trip);
      for (let i=0;i<count;i++) addDay(data,trip);
    }
    Object.assign(trip,{name,startDate});
    return trip.id;
  }
  function moveDay(trip,key,delta) {
    const i = trip.days.indexOf(key), target = i+delta;
    if (i<0 || target<0 || target>=trip.days.length) failure("stale");
    [trip.days[i],trip.days[target]]=[trip.days[target],trip.days[i]];
  }
  function removeDay(trip,key) {
    if (!trip.days.includes(key)) failure("stale");
    trip.days = trip.days.filter(id=>id!==key);
  }
  function removeJourney(data,key) {
    data.journeys = data.journeys.filter(j=>j.id!==key);
  }
  function lane(data,trip,key) {
    if (key===null) return {list:trip.unassigned,schedule:trip.poolSchedule};
    const r = routeById(data,key);
    if (!r || !trip.days.includes(key)) failure("stale");
    return {route:r,list:r.stops,schedule:r.schedule};
  }
  // A move transfers stop metadata, but never the day's own departure time.
  function moveStop(data,trip,from,to,place,slot) {
    const src = lane(data,trip,from), dest = lane(data,trip,to);
    const i = src.list.indexOf(place);
    if (i<0) failure("stale");
    if (from!==to && dest.list.includes(place)) failure("duplicate");
    let at = slot ?? dest.list.length;
    if (!Number.isInteger(at) || at<0 || at>dest.list.length) failure("stale");
    if (from===to && at>i) at--;
    if (from===to && at===i) return false;
    src.list.splice(i,1);
    dest.list.splice(at,0,place);
    if (from!==to) {
      for (const key of ["stays","hours"]) {
        const entries = src.schedule?.[key];
        if (!entries || !Object.hasOwn(entries,place)) continue;
        const target = dest.route ? (dest.route.schedule ??= {start:540,stays:{},hours:{}}) :
          (trip.poolSchedule ??= {stays:{},hours:{}});
        target[key] ??= {};
        target[key][place] = entries[place];
        if (!src.list.includes(place)) delete entries[place];
      }
      if (trip.poolSchedule && !["stays","hours"].some(k=>Object.keys(trip.poolSchedule[k] || {}).length)) delete trip.poolSchedule;
    }
    for (const r of [src.route,dest.route]) if (r) r.status="draft";
    return true;
  }
  function addFavorite(data,trip,key) {
    if (!data.favorites.some(f=>f.id===key)) failure("stale");
    if (trip.unassigned.includes(key)) failure("duplicate");
    trip.unassigned.push(key);
  }
  function removePlace(trip,key) {
    trip.unassigned = trip.unassigned.filter(id=>id!==key);
    for (const bucket of ["stays","hours"]) if (trip.poolSchedule?.[bucket]) delete trip.poolSchedule[bucket][key];
    if (!trip.unassigned.length) delete trip.poolSchedule;
  }
  if (typeof module!=="undefined" && module.exports) {
    module.exports={details,addDay,moveDay,moveStop,removeDay,removeJourney,addFavorite,removePlace,freeRoutes,dateAt};
    return;
  }

  const {t} = window.atlasLocale;
  const byId = window.atlasSavedPlaces.byId;
  const dayLabel = i=>t("第 "+(i+1)+" 天","Day "+(i+1));
  const dayCount = n=>t(n+" 天",n===1 ? "1 day" : n+" days");
  const stopsLabel = n=>t(n+" 站",n===1 ? "1 stop" : n+" stops");
  const poolLabel = t("未安排地点","Unscheduled");
  const placeName = id=>byId.get(id)?.name || t("未命名地点","Unnamed place");
  const messages = {
    stale:t("行程已更新，请重试。","The itinerary changed. Please try again."),
    days:t("每次旅行最多安排 90 天。","A trip can have up to 90 days."),
    trips:t("最多保存 100 个旅行。","You can save up to 100 trips."),
    date:t("请检查出发日期。","Check the start date."),
    name:t("请输入 1 至 60 字的旅行名称。","Enter a trip name of 1–60 characters."),
    duplicate:t("此处已有这个地点。","This place is already here."),
    taken:t("该路线已归入其他日期。","This route is already assigned to a day.")
  };
  let api, dialog, popup, content, notice, selected, drag, currentTrip;
  const valid = () => api.read();
  function node(parent,tag,cls,value) {
    const el=document.createElement(tag);
    if (cls) el.className="aj-"+cls;
    if (value!==undefined) el.textContent=value;
    parent.append(el);
    return el;
  }
  function button(parent,label,fn,cls="button",hint) {
    const b=node(parent,"button",cls,label);
    b.type="button";
    if (hint) { b.title=hint; b.setAttribute("aria-label",hint); }
    b.onclick=fn;
    return b;
  }
  function report(message) {
    const target = popup.open ? popup.querySelector("[role=status]") : notice;
    if (target) target.textContent=message;
  }
  function change(fn,missingOK=false) {
    const data=valid(), trip=data.journeys.find(j=>j.id===selected);
    try {
      if (!trip && !missingOK) failure("stale");
      const result=fn(data,trip);
      if (result===false) return;
      const {routes,journeys,visibleIds}=data;
      api.commit({routes,journeys,visibleIds});
      if (typeof result==="string") selected=result;
      if (popup.open) popup.close();
      notice.textContent="";
      refresh();
    } catch(error) {
      if (!Object.hasOwn(messages,error.message)) throw error;
      report(messages[error.message]);
    }
  }
  function modal(title) {
    popup.replaceChildren();
    const head=node(popup,"header","row");
    node(head,"h3","grow",title).id="aj-modal-title";
    button(head,"×",()=>popup.close(),"close",t("关闭","Close"));
    const wrap=node(popup,"div","options");
    node(popup,"p","notice").setAttribute("role","status");
    popup.showModal();
    return wrap;
  }
  function settings(trip) {
    const wrap=modal(trip?t("编辑旅行","Edit trip"):t("创建旅行","Create trip"));
    const form=node(wrap,"form","form");
    function field(label,type,value) {
      const group=node(form,"label","field");
      node(group,"span","",label);
      const input=node(group,"input");
      input.type=type;input.value=value;
      return input;
    }
    const name=field(t("旅行名称","Trip name"),"text",trip?.name || "");
    name.required=true;name.maxLength=60;name.placeholder=t("例如，京都初夏","e.g. Early summer in Kyoto");
    const date=field(t("出发日期 · 可选","Start date · optional"),"date",trip?.startDate || "");
    date.max="9999-12-31";
    let count;
    if (!trip) {
      count=field(t("新建空白天数 · 可填 0 后纳入已有路线","Blank days · enter 0 to use existing routes"),"number",2);
      count.min=0;count.max=MAX_DAYS;count.required=true;
    }
    const tools=node(form,"footer","row");
    if (trip) button(tools,t("删除旅行","Delete trip"),()=>{
      if (!confirm(t("删除旅行及其未安排地点？每天的路线和收藏都会保留。","Delete this trip and its unscheduled list? Daily routes and favorites will be kept."))) return;
      change(data=>removeJourney(data,trip.id));
    },"danger");
    node(tools,"button","primary",trip?t("保存","Save"):t("创建旅行","Create trip")).type="submit";
    form.onsubmit=e=>{
      e.preventDefault();
      change((data,current)=>details(data,trip?current:null,name.value,date.value,count?count.valueAsNumber:0),!trip);
    };
    name.focus();
  }
  function choose(title,choices,run) {
    const wrap=modal(title);
    for (const {label,hint,key,disabled,color} of choices) {
      const b=button(wrap,"",()=>run(key),"option");
      if (color) b.style.setProperty("--aj-color",color);
      node(b,"strong","grow",label);
      if (hint) node(b,"small","",hint);
      b.disabled=!!disabled;
    }
  }
  function movePicker(data,trip,from,id) {
    const choices=trip.days.map((key,i)=>{
      const r=routeById(data,key), duplicate=r.stops.includes(id);
      return {key,label:dayLabel(i)+" · "+r.name,hint:duplicate?t("已在当天","Already here"):stopsLabel(r.stops.length),disabled:duplicate,color:r.color};
    }).filter(option=>option.key!==from);
    if (from!==null) choices.unshift({label:poolLabel,key:null,disabled:trip.unassigned.includes(id)});
    choose(t("移动到 · ","Move to · ")+placeName(id),choices,to=>change((data,trip)=>moveStop(data,trip,from,to,id)));
  }
  function dateLabel(trip,i) {
    const iso=dateAt(trip.startDate,i);
    if (!iso) return "";
    return new Date(iso+"T00:00:00Z").toLocaleDateString(t("zh-CN","en-US"),{month:"short",day:"numeric",weekday:"short",timeZone:"UTC"});
  }
  function clearDrag() {
    drag=null;
    content.querySelectorAll(".aj-target,.aj-before,.aj-dragging").forEach(el=>el.classList.remove("aj-target","aj-before","aj-dragging"));
  }
  function stopList(box,data,trip,key,ids) {
    const list=node(box,"div","stops");
    if (!ids.length) node(list,"p","empty",key===null ? t("从收藏添加，或把暂时没排好的站点拖到这里。","Add favorites or drop places here for later.") :
      t("拖入地点，或点「编辑」加站","Drop a stop here or use Edit"));
    ids.forEach((id,i)=>{
      const row=node(list,"div","stop");
      row.draggable=true;
      row.ondragstart=e=>{
        drag={from:key,id,trip:trip.id};
        e.dataTransfer.effectAllowed="move";
        e.dataTransfer.setData("text/plain",placeName(id));
        row.classList.add("aj-dragging");
      };
      row.ondragend=clearDrag;
      node(row,"span","grip","⠿").setAttribute("aria-hidden","true");
      if (key!==null) node(row,"small","num",String(i+1).padStart(2,"0"));
      node(row,"span","grow",placeName(id));
      const move=button(row,t("移动","Move"),()=>movePicker(data,trip,key,id),"mini",t("移动 ","Move ")+placeName(id));
      move.disabled=key===null && !trip.days.length;
      if (key===null) button(row,"×",()=>{
        if (confirm(t("从未安排地点移除「"+placeName(id)+"」？","Remove “"+placeName(id)+"” from the unscheduled list?"))) change((_,trip)=>removePlace(trip,id));
      },"mini",t("移除 ","Remove ")+placeName(id));
    });
    function point(e) {
      const rows=[...list.querySelectorAll(".aj-stop")];
      const before=rows.find(r=>{const rect=r.getBoundingClientRect();return e.clientY<rect.top+rect.height/2;});
      return {before,slot:before?rows.indexOf(before):rows.length};
    }
    box.ondragover=e=>{
      if (!drag || drag.trip!==trip.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect="move";
      content.querySelectorAll(".aj-target,.aj-before").forEach(el=>el.classList.remove("aj-target","aj-before"));
      box.classList.add("aj-target");
      point(e).before?.classList.add("aj-before");
    };
    box.ondragleave=e=>{if(!box.contains(e.relatedTarget)){box.classList.remove("aj-target");list.querySelector(".aj-before")?.classList.remove("aj-before");}};
    box.ondrop=e=>{
      if (!drag || drag.trip!==trip.id) return;
      e.preventDefault();
      const {from,id}=drag, {slot}=point(e);
      clearDrag();
      change((data,trip)=>moveStop(data,trip,from,key,id,slot));
    };
  }
  function dayCard(grid,data,trip,key,i) {
    const r=routeById(data,key);
    if (!r) return;
    const card=node(grid,"section","card");
    card.style.setProperty("--aj-color",r.color);
    const head=node(card,"header","row");
    node(head,"strong","day",dayLabel(i));
    node(head,"span","date",dateLabel(trip,i));
    button(head,"↑",()=>change((_,j)=>moveDay(j,key,-1)),"arrow",t("提前一天","Move a day earlier")).disabled=i===0;
    button(head,"↓",()=>change((_,j)=>moveDay(j,key,1)),"arrow",t("推后一天","Move a day later")).disabled=i===trip.days.length-1;
    button(head,"×",()=>{
      if (confirm(t("将这一天移出旅行？路线会保留在「我的路线」中。","Remove this day from the trip? The route will stay in My routes."))) change((_,j)=>removeDay(j,key));
    },"arrow",t("移出旅行，保留路线","Remove day and keep route"));
    node(card,"h3","name",r.name);
    const range=window.atlasTimeline?.summary(r);
    node(card,"p","summary",[stopsLabel(r.stops.length),Number.isFinite(r.km)?r.km+" km":"",range].filter(Boolean).join(" · "));
    stopList(card,data,trip,key,r.stops);
    const tools=node(card,"footer","row");
    button(tools,t("地图","Map"),()=>{dialog.close();api.show([key]);},"tool").disabled=!r.stops.length;
    button(tools,t("时间轴","Timeline"),()=>api.timeline(key),"tool").disabled=!r.stops.length;
    button(tools,t("优化","Optimize"),()=>api.optimize(key),"tool").disabled=r.stops.length<3;
    button(tools,t("编辑","Edit"),()=>{dialog.close();api.edit(key);},"solid");
  }

  function refresh() {
    if (!dialog?.open) return;
    const data=valid(), trip=data.journeys.find(j=>j.id===selected) || data.journeys[0];
    const scroll=currentTrip===trip?.id ? content.scrollTop : 0;
    selected=currentTrip=trip?.id;
    if (drag) clearDrag();
    content.replaceChildren();
    if (!trip) {
      const blank=node(content,"div","welcome");
      node(blank,"span","eyebrow",t("多日行程","MULTI-DAY TRIPS"));
      node(blank,"h3","",t("把路线排进每一天","Plan your trip day by day"));
      node(blank,"p","",t("按天整理已有路线，也可以先留出空白日，把想去的地点放进未安排区。","Use existing routes, start with blank days, or set places aside for later."));
      button(blank,t("＋ 创建旅行","＋ Create trip"),()=>settings(),"primary");
      return;
    }
    const top=node(content,"div","top"), tools=node(top,"div","row");
    const picker=node(tools,"select","picker");
    picker.setAttribute("aria-label",t("选择旅行","Choose trip"));
    for (const j of data.journeys) node(picker,"option","",j.name).value=j.id;
    picker.value=selected;
    picker.onchange=()=>{selected=picker.value;notice.textContent="";refresh();};
    button(tools,t("编辑旅行","Edit trip"),()=>settings(trip));
    button(tools,t("＋ 新旅行","＋ New trip"),()=>settings(),"primary");
    const stopCount=trip.days.reduce((n,key)=>n+(routeById(data,key)?.stops.length || 0),0);
    const end=trip.startDate && trip.days.length>1 ? " — "+dateAt(trip.startDate,trip.days.length-1) : "";
    node(top,"p","summary",[trip.startDate+end,dayCount(trip.days.length),stopsLabel(stopCount)].filter(Boolean).join("   ·   "));
    const manage=node(top,"div","row");
    button(manage,t("＋ 空白日","＋ Blank day"),()=>{
      change((data,trip)=>{addDay(data,trip);});
      content.querySelector(".aj-card:last-child")?.scrollIntoView({block:"nearest"});
    }).disabled=trip.days.length>=MAX_DAYS;
    const free=freeRoutes(data);
    button(manage,t("纳入已有路线","Use existing route"),()=>{
      choose(t("选择一条路线作为新的一天","Choose a route for a new day"),free.map(r=>({key:r.id,label:r.name,hint:stopsLabel(r.stops.length),color:r.color})),
        id=>change((data,trip)=>{addDay(data,trip,id);}));
    }).disabled=!free.length || trip.days.length>=MAX_DAYS;
    button(manage,t("全程地图","Map all days"),()=>{dialog.close();api.show(trip.days.slice());},"primary").disabled=!stopCount;
    const layout=node(content,"div","layout");
    const pool=node(layout,"section","pool"), poolHead=node(pool,"header","row");
    node(poolHead,"strong","grow",poolLabel+" · "+trip.unassigned.length);
    const available=data.favorites.filter(f=>!trip.unassigned.includes(f.id));
    const favorite=button(poolHead,t("＋ 从收藏添加","＋ Favorites"),()=>{
      choose(t("从收藏添加","Add from favorites"),available.map(f=>({key:f.id,label:placeName(f.id),hint:f.folder,color:f.color})),
        key=>change((data,trip)=>addFavorite(data,trip,key)));
    },"tool");
    favorite.disabled=!available.length;
    if (!available.length) favorite.title=t("暂无可添加的收藏地点","No more favorites to add");
    stopList(pool,data,trip,null,trip.unassigned);
    const grid=node(layout,"div","grid");
    if (!trip.days.length) node(grid,"p","empty",t("添加一个空白日，或纳入「我的路线」中的路线。","Add a blank day or choose a route from My routes."));
    trip.days.forEach((key,i)=>dayCard(grid,data,trip,key,i));
    content.scrollTop=scroll;
  }
  function start(options) {
    api=options;
    if (dialog) return;
    dialog=node(document.body,"dialog","dialog");
    dialog.setAttribute("aria-labelledby","aj-title");
    const head=node(dialog,"header","heading");
    node(head,"h2","grow",t("多日行程","Multi-day trips")).id="aj-title";
    button(head,"×",()=>dialog.close(),"close",t("关闭","Close"));
    notice=node(dialog,"p","notice");
    notice.setAttribute("role","status");
    content=node(dialog,"div","content");
    popup=node(document.body,"dialog","popup");
    popup.setAttribute("aria-labelledby","aj-modal-title");
    dialog.addEventListener("close",()=>{clearDrag();if (popup.open) popup.close();});
  }
  function open(journeyId) {
    if (journeyId) selected=journeyId;
    notice.textContent="";
    if (!dialog.open) dialog.showModal();
    refresh();
  }
  window.atlasJourneys={start,open,refresh};
})();

/* Aina route comparisons are local. Never enqueue directions while exploring permutations. */
(() => {
  "use strict";
  const w = typeof window === "undefined" ? globalThis : window;
  const getPlace = id => w.atlasSavedPlaces?.byId.get(id);
  const positioned = p => Number.isFinite(p?.lat) && Math.abs(p.lat) <= 90 &&
    Number.isFinite(p.lng) && Math.abs(p.lng) <= 180;
  const rad = Math.PI / 180;
  const wrap = d => (d + 540) % 360 - 180;
  const delta = (a,b) => [wrap(b.lng - a.lng) * Math.cos((a.lat+b.lat)*rad/2), b.lat - a.lat];
  function straight(a,b) {
    const h = Math.sin((a.lat-b.lat)*rad/2)**2 +
      Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2;
    return Math.round(12742000 * Math.asin(Math.min(1,Math.sqrt(h))));
  }
  function details(meters, source, duration) {
    const timed = source === "google" && Number.isFinite(duration) && duration >= 0;
    const minutes = Math.max(meters > 0 ? 1 : 0, Math.round(timed ? duration/60000 : meters/67));
    return {meters, minutes, source, timed, estimated: source === "straight"};
  }
  function leg(fromId, toId) {
    if (fromId === toId) return details(0,"osm");
    const known = w.kyotoGeo?.distances?.[[fromId,toId].sort().join("|")];
    if (Number.isFinite(known)) return details(known,"osm");
    const a = getPlace(fromId), b = getPlace(toId);
    const segment = w.atlasMap?.getWalkingSegment?.(fromId,toId) ||
      (positioned(a) && positioned(b) && w.atlasWalking?.leg(a,b));
    if (Number.isFinite(segment?.meters) && segment.meters >= 0)
      return details(segment.meters, segment.source || "osm", segment.durationMillis);
    return positioned(a) && positioned(b) ? details(straight(a,b),"straight") : null;
  }

  // All proposals must use the same metric. Comparing cached road lengths against
  // uncached straight lines would systematically favor untried detours.
  async function model(ids, points, cancelled = () => false) {
    const n = ids.length;
    const large = n > 32;
    let estimated = large, google = false;
    const rows = [];
    let last = Date.now();
    for (let i=0; i<n && !estimated; i++) {
      rows[i] = [];
      for (let j=0; j<n; j++) {
        const item = leg(ids[i],ids[j]);
        if (!item || item.estimated) { estimated = true; break; }
        rows[i][j] = item;
        if (item.source === "google") google = true;
        if (Date.now() - last >= 12) {
          await new Promise(resolve => setTimeout(resolve,0));
          if (cancelled()) return null;
          last = Date.now();
        }
      }
    }
    function distance(i,j) {
      return estimated ? straight(points[i],points[j]) : rows[i][j].meters;
    }
    // A bend of 120 degrees or more at a stop is a reversal. This is a
    // stop-level indicator, independent of turns that follow the road itself.
    function reversal(i,j,k) {
      if (i < 0 || k >= n) return 0;
      const [x,y] = delta(points[i],points[j]), [u,v] = delta(points[j],points[k]);
      const dot = x*u+y*v;
      return +(dot < 0 && 4*dot*dot >= (x*x+y*y)*(u*u+v*v));
    }
    function measure(order) {
      let meters = 0, turns = 0, minutes = 0;
      for (let k=1; k<n; k++) {
        const a = order[k-1], b = order[k], m = distance(a,b);
        meters += m;
        minutes += !estimated && rows[a][b].timed ? rows[a][b].minutes : m/67;
        if (k > 1) turns += reversal(order[k-2],a,b);
      }
      return {order,meters,minutes:Math.max(meters>0 ? 1 : 0,Math.round(minutes)),turns};
    }
    return {n, distance, reversal, measure, estimated, large, google:google && !estimated};
  }

  // Lexicographic objective. A solution with fewer reversals may be longer,
  // so the comparison always displays both measurements before applying it.
  function score(item, bends) {
    return item.meters + (bends ? item.turns * 1e10 : 0);
  }
  function exact(data, locked, bends) {
    const memo = new Map(), n = data.n;
    function visit(pos, used, prev, last) {
      if (pos === n) return {cost:0};
      const key = (used * (n+1) + (bends ? prev+1 : 0)) * (n+1) + last+1;
      if (memo.has(key)) return memo.get(key);
      let best = {cost:Infinity};
      for (let next=0; next<n; next++) {
        if ((used & 1<<next) || (locked.has(pos) ? next !== pos : locked.has(next))) continue;
        const tail = visit(pos+1, used | 1<<next, last, next);
        const cost = tail.cost + (pos ? data.distance(last,next) : 0) +
          (bends && pos > 1 ? data.reversal(prev,last,next)*1e10 : 0);
        if (cost < best.cost) best = {cost, next, tail};
      }
      memo.set(key,best);
      return best;
    }
    const order = [];
    for (let node = visit(0,0,-1,-1); node.tail; node=node.tail) order.push(node.next);
    return data.measure(order);
  }

  // Bounded search for longer trips. Swaps touch at most four directed legs
  // and six bends; locked indices keep their exact positions throughout.
  function improve(data, locked, bends, seed) {
    const order = seed.slice(), n = order.length;
    const edges = new Set(), turns = new Set();
    function localCost() {
      let sum=0;
      for (const k of edges) if (k>=1 && k<n) sum+=data.distance(order[k-1],order[k]);
      if (bends) for (const k of turns) if (k>=1 && k<n-1)
        sum+=data.reversal(order[k-1],order[k],order[k+1])*1e10;
      return sum;
    }
    for (let pass=0; pass<(n>100 ? 3 : 7); pass++) {
      let changed = false;
      for (let i=0; i<n-1; i++) {
        if (locked.has(i)) continue;
        for (let j=i+1; j<Math.min(n,i+(n>100 ? 18 : 101)); j++) {
          if (locked.has(j)) continue;
          edges.clear(); turns.clear();
          for (const k of [i,j]) {
            edges.add(k); edges.add(k+1);
            if (bends) { turns.add(k-1); turns.add(k); turns.add(k+1); }
          }
          const before=localCost();
          [order[i],order[j]]=[order[j],order[i]];
          if (localCost() < before) changed = true;
          else [order[i],order[j]]=[order[j],order[i]];
        }
      }
      if (!changed) break;
    }
    return data.measure(order);
  }
  function solve(data, locked) {
    const original = data.measure(Array.from({length:data.n},(_,i)=>i));
    function choose(bends, seed) {
      if (data.n - locked.size < 2) return original;
      const choices = data.n<=9 ? [exact(data,locked,bends)] : [improve(data,locked,bends,original.order)];
      if (data.n>9 && seed && seed !== original) choices.push(improve(data,locked,bends,seed.order));
      return choices.reduce((best,next) => score(next,bends) < score(best,bends) ? next : best,original);
    }
    const shortest = choose(false);
    return [original, shortest, choose(true,shortest)];
  }

  const {t} = w.atlasLocale || {t:zh=>zh};
  const names = [t("原始顺序","Original"),t("少走路","Shorter walk"),t("少折返","Fewer reversals")];
  const number = meters => meters < 1000 ? Math.round(meters)+" m" : (meters/1000).toFixed(2)+" km";
  function summary(item) {
    return number(item.meters)+" · "+item.minutes+t(" 分钟"," min")+" · "+item.turns+t(" 次折返"," reversals");
  }
  function diagram(points, order) {
    // Same north-up extent for both panels. Only the visit order changes.
    const xy = points.map(p => delta(points[0],p));
    let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity;
    for (const [x,y] of xy) { x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y); }
    const scale = Math.min(298/Math.max(x1-x0,1e-10),146/Math.max(y1-y0,1e-10));
    const pixels = order.map(i => [170+(xy[i][0]-(x0+x1)/2)*scale,94-(xy[i][1]-(y0+y1)/2)*scale]);
    const line = pixels.map(p => p.join(",")).join(" ");
    const markers = pixels.map(([x,y],k) => {
      const big = k===0 || k===order.length-1 || order.length<=14;
      return `<g transform="translate(${x} ${y})"><circle r="${big?12:4}"/>${big ? `<text y="5">${k+1}</text>` : ""}</g>`;
    }).join("");
    return `<svg aria-hidden="true" viewBox="0 0 340 188"><polyline points="${line}"/>${markers}</svg>`;
  }

  let active;
  function open(route, {apply, notify} = {}) {
    active?.close();
    const ids = [...route.stops];
    if (ids.length < 3) {
      notify?.(t("至少添加 3 个站点后再优化。","Add at least three stops to optimize the order."));
      return;
    }
    const locked = new Set([0]);
    const dialog = active = document.createElement("dialog");
    dialog.className = "opt-dialog";
    dialog.setAttribute("aria-labelledby","opt-heading");
    dialog.innerHTML = `
      <header><div><h2 id="opt-heading">${t("优化路线","Optimize route")}</h2><p data-name></p></div>
      <button type="button" data-close aria-label="${t("关闭","Close")}" autofocus>×</button></header>
      <main>
        <div class="opt-options" role="group" aria-label="${t("路线方案","Route options")}">
          ${names.map(label => `<button type="button" disabled><strong>${label}</strong><span>—</span><small></small></button>`).join("")}
        </div>
        <p data-message role="status"></p>
        <div class="opt-maps" hidden><figure></figure><figure></figure></div>
        <p data-method></p>
        <div class="opt-lockbar">
          <b>${t("固定站位","Lock positions")}</b>
          <button type="button" data-start>${t("起点","Start")}</button>
          <button type="button" data-end>${t("终点","End")}</button>
          <button type="button" data-reset>${t("全部解锁","Unlock all")}</button>
        </div>
        <div class="opt-labels"><span>${t("原顺序 · 勾选固定","Original · check to lock")}</span><span>${t("预览顺序","Proposed order")}</span></div>
        <ol></ol>
      </main>
      <footer><p data-result></p>
        <button type="button" data-cancel>${t("取消","Cancel")}</button>
        <button type="button" data-apply disabled>${t("应用顺序","Apply order")}</button>
      </footer>`;
    const q = selector => dialog.querySelector(selector);
    const buttons = [...dialog.querySelectorAll(".opt-options button")];
    const maps = [...dialog.querySelectorAll("figure")];
    const applyButton=q("[data-apply]"), message=q("[data-message]"), result=q("[data-result]");
    const start=q("[data-start]"), end=q("[data-end]");
    const rows = [], local = new AbortController();
    let metric, choices, points, mode=1, generation=0;
    const same = () => route.stops.length === ids.length && ids.every((id,i) => route.stops[i] === id);
    const label = i => getPlace(ids[i])?.name || t("未命名站点","Unnamed stop");
    q("[data-name]").textContent = route.name;
    ids.forEach((id,i) => {
      const row = document.createElement("li");
      row.innerHTML = `<label><input type="checkbox"><b>${i+1}</b><span></span></label><span>—</span>`;
      q("ol").append(row);
      const box=row.querySelector("input");
      box.onchange=()=>toggle(i);
      rows.push({box,original:row.querySelector("label span"),proposal:row.lastElementChild});
    });
    function toggle(i) {
      if (locked.has(i)) locked.delete(i); else locked.add(i);
      recalculate();
    }
    function recalculate() {
      rows.forEach(({box},i) => { box.checked = locked.has(i); });
      start.setAttribute("aria-pressed",String(locked.has(0)));
      end.setAttribute("aria-pressed",String(locked.has(ids.length-1)));
      q("[data-reset]").disabled=!locked.size;
      if (!metric) return;
      choices=solve(metric,locked);
      display();
    }
    function display() {
      const original=choices[0], proposal=choices[mode];
      buttons.forEach((button,i) => {
        const item=choices[i];
        button.disabled=false;
        button.setAttribute("aria-pressed",String(mode===i));
        button.querySelector("span").textContent=number(item.meters);
        button.querySelector("small").textContent=item.minutes+t(" 分钟"," min")+" · "+item.turns+t(" 次折返"," rev.");
      });
      q(".opt-maps").hidden=false;
      maps.forEach((figure,i) => {
        const index=i?mode:0, item=choices[index];
        figure.innerHTML = diagram(points,item.order)+"<figcaption></figcaption>";
        figure.lastElementChild.textContent = names[index]+" · "+t("站序示意","Stop diagram");
        figure.setAttribute("aria-label",names[index]+" · "+summary(item));
      });
      rows.forEach(({proposal:target},i)=>{
        const index=proposal.order[i];
        target.textContent=(i+1)+"  "+label(index);
        target.classList.toggle("opt-changed",i!==index);
      });
      const changed = proposal.order.some((index,i)=>ids[index]!==ids[i]);
      applyButton.disabled=!changed || !same();
      const diff=proposal.meters-original.meters, mins=proposal.minutes-original.minutes;
      const signed=(n,unit)=> (n>0?"+":n<0?"−":"")+unit(Math.abs(n));
      result.textContent=changed ? t("较原路线 ","Change  ")+signed(diff,number)+" · "+signed(mins,n=>n+t(" 分钟"," min"))
        : mode===0 ? t("保留原顺序","Original order") : ids.length-locked.size<2 ?
          t("至少解锁两个站点","Unlock at least two stops") : t("当前顺序已合适","No better order found");
      message.textContent = metric.estimated ?
        (metric.large ? t("长路线采用直线估算。","Long route: straight-line estimates. ") :
          t("部分路段缺少步行资料，所有方案均按直线估算。","Some walking data is unavailable. All options use straight-line estimates. "))+
          t("时间按每分钟 67 米估算，不含停留。","Times assume 67 m/min, excluding stops.") :
        t("采用已有步行路网，时间不含停留。","Uses available walking routes. Times exclude stops.") +
          (metric.google ? " · Google Maps" : "") + " · © OpenStreetMap contributors";
      q("[data-method]").textContent=t("图中直线仅表示站序。站点间行进方向变化至少 120° 计一次折返。","Lines show stop order only. Direction changes of 120° or more count as reversals.")+
        (ids.length>9 ? t("多站路线使用近似优化。"," Longer routes use an approximate search.") : "");
    }
    function stale() {
      applyButton.disabled=true;
      message.textContent=t("路线已有变更，请关闭后重新打开。","This route changed. Close and reopen to refresh.");
    }
    async function calculate() {
      const token=++generation;
      if (!same()) { stale(); return; }
      metric=choices=null;
      applyButton.disabled=true;
      buttons.forEach(b=>{ b.disabled=true; b.querySelector("span").textContent="—"; b.querySelector("small").textContent=""; });
      q(".opt-maps").hidden=true;
      q("[data-method]").textContent=result.textContent="";
      points=ids.map((id,i)=>{
        rows[i].original.textContent=label(i);
        rows[i].proposal.textContent="—";
        const p=getPlace(id);
        return positioned(p)?{lat:p.lat,lng:p.lng}:null;
      });
      const missing = points.findIndex(p=>!p);
      if (missing>=0) {
        message.textContent=t("等待站点坐标，暂时无法比较。","Waiting for coordinates before comparing. ")+" "+label(missing);
        return;
      }
      message.textContent=t("正在比较站序…","Comparing stop orders…");
      const cancelled=()=>token!==generation || !dialog.open;
      const next=await model(ids,points,cancelled);
      if (cancelled()) return;
      if (!same()) { stale(); return; }
      metric=next;
      recalculate();
    }
    start.onclick=()=>toggle(0);
    end.onclick=()=>toggle(ids.length-1);
    q("[data-reset]").onclick=()=>{ locked.clear(); recalculate(); };
    buttons.forEach((button,index)=>{button.onclick=()=>{mode=index;display();};});
    q("[data-close]").onclick=q("[data-cancel]").onclick=()=>dialog.close();
    applyButton.onclick=()=>{
      if (!same()) { stale(); return; }
      if (!choices || applyButton.disabled) return;
      if (points.some((p,i)=>p.lat!==getPlace(ids[i])?.lat || p.lng!==getPlace(ids[i])?.lng)) {
        calculate(); return;
      }
      const stops = choices[mode].order.map(i=>ids[i]);
      dialog.close();
      apply?.(stops);
    };
    dialog.addEventListener("close",()=>{
      generation++;
      local.abort(); dialog.remove();
      if (active===dialog) active=null;
    },{once:true});
    for (const event of ["aina-google-walking-updated","aina-place-name-updated","atlas:basemap-state"])
      w.addEventListener(event,calculate,{signal:local.signal});
    document.body.append(dialog);
    dialog.showModal();
    recalculate(); calculate();
  }
  if (typeof module !== "undefined" && module.exports) module.exports={leg,model,solve};
  else w.atlasOptimizer=Object.freeze({open,leg});
})();

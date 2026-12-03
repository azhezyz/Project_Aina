(() => {
  "use strict";
  function located(p) {
    return Number.isFinite(p?.lat) && Math.abs(p.lat)<=90 && Number.isFinite(p.lng) && Math.abs(p.lng)<=180;
  }
  function distance(a,b) {
    if (!located(a) || !located(b)) return null;
    const rad=Math.PI/180;
    const h=Math.sin((a.lat-b.lat)*rad/2)**2 +
      Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2;
    return 12742000*Math.asin(Math.sqrt(Math.min(h,1)));
  }
  // The receiving app determines the origin. Never put a device fix in a URL.
  function directions(place) {
    const dest=located(place) ? place.lat+","+place.lng : place?.googlePlaceId && place.name;
    if (!dest) return "";
    const url=new URL("https://www.google.com/maps/dir/");
    const params=new URLSearchParams({api:"1",destination:dest,travelmode:"walking",dir_action:"navigate"});
    if (place.googlePlaceId) params.set("destination_place_id",place.googlePlaceId);
    url.search=params;
    return url.href.length<=2048 ? url.href : "";
  }
  function summary(stops,get,selected) {
    const visited=stops.filter(id=>get(id)==="visited").length;
    const skipped=stops.filter(id=>get(id)==="skipped").length;
    const next=stops.includes(selected) && !get(selected) ? selected : stops.find(id=>!get(id));
    return {visited,skipped,next};
  }
  if (typeof module!=="undefined" && module.exports) {
    module.exports={distance,directions,summary};
    return;
  }
  const {t}=window.atlasLocale;
  const map=window.atlasMap, progress=window.AinaProgress, gps=window.AinaLocation;
  const atlas=document.getElementById("atlas");
  const place=id=>window.atlasSavedPlaces.byId.get(id);
  let host,routeId,selected,fix,watching=false,panel,header,list,resize,ui;
  const current=()=>host?.state.routes.find(r=>r.id===routeId);
  const get=id=>progress.get(routeId,id);
  const stats=()=>summary(current().stops,get,selected);
  function node(parent,tag,text,cls) {
    const el=document.createElement(tag);
    if (cls) el.className=cls;
    if (text) el.textContent=text;
    parent.append(el);
    return el;
  }
  function button(parent,label,action,cls) {
    const b=node(parent,"button",label,cls);
    b.type="button"; b.onclick=action;
    return b;
  }
  function measure() {
    if (host) map.setBottom(panel.offsetHeight+12);
  }
  function showLocation() {
    const status=fix?.status;
    const labels={
      locating:t("正在定位…","Finding your location…"), paused:t("定位已暂停","Location paused"),
      denied:t("定位被拒绝，请检查网站权限","Location denied. Check site permissions."),
      unsupported:t("此环境无法定位","Location unavailable in this browser"),
      timeout:t("定位超时，等待更新","Timed out · waiting for a fix"),
      unavailable:t("暂时无法定位","Location temporarily unavailable"), stale:t("等待新的定位","Waiting for a fresh fix")
    };
    ui.toggle.textContent=watching ? t("关闭定位","Stop GPS") : t("开启定位","Locate me");
    ui.toggle.setAttribute("aria-pressed",String(watching));
    ui.center.hidden=status!=="live";
    let text=labels[status] || t("仅在前台定位，不保存轨迹","Foreground only · no track saved");
    if (status==="live") {
      const d=distance(fix,place(stats().next));
      const distanceText=d===null ? "" : t("直线 ","Direct ")+(d<1000 ? Math.round(d)+" m" : (d/1000).toFixed(1)+" km")+" · ";
      text=distanceText+"±"+Math.ceil(fix.accuracy)+" m";
    }
    ui.location.textContent=text;
  }
  function toggle() {
    if (watching) {
      gps.stop(); watching=false; fix=null; showLocation(); return;
    }
    watching=true;
    gps.start(value=>{
      if (!host || !watching) return;
      fix=value;
      if (["unsupported","denied"].includes(value.status)) watching=false;
      showLocation();
    });
  }
  function focusNext() {
    map.setState(mapState(host.state));
    const id=stats().next;
    if (!id || !map.focusPlace(id)) map.focusRoute(routeId);
  }
  function select(id) {
    if (!current()?.stops.includes(id)) return;
    if (get(id)) { openList(); return; }
    selected=id;
    refresh(); focusNext();
  }
  function mark(status,id,event) {
    // A double tap must never mark the freshly displayed next stop.
    if (event.detail>1 || id!==stats().next) return;
    progress.set(routeId,id,status);
    selected=null;
    refresh(); focusNext();
  }
  function openList() {
    if (list.open) return;
    list.replaceChildren();
    const bar=node(list,"header");
    node(bar,"h2",t("全程站点","All stops"));
    button(bar,t("关闭","Close"),()=>list.close());
    current().stops.forEach((id,i)=>{
      const row=node(list,"div","","at-row");
      node(row,"span",String(i+1));
      node(row,"strong",place(id)?.name);
      const status=get(id);
      if (status) node(row,"small",status==="visited"?t("已打卡","Visited"):t("已跳过","Skipped"));
      button(row,status ? t("恢复","Restore") : t("去这里","Go here"),()=>{
        if (status) progress.set(routeId,id,"");
        list.close(); select(id);
      });
    });
    if (stats().visited+stats().skipped) button(list,t("重置本路线进度","Reset this walk"),()=>{
      if (!confirm(t("清除这条路线的打卡和跳过记录？","Clear visits and skips for this walk?"))) return;
      progress.reset(routeId); selected=null;
      list.close(); refresh(); focusNext();
    },"at-reset");
    list.showModal();
  }
  function refresh() {
    const r=current();
    if (!r?.stops.length) { close(); return; }
    const {visited,skipped,next}=stats(), n=r.stops.length;
    const day=window.atlasPlanning.dayFor(host.state.journeys,r.id);
    ui.title.textContent=[day && "Day "+(day.index+1),day?.date,r.name].filter(Boolean).join(" · ");
    ui.count.textContent=t(visited+" 站已打卡 · "+skipped+" 站跳过",visited+" visited · "+skipped+" skipped");
    ui.bar.max=n;
    ui.bar.value=visited+skipped;
    ui.actions.hidden=!next;
    ui.target.disabled=!next;
    if (next) {
      const i=r.stops.indexOf(next), p=place(next);
      const timeline=window.atlasTimeline;
      const at=r.schedule ? timeline.stamp(timeline.calculate(r,r.schedule).rows[i].arrival) : "";
      ui.label.textContent=t("下一站","Next stop")+" · "+(i+1)+" / "+n+(at ? t(" · 计划 "," · Planned ")+at : "");
      ui.target.textContent=p?.name || t("未命名地点","Unnamed place");
      const url=directions(p);
      if (url) ui.link.href=url; else ui.link.removeAttribute("href");
      ui.link.textContent=url ? t("步行导航 ↗","Walk ↗") : t("暂无导航","Unavailable");
      ui.visit.onclick=event=>mark("visited",next,event);
      ui.skip.onclick=event=>mark("skipped",next,event);
      if (p?.dynamic) host.requestName(p);
    } else {
      ui.label.textContent=t("本段行程结束","Walk complete");
      ui.target.textContent=skipped ? t("可在全部站点恢复跳过的地点","Restore skipped stops from All stops") : t("所有站点都已打卡","Every stop visited");
    }
    showLocation();
  }
  function mapState(state) {
    const r=current();
    return r?.stops.length ? {...state,routes:[r],activeRouteId:r.id,visibleIds:[r.id],pinnedIds:[],selectedId:stats().next || null} : state;
  }
  function open(id,context) {
    if (host || !context.state.routes.some(r=>r.id===id && r.stops.length)) return;
    host=context; routeId=id;
    atlas.classList.add("at-travel");
    header=node(atlas,"div","","at-header");
    const title=node(header,"div");
    ui={title:node(title,"strong"),count:node(title,"small"),bar:node(title,"progress")};
    ui.bar.setAttribute("aria-label",t("行程进度","Walk progress"));
    const exit=button(header,t("退出","Exit"),close);
    panel=node(atlas,"section","","at-panel");
    panel.setAttribute("aria-label",t("旅行模式","Travel mode"));
    list=node(document.body,"dialog","","af-dialog at-list");
    list.setAttribute("aria-label",t("全程站点","All stops"));
    const top=node(panel,"div","","at-line");
    ui.label=node(top,"strong");
    button(top,t("全部站点","All stops"),openList);
    const live=node(panel,"div");
    live.setAttribute("aria-live","polite");
    ui.target=button(live,"",focusNext,"at-target");
    const gpsRow=node(panel,"div","","at-line");
    ui.location=node(gpsRow,"small");
    ui.center=button(gpsRow,t("回到我","Recenter"),()=>{
      if (!gps.center()) host.notify(t("当前位置不在可用底图内","Outside the available map"));
    });
    ui.toggle=button(gpsRow,"",toggle);
    ui.actions=node(panel,"div","","at-actions");
    ui.link=node(ui.actions,"a");
    Object.assign(ui.link,{target:"_blank",rel:"noopener noreferrer",title:t("在 Google 地图中步行导航","Walking directions in Google Maps")});
    ui.link.setAttribute("aria-label",ui.link.title);
    ui.visit=button(ui.actions,t("打卡","Check in"));
    ui.skip=button(ui.actions,t("跳过","Skip"));
    host.render();
    resize=new ResizeObserver(measure); resize.observe(panel);
    measure(); map.focusRoute(id); exit.focus({preventScroll:true});
  }
  function close() {
    if (!host) return;
    const {render}=host;
    gps.stop(); watching=false; fix=selected=host=null;
    resize?.disconnect();
    list.close(); list.remove(); panel.remove(); header.remove();
    atlas.classList.remove("at-travel");
    render();
    map.setBottom(atlas.classList.contains("ae-editing") && innerWidth>=960 ? 0 : document.getElementById("sheet").offsetHeight);
    map.focusRoute(routeId);
    document.querySelector('[data-action="travel"]')?.focus({preventScroll:true});
  }
  window.AinaTravel={open,close,active:()=>!!host,select,refresh,mapState};
})();

(() => {
  "use strict";
  const {t}=window.atlasLocale;
  const past=[],future=[];
  let model,drag,frame,droppedPointer;
  function snapshot() {
    const {routes,journeys,visibleIds,activeRouteId,editingRouteId,travelProgress}=model.state;
    return structuredClone({routes,journeys,visibleIds,activeRouteId,editingRouteId,travelProgress});
  }
  function checkpoint() {
    past.push(snapshot()); if(past.length>50)past.shift();
    future.length=0;
    model.dismiss();
  }
  function restore(redo=false) {
    const from=redo?future:past, to=redo?past:future;
    if(!from.length)return;
    to.push(snapshot());
    const next=from.pop();
    next.travelProgress=window.AinaProgress.restore(next);
    Object.assign(model.state,next);
    model.dismiss();
    model.commit();
    model.notify(redo?t("已重做","Redone"):t("已撤销","Undone"));
  }
  function reset() { past.length=future.length=0;model.dismiss(); }
  function clearMarker() {
    document.querySelectorAll(".ae-before,.ae-after,.ae-target").forEach(el=>el.classList.remove("ae-before","ae-after","ae-target"));
  }
  function target(x,y) {
    const list=document.querySelector(".ap-view-route .ap-stops");
    if(!list || list.closest("[inert]"))return;
    const box=list.getBoundingClientRect(),panel=model.body.getBoundingClientRect();
    if(x<box.left-10 || x>box.right+10 || y<Math.max(box.top-16,panel.top) || y>Math.min(box.bottom+18,panel.bottom))return;
    const rows=[...list.children];
    const index=rows.findIndex(row=>{const r=row.getBoundingClientRect();return y<r.top+r.height/2;});
    if(!rows.length)list.classList.add("ae-target");
    else if(index===-1)rows.at(-1).classList.add("ae-after");
    else rows[index].classList.add("ae-before");
    return index===-1?rows.length:index;
  }
  function tick() {
    if(!drag?.active)return;
    const {x,y}=drag;
    const panel=model.body.getBoundingClientRect();
    if(x>panel.left && x<panel.right && y>=panel.top && y<panel.bottom) {
      if(y<panel.top+42)model.body.scrollTop-=8;
      if(y>panel.bottom-42)model.body.scrollTop+=8;
    }
    clearMarker();target(x,y);
    frame=requestAnimationFrame(tick);
  }
  function begin(event) {
    if(!event.isPrimary || event.button!==0 || model.state.view!=="route" || event.target.closest("button,a,input,textarea"))return;
    droppedPointer=null;
    const grip=event.target.closest(".ae-grip"),bar=event.target.closest(".aw-titlebar");
    if(!grip && !bar)return;
    const route=model.state.routes.find(r=>r.id===model.state.editingRouteId);
    if(!route)return;
    const index=grip?Number(grip.dataset.index):-1;
    const id=grip?route.stops[index]:bar.closest(".aw-window").dataset.placeId;
    drag={pointer:event.pointerId,x:event.clientX,y:event.clientY,index,id,routeId:route.id,stops:route.stops.slice()};
    if(grip){event.preventDefault();grip.setPointerCapture(event.pointerId);}
  }
  function move(event) {
    if(!drag || drag.pointer!==event.pointerId)return;
    if(!drag.active) {
      if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<5)return;
      drag.active=true;
      drag.ghost=document.createElement("span");drag.ghost.className="ae-ghost";
      drag.ghost.textContent=model.name(drag.id);
      document.body.append(drag.ghost);tick();
    }
    drag.x=event.clientX;drag.y=event.clientY;
    drag.ghost.style.transform="translate("+Math.min(drag.x+10,innerWidth-165)+"px,"+(drag.y-38)+"px)";
  }
  function finish(event) {
    if(!drag || (event.pointerId!=null && drag.pointer!==event.pointerId))return;
    const prev=drag; drag=null;cancelAnimationFrame(frame);prev.ghost?.remove();
    const slot=prev.active && event.type==="pointerup" ? target(event.clientX,event.clientY) : undefined;
    clearMarker();
    if(slot===undefined)return;
    const route=model.state.routes.find(r=>r.id===prev.routeId);
    if(!route || route.id!==model.state.editingRouteId || JSON.stringify(route.stops)!==JSON.stringify(prev.stops))return;
    if(prev.index<0) {droppedPointer=prev.pointer;model.add(prev.id,slot);return;}
    const dest=slot>prev.index?slot-1:slot;
    if(dest===prev.index)return;
    checkpoint();
    route.stops.splice(prev.index,1);route.stops.splice(dest,0,prev.id);
    route.status="draft";model.commit();
  }
  function start(options) {
    model=options;
    document.addEventListener("pointerdown",begin,true);
    document.addEventListener("pointermove",move,true);
    for(const event of ["pointerup","pointercancel"])document.addEventListener(event,finish,true);
    window.addEventListener("blur",finish);
    document.addEventListener("keydown",e=>{
      if(drag && e.key==="Escape"){finish(e);e.stopPropagation();return;}
      if((!e.ctrlKey && !e.metaKey) || e.altKey || e.isComposing || e.target.closest("input,textarea,[contenteditable]") ||
        document.querySelector("dialog[open]") || model.state.view==="name" || model.preview() || window.AinaTravel.active())return;
      const key=e.key.toLowerCase();
      if(key!=="z" && key!=="y")return;
      e.preventDefault();restore(key==="y"||e.shiftKey);
    },true);
    function highlight(e) {
      if(drag || !e.target.closest(".ap-stop-place"))return;
      model.highlight(e.type==="pointerover" ? e.target.closest(".ap-stop-place").dataset.value : null);
    }
    model.body.addEventListener("pointerover",highlight);
    model.body.addEventListener("pointerout",highlight);
  }
  window.atlasEditor={start,checkpoint,restore,reset,canUndo:()=>past.length>0,canRedo:()=>future.length>0,busy:()=>!!drag,dropped:pointer=>pointer===droppedPointer};
})();

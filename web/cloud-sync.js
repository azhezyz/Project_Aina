(() => {
  "use strict";
  const {t} = window.atlasLocale;
  const config = window.AINA_CONFIG || {};
  const enabled = !!(config.cloudSyncEnabled && config.cloudUserScope);
  const key = "aina.sync-base.v1";
  const storage = window.atlasStorage.local;
  let model, base, initial, conflict, timer, running = false, queued = false, applying = false;
  let message = enabled ? t("正在连接…","Connecting…") : t("仅本机","On this device");
  let dialog, status, choices, detail, retry;
  // Object order varies across Flask, local storage and the two language versions.
  function signature(data) {
    const trip = {...data.trip};
    if (!Object.keys(trip.travelProgress || {}).length) delete trip.travelProgress;
    if (!trip.journeys?.length) delete trip.journeys;
    if (!trip.favorites?.length) delete trip.favorites;
    delete trip.activeRouteId; // Selecting a route isn't an edit.
    trip.savedPlaces = [...trip.savedPlaces].sort((a,b) => a.placeId < b.placeId ? -1 : a.placeId > b.placeId ? 1 : 0);
    return JSON.stringify({trip,preferences:data.preferences}, (_,v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
  }
  function show(text) {
    message = text;
    document.querySelectorAll("[data-sync-status]").forEach(node => { node.textContent = text; });
    if (status) status.textContent = text;
    if (choices) choices.hidden = !conflict;
    if (retry) retry.disabled = running || !!conflict;
  }
  function remember(version, data) {
    base = {version, signature:signature(data)};
    try { storage.setItem(key, JSON.stringify(base)); } catch { /* Ask before overwriting on next visit. */ }
  }
  function replace(data) {
    applying = true;
    try { model.apply(structuredClone(data)); }
    finally { applying = false; }
  }
  function resolve(remote, mode) {
    if (remote !== conflict) return;
    try {
      const local = model.read();
      const next = mode === "merge" ? window.atlasTransfer.merge(local,remote.data,{sameAccount:true}) : remote.data;
      if (mode === "cloud" && !confirm(t("用云端版本替换本机未同步的修改？可先导出本机备份。","Replace unsynced changes with the cloud version? You can export a backup first."))) return;
      replace(next);
      remember(remote.version,remote.data);
      conflict = null;
      show(t("正在核对…","Checking…"));
      sync();
    } catch { show(t("无法合并，请先导出备份","Could not merge. Export a backup first.")); }
  }
  function reconcile(remote) {
    const local = model.read(), here = signature(local);
    if (remote.data && signature(remote.data) === here) {
      remember(remote.version,local);
    } else if (remote.data && (!base || remote.version !== base.version)) {
      const clean = base ? here === base.signature : model.untouched && here === initial;
      if (!clean) {
        conflict = remote;
        detail.textContent = t("本机 " + local.trip.routes.length + " 条，云端 " + remote.data.trip.routes.length +
          " 条。合并会保留本机偏好，将不同的路线一并保存。", "This device has " + local.trip.routes.length +
          " routes and the cloud has " + remote.data.trip.routes.length + ". Merge keeps your device preferences and combines distinct routes.");
        show(t("两端都有修改","Changes on both devices"));
        if (!model.busy()) open();
        return;
      }
      if (model.busy()) { show(t("待接收云端更新","Update available")); return; }
      replace(remote.data);
      remember(remote.version,model.read());
    } else if (!remote.data && !base) {
      // A blank device must not upload the two examples over a real workspace.
      if (model.untouched && here === initial) {
        show(t("云端已连接","Cloud connected"));
        return;
      }
      base = {version:0,signature:null};
    } else if (!remote.data && base?.version) {
      throw new Error("missing workspace");
    }
    if (base && signature(model.read()) !== base.signature) queued = true;
    else show(t("已同步","Synced"));
  }
  async function sync() {
    if (!enabled || !model || conflict) return;
    if (running) { queued = true; return; }
    clearTimeout(timer);
    queued = false;
    running = true;
    const data = model.read();
    const write = base && signature(data) !== base.signature;
    if (write) show(t("同步中…","Syncing…"));
    try {
      const response = await fetch("/api/sync", {
        method:write ? "POST" : "GET", cache:"no-store", redirect:"error",
        headers:{"X-Aina-Scope":config.cloudUserScope,...(write ? {"Content-Type":"application/json"} : {})},
        body:write ? JSON.stringify({version:base.version,data}) : undefined,
        keepalive:!!write && document.hidden && new Blob([JSON.stringify(data)]).size < 60000,
        signal:AbortSignal.timeout(20000)
      });
      if (!response.ok && response.status !== 409) throw new Error(String(response.status));
      const remote = await response.json();
      if (!Number.isSafeInteger(remote.version) || (!remote.data && remote.version !== 0)) throw new Error("invalid response");
      if (write && response.ok) {
        remember(remote.version,data);
        queued = signature(model.read()) !== base.signature;
        if (!queued) show(t("已同步","Synced"));
      } else reconcile(remote);
    } catch (error) {
      show(error.message === "413" ? t("数据过大，请导出备份","Too large. Export a backup.") :
        error.message === "403" ? t("请刷新并重新登录","Reload and sign in again") :
        t("同步暂未完成，稍后重试","Sync pending · retry later"));
    } finally {
      running = false;
      show(message);
      if (queued && !conflict) timer = setTimeout(sync,300);
    }
  }
  async function flush() {
    if (!enabled || !model || conflict) return false;
    // Sharing a built-in route also needs a persisted owner workspace.
    const until = Date.now()+22000;
    while (running && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,80));
    if (running || conflict) return false;
    if (!base) base={version:0,signature:null};
    await sync();
    return !conflict && !!base?.version && signature(model.read()) === base.signature;
  }
  function changed() {
    if (!enabled || !model || applying || conflict) return;
    const here = signature(model.read());
    if (here === (base?.signature ?? initial) && !running) return;
    show(t("等待同步…","Pending…"));
    clearTimeout(timer);
    timer = setTimeout(sync,550);
  }
  function open() {
    if (!dialog.open) dialog.showModal();
  }
  function start(options) {
    model = options;
    initial = signature(model.read());
    dialog = document.createElement("dialog");
    dialog.id = "sync-dialog";
    dialog.setAttribute("aria-labelledby","sync-heading");
    document.body.append(dialog);
    function item(tag,text,fn,parent=dialog) {
      const el = document.createElement(tag);
      el.textContent = text;
      if (fn) { el.type = "button"; el.addEventListener("click",fn); }
      parent.append(el);
      return el;
    }
    item("button",t("关闭","Close"),()=>dialog.close()).className = "sync-close";
    item("h2",t("我的数据","My data")).id = "sync-heading";
    status = item("strong",message);
    status.setAttribute("role","status");
    item("p",enabled ? t("路线、打卡和跳过记录、固定地点、备注和地图图层会在同一 Google 账号的设备间同步。实时位置不会同步，也不会写入行程。","Routes, visited and skipped stops, pins, notes and map layers sync across this Google account. Your live location is never saved to your trip or synced.") :
      t("路线和打卡记录保存在当前浏览器。导出备份后，可在正式站的「我的数据」中导入。","Routes and progress are stored in this browser. Export a backup and import it under My data on the private site."));
    item("p",t("导出的行程文件不含打卡和跳过记录。","Trip exports exclude check-ins and skips."));
    if (enabled) {
      choices = item("section","");
      choices.hidden = true;
      detail = item("p","",null,choices);
      item("button",t("合并两端路线","Merge routes"),()=>resolve(conflict,"merge"),choices);
      item("button",t("采用云端版本","Use cloud version"),()=>resolve(conflict,"cloud"),choices);
      retry = item("button",t("立即同步","Sync now"),sync);
      if (window.atlasArtMap?.library) item("button",t("我的云端作品","My artwork"),()=>{dialog.close();window.atlasArtMap.library();});
    }
    window.atlasTransfer.mount(dialog,{read:model.read,apply:data=>{model.apply(data);changed();}});
    if (!enabled) return;
    try { base = JSON.parse(storage.getItem(key)); } catch { /* First visit. */ }
    window.addEventListener("online",sync);
    document.addEventListener("visibilitychange",()=>{
      if (!document.hidden || signature(model.read()) !== (base?.signature ?? initial)) sync();
    });
    setInterval(()=>{if (!document.hidden && !running && !model.busy()) sync();},60000);
    sync();
  }
  window.atlasSync = {start,changed,open,flush,status:()=>message};
})();

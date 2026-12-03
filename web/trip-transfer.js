(() => {
  "use strict";
  const {t} = window.atlasLocale;
  const limit = 900 * 1024;
  const invalid = t("文件格式不正确，请选择 Aina 导出的行程 JSON。", "Choose a valid Aina trip JSON file.");
  const tooLarge = t("行程超过 900 KiB，未合并。", "Trip exceeds 900 KiB. Nothing was merged.");
  function check(ok) { if (!ok) throw new Error(invalid); }
  function text(value) {
    check(typeof value === "string" && value.trim() && value.length <= 1024 && !/[\x00-\x1f]/.test(value));
    return value;
  }
  function encode(data) {
    const json = JSON.stringify(data);
    if (new TextEncoder().encode(json).length > limit) throw new Error(tooLarge);
    return json;
  }

  // Rebuild imported records from known fields only. Provider coordinates stay on device.
  function clean(trip) {
    check(trip?.schemaVersion === 5 && Array.isArray(trip.routes) && Array.isArray(trip.savedPlaces));
    const known = new Set(window.atlasData.places.filter(p => !p.dynamic).map(p => p.id));
    const savedPlaces = trip.savedPlaces.map(p => {
      const placeId = text(p?.placeId);
      check(!known.has("google:" + placeId) && placeId.trim() === placeId);
      known.add("google:" + placeId);
      const number=p.number ?? known.size;
      check(Number.isSafeInteger(number) && number > 0 && number < Number.MAX_SAFE_INTEGER);
      const record = {placeId, number};
      if (p.label !== undefined) record.label = text(p.label);
      return record;
    });
    const ids = new Set();
    function references(items, valid) {
      check(Array.isArray(items) && items.every(id => valid.has(id)));
      return items.slice();
    }
    const routes = trip.routes.map(r => {
      const id = text(r?.id);
      check(!ids.has(id) && /^#[\da-f]{6}$/i.test(text(r.color)) && ["draft","complete"].includes(r.status));
      ids.add(id);
      const route = {id, name:text(r.name), color:r.color, status:r.status, stops:references(r.stops,known)};
      if (r.schedule !== undefined) {
        route.schedule = window.atlasPlanning.schedule(r.schedule,route.stops);
        check(route.schedule);
      }
      if (r.defaultName !== undefined) route.defaultName = text(r.defaultName);
      if (r.nameOrigin !== undefined) {
        const origin = r.nameOrigin;
        check(origin && typeof origin === "object" && !Array.isArray(origin));
        route.nameOrigin = {};
        for (const key of ["preset","text"]) if (origin[key] !== undefined) route.nameOrigin[key] = text(origin[key]);
        if (origin.copies !== undefined) {
          check(Number.isSafeInteger(origin.copies) && origin.copies >= 0 && origin.copies <= route.name.length);
          route.nameOrigin.copies = origin.copies;
        }
      }
      return route;
    });
    const {activeRouteId} = trip;
    check(activeRouteId === null || ids.has(activeRouteId));
    const visibleIds = references(trip.visibleIds,ids), pinnedIds = references(trip.pinnedIds,known);
    check(pinnedIds.length <= 2);
    const favorites = Array.isArray(trip.favorites) ? trip.favorites.filter(f=>known.has(f?.id)) : [];
    const journeys=window.atlasPlanning.journeys(trip.journeys,routes,known);
    if (trip.journeys !== undefined) {
      check(Array.isArray(trip.journeys) && journeys.length===trip.journeys.length);
      journeys.forEach((j,i)=>{
        const source=trip.journeys[i];
        check(j.days.length===source.days.length && j.unassigned.length===source.unassigned.length);
      });
    }
    return {schemaVersion:5,routes,savedPlaces,activeRouteId,visibleIds,pinnedIds,favorites,journeys};
  }

  function merge(local, incoming, {sameAccount=false}={}) {
    const trip = clean(local?.trip), other = clean(incoming?.trip);
    const ids = new Set(trip.routes.map(r => r.id)), names = new Set(trip.routes.map(r => r.name));
    const signature = r => JSON.stringify([r.name.replace(/ \((?:导入|Imported) \d+\)$/,""), r.stops, r.color.toLowerCase(), r.status,r.schedule]);
    const seen = new Map(trip.routes.map(r => [signature(r),r.id]));
    const visible = new Set(other.visibleIds);
    const dayIds=new Set(other.journeys.flatMap(j=>j.days));
    const mapped=new Map();
    for (const route of other.routes) {
      const key = signature(route);
      const same=trip.routes.find(r=>r.id===route.id && signature(r)===key);
      // Two different days can have exactly the same name and stops.
      const existing=same?.id || (!dayIds.has(route.id) && seen.get(key));
      if (existing) {
        mapped.set(route.id,existing);
        trip.activeRouteId ??= route.id === other.activeRouteId ? existing : null;
        continue;
      }
      const sourceId = route.id;
      if (ids.has(sourceId)) route.id = crypto.randomUUID();
      if (names.has(route.name)) {
        let n = 2;
        const base = route.name;
        do { route.name = text(base + t(" (导入 ", " (Imported ") + n++ + ")"); } while (names.has(route.name));
        delete route.defaultName;
        delete route.nameOrigin;
      }
      mapped.set(sourceId,route.id);
      ids.add(route.id);
      names.add(route.name);
      seen.set(key,route.id);
      trip.routes.push(route);
      if (sourceId === other.activeRouteId) trip.activeRouteId ??= route.id;
      if (visible.has(sourceId)) trip.visibleIds.push(route.id);
    }
    const occupied=new Set(trip.journeys.flatMap(j=>j.days));
    for(const incoming of other.journeys) {
      const j={...incoming,days:incoming.days.map(id=>mapped.get(id))};
      const same=trip.journeys.find(old=>old.id===j.id);
      if(same && JSON.stringify(same)===JSON.stringify(j))continue;
      if(same) {
        j.id=crypto.randomUUID();
        j.name=j.name.slice(0,47)+t(" (导入)"," (Imported)");
      }
      j.days=j.days.map(id=>{
        if(!occupied.has(id)) {occupied.add(id);return id;}
        const copy=structuredClone(trip.routes.find(r=>r.id===id));
        copy.id=crypto.randomUUID();
        trip.routes.push(copy);
        occupied.add(copy.id);
        return copy.id;
      });
      trip.journeys.push(j);
    }
    check(trip.journeys.length<=100);
    trip.pinnedIds = [...new Set([...trip.pinnedIds,...other.pinnedIds])].slice(0,2);
    const favorites = new Map(trip.favorites.map(f=>[f.id,f]));
    for (const f of other.favorites) if (!favorites.has(f.id)) favorites.set(f.id,f);
    trip.favorites = [...favorites.values()];
    const used = new Set([...trip.pinnedIds,...trip.journeys.flatMap(j=>j.unassigned),...favorites.keys(),...trip.routes.flatMap(r => r.stops)]);
    const places = new Map(trip.savedPlaces.map(p => [p.placeId,p]));
    const numbers = new Set(trip.savedPlaces.map(p => p.number));
    let next = 1;
    for (const p of other.savedPlaces) {
      if (!used.has("google:" + p.placeId)) continue;
      const existing = places.get(p.placeId);
      if (existing) {
        if (!existing.label && p.label) existing.label = p.label;
        continue;
      }
      if (numbers.has(p.number)) {
        while (numbers.has(next)) next++;
        p.number = next;
      }
      numbers.add(p.number);
      trip.savedPlaces.push(p);
    }
    if (local.trip.travelProgress || (sameAccount && incoming.trip.travelProgress)) {
      trip.travelProgress = window.AinaProgress.merge(local.trip,sameAccount ? incoming.trip : null,mapped,trip.routes);
    }
    const data = {trip, preferences:local.preferences ?? null};
    encode(data);
    return data;
  }

  function mount(container,{read,apply}) {
    const row = document.createElement("div"), status = document.createElement("p");
    row.className = "pc-dialog-buttons";
    status.className = "pc-help";
    status.setAttribute("role","status");
    function button(label, fn) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.addEventListener("click",fn);
      row.append(btn);
      return btn;
    }
    button(t("导出行程 JSON","Export trip JSON"), () => {
      try {
        const {trip,preferences} = read();
        const json = encode({trip:clean(trip),preferences:preferences ?? null});
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([json],{type:"application/json"}));
        link.download = "Aina-" + new Date().toISOString().slice(0,10) + ".json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),30000);
        status.textContent = t("请妥善保管行程文件，文件中包含地点和备注。","Keep this file private. It contains places and notes.");
      } catch (error) { status.textContent = error.message === tooLarge ? tooLarge : t("无法导出行程。","Could not export trip."); }
    });
    if (window.atlasStorage.cloud) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";
      input.hidden = true;
      const btn = button(t("导入并合并行程","Import and merge"), () => input.click());
      input.addEventListener("change",async () => {
        const file = input.files[0];
        if (!file) return;
        input.value = "";
        btn.disabled = true;
        try {
          if (file.size > limit) throw new Error(tooLarge);
          const incoming = JSON.parse(await file.text());
          const local = read(), data = merge(local,incoming);
          const count = data.trip.routes.length - local.trip.routes.length;
          apply(data);
          status.textContent = t("已合并，新增 " + count + " 条路线。原路线已保留。", "Merged. Added " + count + " routes. Existing routes kept.");
        } catch (error) {
          status.textContent = [invalid,tooLarge].includes(error.message) ? error.message :
            t("导入失败，请检查行程文件后重试。","Import failed. Check the trip file and try again.");
        } finally { btn.disabled = false; }
      });
      row.append(input);
    }
    container.append(row,status);
  }
  window.atlasTransfer = {mount,merge};
})();

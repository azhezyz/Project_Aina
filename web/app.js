(() => {
  const $ = id => document.getElementById(id);
  const {t, lang} = window.atlasLocale;
  const { places, routes: initialRoutes } = window.atlasData;
  const presets = new Map(initialRoutes.map(route => [route.id, route]));
  const copySuffix = " · 副本";
  const translatedCopySuffix = t(copySuffix, " · Copy");
  const planning = window.atlasPlanning;
  const catalog = window.atlasSavedPlaces, byId = catalog.byId;
  const sheet = window.atlasSheet, map = window.atlasMap, panels = window.atlasPanels, windows = window.atlasWindows;
  const query = $("query"), body = $("sheet-body");
  const storeKey = "kyoto.walking.atlas.v1";
  let restored;
  try { restored = JSON.parse(window.atlasStorage.local.getItem(storeKey)); } catch { /* Storage is optional. */ }
  const staleCoordinates = catalog.restore(restored?.savedPlaces);
  const recoveredPlaces = catalog.recoverReferences(restored?.routes, restored?.pinnedIds);
  const validRoutes = Array.isArray(restored?.routes) &&
    restored.routes.every(r => r && typeof r.id === "string" && typeof r.name === "string" &&
      /^#[0-9a-f]{6}$/i.test(r.color) && Array.isArray(r.stops) && r.stops.every(s => byId.has(s)));
  const migrating = validRoutes && (restored.schemaVersion === 1 || restored.schemaVersion == null);
  const routes = (validRoutes ? restored.routes : initialRoutes).map(route => {
    const demo = presets.get(route.id);
    // Earlier versions didn't distinguish a generated title from a user's edit.
    const oldDefault = validRoutes && (restored.schemaVersion || 1) < 4 && !demo &&
      /^步行路线 [1-9]\d*(?: · 副本)*$/.test(route.name) ? route.name : undefined;
    // Only preset IDs with their original titles can migrate as preset names.
    // A version-five route without a name origin has an explicitly chosen title.
    const presetTitle = demo && (!validRoutes || ((restored.schemaVersion || 1) < 5 && route.name === demo.zh));
    return { ...route, stops: [...route.stops], color: migrating && demo ? demo.color : route.color,
      nameOrigin: route.nameOrigin || (presetTitle ? {preset:demo.id} : undefined),
      defaultName: typeof route.defaultName === "string" ? route.defaultName : oldDefault,
      status: route.status || (route.stops.length >= 2 ? "complete" : "draft") };
  });
  const ids = new Set(routes.map(r => r.id));
  const initialVisible = validRoutes && Array.isArray(restored.visibleIds)
    ? restored.visibleIds.filter(id => ids.has(id)) : routes.map(r => r.id);
  // Version one initially displayed just the eastern route. Expose the second demo once.
  if (migrating && ids.has("gion-walk") && initialVisible.includes("east-walk") && !initialVisible.includes("gion-walk")) initialVisible.push("gion-walk");
  const editingKey = "aina.editing-route";
  let draftId = null;
  try {
    const savedId = window.atlasStorage.session.getItem(editingKey);
    if (routes.some(r => r.id === savedId && r.status === "draft")) draftId = savedId;
  } catch { /* Per-tab storage is optional. */ }
  const state = {
    places, routes, activeRouteId: draftId ?? (ids.has(restored?.activeRouteId) ? restored.activeRouteId : routes[0]?.id ?? null),
    visibleIds: initialVisible, editingRouteId: draftId,
    journeys: planning.journeys(restored?.journeys,routes,byId),
    travelProgress: window.AinaProgress.clean(validRoutes && restored.travelProgress,routes),
    favorites: window.atlasFavorites.clean(restored?.favorites),
    pinnedIds: Array.isArray(restored?.pinnedIds) ? [...new Set(restored.pinnedIds.filter(id => byId.has(id)))].slice(0, 2) : [],
    view: "routes", selectedId: null, webBack: "place",
    appearance: window.atlasLayerPrefs.read(), basemap: map.getBasemapState(),
    streetView: "closed", streetViewMessage: "", capturingMap:false, captureMessage:""
  };
  window.AinaProgress.start(state,save);
  const palette = ["#3272a1", "#84619d", "#b25156", "#417943", "#087e83", "#c36138"];
  const editor = window.atlasEditor, favorites = window.atlasFavorites;
  let preview = null;
  const travel = window.AinaTravel;
  function mapState() {
    if (travel.active()) return travel.mapState(state);
    return preview ? {...state, routes:[preview], activeRouteId:preview.id, visibleIds:[preview.id], pinnedIds:[]} : state;
  }
  function endPreview() {
    if (!preview) return;
    preview = null;
    $("preview-exit").hidden = true;
    map.keepView();
    render();
  }
  function previewTrip(trip) {
    const route = trip.routes?.[0] || trip;
    if (!route.stops?.length) { notify(t("还没有可预览的站点","No stops to preview")); return; }
    for (const id of route.stops) {
      if (!byId.has(id) && id.startsWith("google:")) catalog.register({placeId:id.slice(7)});
    }
    preview = {...route, id:"preview-" + crypto.randomUUID(), color:route.color || "#087e83"};
    sheet.setLevel("closed");
    $("preview-exit").hidden = false;
    $("preview-exit").textContent = t("退出预览 · ","Exit preview · ") + route.name + " ×";
    render();
    for (const id of route.stops) { const p=byId.get(id); if (p?.dynamic) requestName(p); }
    map.focusRoute(preview);
  }
  let nameTarget = null, namedStop = null, pendingFocus = null, noticeTimer = 0, undoTimer = 0, expiryTimer = 0;
  const directNames = new Map(), visibleLabels = new Set();
  const mapTargets = new Set(), editorTargets = new Set();
  let nameWorkers = 0, observeFrame = 0;
  function placeForLabel(target) {
    const routeId = target.dataset.routeId || target.dataset.nameRouteId;
    if (!routeId) return byId.get(target.dataset.placeId || target.dataset.value);
    const route = state.routes.find(r => r.id === routeId);
    return route?.defaultName ? byId.get(route.stops[0]) : undefined;
  }
  function nextName() {
    for (const [p,retry] of directNames) {
      directNames.delete(p);
      if (catalog.needsLookup(p,retry)) return {p,retry};
    }
    for (const target of visibleLabels) {
      if (!target.isConnected) { visibleLabels.delete(target); continue; }
      const p = placeForLabel(target);
      if (!catalog.needsLookup(p)) continue;
      const r = target.getBoundingClientRect();
      const clip = editorTargets.has(target) ? body.getBoundingClientRect() : {left:0, top:0, right:innerWidth, bottom:innerHeight};
      if (r.width > 0 && r.height > 0 && r.right > clip.left && r.left < clip.right &&
          r.bottom > clip.top && r.top < clip.bottom) return {p};
    }
  }
  function runNames() {
    while (nameWorkers < 2) {
      const job = nextName();
      if (!job) return;
      nameWorkers++;
      catalog.resolveName(job.p,job.retry).finally(() => { nameWorkers--; runNames(); });
    }
  }
  function requestName(p,retry = false) {
    if (catalog.needsLookup(p,retry)) { directNames.set(p,retry); runNames(); }
  }
  function intersections(entries) {
    for (const {target,isIntersecting} of entries) {
      if (isIntersecting && (mapTargets.has(target) || editorTargets.has(target))) visibleLabels.add(target);
      else visibleLabels.delete(target);
    }
    runNames();
  }
  const visiblePins = new IntersectionObserver(intersections);
  const visibleStops = new IntersectionObserver(intersections, {root:body});
  function watchTargets(observer, tracked, elements) {
    const next = new Set(elements);
    for (const old of tracked) {
      if (!next.has(old)) { observer.unobserve(old); tracked.delete(old); visibleLabels.delete(old); }
    }
    for (const target of next) {
      if (!tracked.has(target)) { tracked.add(target); observer.observe(target); }
    }
  }
  function watchMapLabels() {
    const enabled = window.AINA_CONFIG?.googlePlaceNamesEnabled === true && map.getBasemapState() === "google";
    watchTargets(visiblePins, mapTargets, enabled ? document.querySelectorAll(".aina-map-place[data-place-id]:not([data-name-hidden]),.aina-map-route[data-route-id]") : []);
    runNames();
  }
  function watchPanelLabels() {
    let targets = [];
    if (sheet.getLevel() !== "closed") {
      if (state.view === "route") targets = body.querySelectorAll('.ap-stop-place[data-action="place"]');
      if (state.view === "routes") targets = body.querySelectorAll('.ap-view-routes [data-name-route-id]');
    }
    watchTargets(visibleStops, editorTargets, targets);
  }

  function fixedTitle(route, localize) {
    const origin = route.nameOrigin;
    if (!origin) return route.name;
    const preset = presets.get(origin.preset);
    const base = (localize ? preset?.name : preset?.zh) ?? origin.text ?? route.name;
    // A valid saved copy has at least one character of suffix per copy.
    const depth = Number.isSafeInteger(origin.copies) && origin.copies > 0 && origin.copies <= route.name.length ? origin.copies : 0;
    return base + (localize ? translatedCopySuffix : copySuffix).repeat(depth);
  }

  function snapshotTrip() {
    const {routes, activeRouteId, visibleIds, pinnedIds} = state;
    const journeys = state.journeys;
    const savedPlaces = catalog.snapshot(routes, [...pinnedIds,...state.favorites.map(f=>f.id),...journeys.flatMap(j=>j.unassigned)]);
    // Keep provider display names out of persisted route titles.
    const savedRoutes = routes.map(({minutes, km, zh, en, ...r}) => ({...r, name: r.defaultName || fixedTitle(r,false)}));
    return {schemaVersion:5, journeys, travelProgress:state.travelProgress, routes:savedRoutes, activeRouteId, visibleIds, pinnedIds, savedPlaces, favorites:state.favorites};
  }
  function syncData() {
    const trip = snapshotTrip();
    // Coordinates have a limited cache lifetime on each device.
    trip.savedPlaces = trip.savedPlaces.map(({placeId, number, label}) => ({placeId, number, label}));
    return JSON.parse(JSON.stringify({trip, preferences:state.appearance}));
  }
  function applyData({trip, preferences}) {
    editor.reset();
    catalog.restore(trip.savedPlaces);
    state.favorites = favorites.clean(trip.favorites);
    catalog.recoverReferences(trip.routes, trip.pinnedIds);
    state.routes = trip.routes.map(r => ({...r, stops:[...r.stops]}));
    state.journeys = planning.journeys(trip.journeys,state.routes,byId);
    state.travelProgress = window.AinaProgress.clean(trip.travelProgress,state.routes);
    state.visibleIds = [...trip.visibleIds];
    state.pinnedIds = [...trip.pinnedIds];
    if (!state.routes.some(r => r.id === state.editingRouteId)) {
      state.editingRouteId = null;
      if (state.view === "route") state.view = "routes";
    }
    state.activeRouteId = state.editingRouteId || trip.activeRouteId;
    if (preferences) {
      state.appearance = preferences;
      window.atlasLayerPrefs.save(preferences);
      map.setAppearance(preferences);
    }
    map.setState(mapState());
    state.routes.forEach(updateEstimate);
    save();
    render();
    locateVisibleStops();
    scheduleExpiry();
  }
  function locateVisibleStops() {
    if (map.getBasemapState() !== "google") return;
    for (const id of new Set(state.routes.filter(r => state.visibleIds.includes(r.id)).flatMap(r => r.stops))) {
      const place = byId.get(id);
      if (place?.dynamic && !Number.isFinite(place.lat)) requestName(place);
    }
  }
  function save() {
    state.travelProgress = window.AinaProgress.clean(state.travelProgress,state.routes);
    try {
      const id = state.editingRouteId;
      if (id) window.atlasStorage.session.setItem(editingKey, id);
      else window.atlasStorage.session.removeItem(editingKey);
    } catch { /* Local route persistence is independent of tab storage. */ }
    try {
      window.atlasStorage.local.setItem(storeKey, JSON.stringify(snapshotTrip()));
    } catch { notify(t("当前浏览器无法保存，行程仍可在本页使用","Your browser could not save this trip. You can still use it in this tab.")); }
    window.atlasSync.changed();
  }
  function notify(message) {
    const notice = $("notice");
    notice.textContent = message;
    notice.classList.add("visible");
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => notice.classList.remove("visible"), 2100);
  }
  function updateEstimate(r) {
    const meters = r.stops.length < 2 ? 0 : map.getRouteMeters(r);
    if (!Number.isFinite(meters)) { r.km = r.minutes = null; return; }
    r.km = Math.round(meters / 100) / 10;
    r.minutes = window.atlasGoogleWalking?.minutes(r) ?? (meters > 0 ? Math.max(1, Math.round(meters / 67)) : 0);
  }
  function render() {
    for (const r of state.routes) {
      if (!r.defaultName) { r.name = fixedTitle(r,true); continue; }
      const first = byId.get(r.stops[0]);
      const title = first?.dynamic ? first.label || first.providerName : first?.name;
      const template = r.defaultName.split(copySuffix);
      const numberedTitle = template[0].replace(/^步行路线 /, t("步行路线 ", "Walking Route "));
      r.name = (title ? title + t(" · 步行路线"," · Walking Route") : numberedTitle) + translatedCopySuffix.repeat(template.length - 1);
    }
    map.setState(mapState());
    $("atlas").classList.toggle("ae-editing",state.view==="route" && !travel.active());
    if (travel.active()) travel.refresh();
    windows.refresh(state);
    updateEditingChip();
    if (state.view === "name") renderName();
    else panels.render(body, state, act);
    watchPanelLabels();
    cancelAnimationFrame(observeFrame);
    observeFrame = requestAnimationFrame(watchMapLabels);
    window.atlasGoogleWalking?.sync(mapState());
  }
  function updateEditingChip() {
    const chip = $("editing-chip");
    const route = state.routes.find(r => r.id === state.editingRouteId);
    chip.hidden = !!preview || !route || (state.view === "route" && sheet.getLevel() !== "closed");
    if (!route || chip.hidden) return;
    chip.style.setProperty("--route-color", route.color);
    chip.querySelector("strong").textContent = route.name;
    const n = route.stops.length;
    chip.querySelector("small").textContent = n + t(" 站", n === 1 ? " stop" : " stops");
  }
  function setView(view, level = "half") {
    if (state.view === "layers" && view !== "layers" && state.streetView === "loading") map.closeStreetView();
    if (state.view !== view) body.scrollTop = 0;
    state.view = view;
    render();
    sheet.setLevel(level);
    updateEditingChip();
  }

  // Loading another language restarts the Google SDK. Hand off the current
  // workspace only for that navigation, separate from the saved itinerary.
  const handoffKey = "aina.language-workspace";
  window.addEventListener("aina-language-changing", event => {
    const nextLang = event.detail?.lang;
    if (!["en","zh-CN"].includes(nextLang) || nextLang === lang) return;
    const {view,selectedId,editingRouteId,webBack} = state;
    const handoff = {nextLang, time:Date.now(), view, query:query.value, selectedId, editingRouteId, webBack,
      nameTarget, namedStop, nameDraft:body.querySelector('.name-form input')?.value,
      level:sheet.getLevel(), windows:windows.snapshot()};
    try { window.atlasStorage.session.setItem(handoffKey, JSON.stringify(handoff)); } catch { /* Optional per-tab state. */ }
  });
  function restoreWorkspace() {
    let handoff;
    try {
      handoff = JSON.parse(window.atlasStorage.session.getItem(handoffKey));
      window.atlasStorage.session.removeItem(handoffKey);
    } catch { return; }
    if (handoff?.nextLang !== lang || !Number.isFinite(handoff.time) || Date.now() - handoff.time > 120000) return;
    const openWindows = Array.isArray(handoff.windows) ? handoff.windows : [];
    // A Google place that was only open in a window need not be in the saved trip.
    for (const id of [handoff.selectedId, ...openWindows.map(w => w.id)]) {
      if (typeof id === "string" && id.startsWith("google:") && !byId.has(id)) catalog.register({placeId:id.slice(7)});
    }
    if (ids.has(handoff.editingRouteId)) state.activeRouteId = state.editingRouteId = handoff.editingRouteId;
    if (byId.has(handoff.selectedId)) state.selectedId = handoff.selectedId;
    nameTarget = ids.has(handoff.nameTarget) ? handoff.nameTarget : null;
    namedStop = byId.has(handoff.namedStop) ? handoff.namedStop : null;
    const allowed = {routes:true, layers:true, compare:true, place:state.selectedId,
      route:state.editingRouteId, name:nameTarget || namedStop, web:byId.get(state.selectedId)?.url};
    state.view = Object.hasOwn(allowed,handoff.view) && allowed[handoff.view] ? handoff.view : "routes";
    if (handoff.view === "web" && state.view !== "web" && state.selectedId) state.view = "place";
    state.webBack = handoff.webBack === "compare" ? "compare" : "place";
    if (typeof handoff.query === "string") query.value = handoff.query.slice(0,query.maxLength);
    sheet.setLevel(handoff.view === "search" ? "closed" : handoff.level);
    render();
    const field = body.querySelector('.name-form input');
    if (field && typeof handoff.nameDraft === "string") field.value = handoff.nameDraft;
    windows.restore(openWindows);
    if (state.editingRouteId) map.focusRoute?.(state.editingRouteId);
  }
  function openPlace(id, focus = false) {
    const place = byId.get(id);
    if (!place) return;
    pendingFocus = focus && !Number.isFinite(place.lat) ? id : null;
    state.selectedId = id;
    if (windows.isDesktop()) {
      map.setState(mapState());
      windows.open(id);
    } else setView("place");
    if (focus && Number.isFinite(place.lat)) map.focusPlace(place);
    if (place.detailLoaded) requestName(place, true);
  }
  function refreshPlaceRoutes(place) {
    map.setState(mapState());
    const affected = state.routes.filter(r => r.stops.includes(place.id));
    affected.forEach(updateEstimate);
    if (affected.length || state.pinnedIds.includes(place.id) || state.journeys.some(j=>j.unassigned.includes(place.id))) save();
  }
  function googlePlace(data, fromPlaces = false) {
    const place = catalog.register(data, {fromPlaces});
    if (!place) return;
    if (place.dynamic) refreshPlaceRoutes(place);
    openPlace(place.id, fromPlaces);
    scheduleExpiry();
  }
  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const expired = catalog.expire();
    if (expired.length) {
      map.setState(mapState());
      state.routes.filter(r => r.stops.some(id => expired.includes(id))).forEach(updateEstimate);
      save(); render();
    }
    let next = Infinity;
    for (const place of places) {
      if (place.locatedAt) next = Math.min(next, place.locatedAt + catalog.coordinateLifetime);
    }
    if (Number.isFinite(next)) expiryTimer = setTimeout(scheduleExpiry, Math.min(2147483647, Math.max(1, next - Date.now())));
  }
  function activateRoute(id) {
    state.activeRouteId = state.editingRouteId = id;
    showRoute(id);
  }
  function openRoute(id) {
    const route = state.routes.find(r => r.id === id);
    if (!route) return;
    activateRoute(id);
    state.selectedId = null;
    save(); setView("route");
    map.focusRoute?.(route);
    const first = byId.get(route.stops[0]);
    if (first && !Number.isFinite(first.lat)) requestName(first);
  }
  function showRoute(id) {
    if (!state.visibleIds.includes(id)) state.visibleIds.push(id);
  }
  function dismissDelete() {
    clearTimeout(undoTimer);
    $("delete-feedback").hidden = true;
  }
  function deleteRoute(route) {
    const index = state.routes.indexOf(route);
    if (index < 0) return;
    editor.checkpoint();
    state.routes.splice(index, 1);
    for (const j of state.journeys) j.days = j.days.filter(id=>id!==route.id);
    state.visibleIds = state.visibleIds.filter(id => id !== route.id);
    if (state.activeRouteId === route.id) {
      state.activeRouteId = state.visibleIds[0] ?? state.routes[0]?.id ?? null;
    }
    if (state.editingRouteId === route.id) state.editingRouteId = null;
    if (nameTarget === route.id) nameTarget = null;
    if (state.view === "route" || state.view === "name") {
      state.view = "routes";
      body.scrollTop = 0;
    }
    save(); render();
    $("deleted-name").textContent = t("已删除「"+route.name+"」","Deleted “"+route.name+"”");
    $("delete-feedback").hidden = false;
    undoTimer = setTimeout(dismissDelete,8000);
  }
  function createDraft() {
    let n = 1;
    while (state.routes.some(r => (r.defaultName || r.name) === "步行路线 " + n || r.name === t("步行路线 ", "Walking Route ") + n)) n++;
    const defaultName = "步行路线 " + n;
    const route = { id: crypto.randomUUID(), name: defaultName, defaultName,
      color: palette[(state.routes.length - initialRoutes.length + palette.length) % palette.length],
      stops: [], minutes: 0, km: 0, status: "draft" };
    state.routes.unshift(route);
    return route;
  }
  function leaveEditor(complete) {
    const route = state.routes.find(r => r.id === state.editingRouteId);
    if (!route || (complete && route.stops.length < 2)) return;
    if (complete) { editor.checkpoint(); route.status = "complete"; }
    state.editingRouteId = null;
    state.selectedId = null;
    save();
    sheet.setLevel("closed");
    render();
    if (complete && state.visibleIds.includes(route.id)) map.focusRoute?.(route);
    notify(complete ? t("路线已完成，可点地图上的路线继续编辑", "Route complete. Select it on the map to edit it again.")
      : t("已退出规划，进度已保存", "Your route has been saved."));
  }
  function renderName() {
    const route = state.routes.find(r => r.id === nameTarget);
    const place = byId.get(namedStop);
    if (body.querySelector(".name-form")?.dataset.target === (place?.id || route?.id)) return;
    body.innerHTML = '<form class="name-form"><h2></h2><label><span></span><input name="routeName" maxlength="45" autocomplete="off"></label><div><button type="button">' +
      t("取消","Cancel") + '</button><button type="submit">' + t("保存","Save") + '</button></div></form>';
    const form = body.firstElementChild;
    form.dataset.target = place?.id || route?.id || "";
    form.querySelector("h2").textContent = place ? t("为地点设置备注名","Set a place nickname") : t("重命名路线","Rename route");
    form.querySelector("label span").textContent = place ? t("地点备注名","Place nickname") : t("路线名称","Route name");
    const field = form.elements.routeName;
    field.required = !place;
    field.value = place ? place.label || "" : route?.defaultName ? "" : route?.name || "";
    field.placeholder = place?.name || route?.name || "";
    form.querySelector('[type="button"]').onclick = () => setView(route || place ? "route" : "routes");
    form.onsubmit = event => {
      event.preventDefault();
      const name = field.value.trim();
      if (place) catalog.label(place, name);
      else if (!name) { field.focus(); return; }
      else if (route) {
        editor.checkpoint();
        route.name = name;
        delete route.defaultName;
        delete route.nameOrigin;
      }
      save(); setView("route"); notify(t("已保存名称","Name saved"));
    };
    if (matchMedia("(pointer:fine)").matches) requestAnimationFrame(() => field.focus());
  }
  function updateAppearance(prefs) {
    if (state.streetView === "loading") map.closeStreetView();
    state.appearance = prefs;
    state.streetViewMessage = "";
    map.setAppearance(prefs);
    window.atlasSync.changed();
    if (!window.atlasLayerPrefs.save(prefs)) {
      notify(t("当前浏览器无法保存图层设置，本页仍可使用。","Layer settings will last for this page session."));
    }
    render();
  }
  async function toggleStreetView() {
    if (state.streetView !== "closed") { map.closeStreetView(); return; }
    state.streetViewMessage = "";
    const result = await map.openStreetView();
    if (state.view !== "layers" || result === "open" || result === "cancelled") return;
    const messages = {
      unavailable: t("地图中心附近没有街景。移动地图后再试。","No Street View imagery near the map center. Move the map and try again."),
      offline: t("连接 Google 地图后即可查看街景。","Connect Google Maps to use Street View."),
      error: t("街景暂时无法加载，请稍后重试。","Street View could not load. Please try again.")
    };
    state.streetViewMessage = messages[result] || messages.error;
    render();
  }
  async function captureViewport() {
    if (window.atlasStorage.cloud || state.capturingMap || state.basemap !== "google" || state.appearance.type !== "roadmap" || state.streetView !== "closed") return;
    state.capturingMap = true; state.captureMessage = "";
    render();
    try {
      await window.atlasGoogleArt.downloadViewport(state.appearance.labels);
      state.captureMessage = t("Google 地图截图已发送到浏览器下载。", "The Google screenshot is ready in your browser downloads.");
    } catch (error) {
      state.captureMessage = error.message || t("未能截取地图，请重试。", "Map capture failed. Try again.");
    } finally {
      state.capturingMap = false;
      if (state.view === "layers") render();
    }
  }
  function act(type, value, extra) {
    if (preview && !["close","place","website","back","pin","compare","favorite"].includes(type)) endPreview();
    const route = state.routes.find(r => r.id === value);
    switch (type) {
      case "undo": editor.restore(); break;
      case "redo": editor.restore(true); break;
      case "favorite": favorites.edit(value); break;
      case "favorites": favorites.open(); break;
      case "journeys": window.atlasJourneys.open(value); break;
      case "install": window.AinaInstall.open(); break;
      case "travel": travel.open(value,{state,render,requestName,notify}); break;
      case "timeline": planRoute(value,false); break;
      case "optimize": planRoute(value,true); break;
      case "share": window.atlasShare.open(value); break;
      case "memories": window.atlasMemories.open(value); break;
      case "sync": window.atlasSync.open(); break;
      case "googleSettings": window.atlasPlaceCard.settings(); break;
      case "layers":
        state.streetViewMessage = ""; state.captureMessage = "";
        setView("layers", sheet.getLevel() === "full" ? "full" : "half");
        break;
      case "mapType":
        if (window.atlasLayerPrefs.types.includes(value) && (value === "roadmap" || state.basemap === "google")) {
          if (state.streetView === "open") map.closeStreetView();
          state.captureMessage = ""; updateAppearance({...state.appearance, type:value});
        }
        break;
      case "mapLabel":
        if (Object.hasOwn(state.appearance.labels, value)) {
          const labels = state.appearance.labels;
          updateAppearance({...state.appearance, labels:{...labels, [value]:!labels[value]}});
        }
        break;
      case "streetView": void toggleStreetView(); break;
      case "captureViewport": void captureViewport(); break;
      case "place": openPlace(value, byId.get(value)?.dynamic); break;
      case "route": openRoute(value); break;
      case "artMap": if (route) window.atlasArtMap.open(route,state.routes); break;
      case "routes": state.selectedId = null; setView("routes"); break;
      case "pin": {
        if (!byId.has(value)) break;
        if (state.pinnedIds.includes(value)) state.pinnedIds = state.pinnedIds.filter(id => id !== value);
        else if (state.pinnedIds.length < 2) state.pinnedIds.push(value);
        else { notify(t("已固定两个地点，请先移除其中一个","Two places are pinned. Unpin one to compare another.")); break; }
        save();
        if (state.pinnedIds.length === 2) {
          clearTimeout(noticeTimer); $("notice").classList.remove("visible");
          state.selectedId = null; setView("compare");
        }
        else {
          if (state.view === "compare" && !state.pinnedIds.length) setView("routes");
          else render();
          if (state.pinnedIds.includes(value)) notify(t("已固定 A，再点一个地点进行比较","Pinned as A. Pick a second place to compare."));
        }
        break;
      }
      case "compare": state.selectedId = null; setView("compare"); break;
      case "toggle":
        if (!route) break;
        state.visibleIds = state.visibleIds.includes(value) ? state.visibleIds.filter(id => id !== value) : [...state.visibleIds,value];
        save(); render();
        if (state.visibleIds.includes(value)) { locateVisibleStops(); map.focusRoute?.(route); }
        break;
      case "selectRoute":
        if (route) openRoute(value);
        break;
      case "deleteRoute": if (route) deleteRoute(route); break;
      case "duplicate": {
        if (!route) break;
        editor.checkpoint();
        const id = crypto.randomUUID();
        const origin = route.nameOrigin || {text:route.name};
        const copy = { ...structuredClone(route), id, name: route.name + translatedCopySuffix, stops: [...route.stops], status: "draft",
          nameOrigin: route.defaultName ? undefined : {...origin, copies:(origin.copies || 0) + 1},
          defaultName: route.defaultName ? route.defaultName + copySuffix : undefined,
          color: palette[(state.routes.length - initialRoutes.length + palette.length) % palette.length] };
        state.routes.unshift(copy); showRoute(id); openRoute(id); notify(t("路线副本已保存","Route copy saved")); break;
      }
      case "newRoute": editor.checkpoint(); openRoute(createDraft().id); break;
      case "rename": if (route) { namedStop = null; nameTarget = route.id; setView("name"); } break;
      case "labelStop": if (byId.get(value)?.dynamic) { nameTarget = null; namedStop = value; setView("name"); } break;
      case "retryWalking": if (route) window.atlasGoogleWalking?.retry(route, state); break;
      case "findStop": query.focus(); break;
      case "exitPlanning": leaveEditor(false); break;
      case "finishPlanning": leaveEditor(true); break;
      case "website":
        if (!byId.get(value)?.url) break;
        state.webBack = state.view === "compare" ? "compare" : "place";
        state.selectedId = value; setView("web"); break;
      case "back":
        if (state.view === "web") setView(state.webBack);
        else setView("routes");
        break;
      case "add": {
        const place = byId.get(value);
        if (!place) break;
        // Resolve the target on click, even for cards opened before the draft existed.
        let editing = state.routes.find(r => r.id === state.editingRouteId);
        if (!editing && state.editingRouteId != null) { notify(t("请重新选择要编辑的路线", "Choose a route to edit again")); break; }
        if (editing?.stops.includes(value)) { notify(t("这个地点已经在当前路线中","This place is already on your route")); break; }
        editor.checkpoint();
        editing ??= createDraft();
        const slot = Number.isInteger(extra) ? Math.min(editing.stops.length,Math.max(0,extra)) : editing.stops.length;
        editing.stops.splice(slot,0,value);
        editing.status = "draft";
        activateRoute(editing.id);
        pendingFocus = null;
        map.keepView();
        updateEstimate(editing);
        save();
        render();
        const n = slot+1;
        notify(t(place.name + " · 已加入第 " + n + " 站", place.name + " · Added as stop " + n));
        break;
      }
      case "removeStop": case "moveUp": case "moveDown": {
        if (!route || route.id !== state.editingRouteId) break;
        const i = Number(extra);
        if (!Number.isInteger(i) || i < 0 || i >= route.stops.length) break;
        if (type === "removeStop") { editor.checkpoint(); route.stops.splice(i, 1); }
        else {
          const to = i + (type === "moveUp" ? -1 : 1);
          if (to < 0 || to >= route.stops.length) break;
          editor.checkpoint();
          [route.stops[i],route.stops[to]] = [route.stops[to],route.stops[i]];
        }
        route.status = "draft"; commitEdit(); break;
      }
      case "close": sheet.setLevel("closed"); query.blur(); break;
      case "resetView": map.resetView(); break;
    }
  }

  function planRoute(id,optimize) {
    const route=state.routes.find(r=>r.id===id);
    if(!route)return;
    const stops=route.stops.slice();
    for (const stop of stops) {
      const place=byId.get(stop);
      if (place?.dynamic && !Number.isFinite(place.lat)) requestName(place);
    }
    const date=planning.dayFor(state.journeys,id)?.date || "";
    const tool=optimize ? window.atlasOptimizer : window.atlasTimeline;
    tool.open(route,{date,notify,apply:value=>{
      if (!state.routes.includes(route) || JSON.stringify(stops)!==JSON.stringify(route.stops)) {
        notify(t("路线已变化，请重新打开","Route changed. Reopen the planner.")); return false;
      }
      if(optimize) {
        if (!Array.isArray(value) || JSON.stringify([...value].sort())!==JSON.stringify([...stops].sort()))return false;
        if (value.every((s,i)=>s===stops[i]))return true;
        editor.checkpoint();
        route.stops=[...value]; route.status="draft";
      } else {
        const schedule=planning.schedule(value,stops);
        if (!schedule)return false;
        editor.checkpoint();
        route.schedule=schedule;
      }
      commitEdit();
      window.atlasJourneys.refresh();
      return true;
    }});
  }
  function commitEdit() {
    if (!state.editingRouteId && state.view==="route") state.view="routes";
    map.keepView();
    for (const r of state.routes) {
      if (r.schedule) r.schedule=planning.schedule(r.schedule,r.stops);
      updateEstimate(r);
    }
    save(); render();
  }
  editor.start({state,body,commit:commitEdit,dismiss:dismissDelete,notify,
    name:id=>byId.get(id)?.name || "",add:(id,slot)=>act("add",id,slot),
    preview:()=>!!preview,highlight:id=>map.setState({...mapState(),selectedId:id || state.selectedId})});
  favorites.start({list:()=>state.favorites,place:id=>openPlace(id,true),add:id=>act("add",id),
    has:id=>state.routes.find(r=>r.id===state.editingRouteId)?.stops.includes(id),
    change:items=>{state.favorites=items;save();render();}});
  $("preview-exit").onclick=endPreview;
  windows.mount({ container: $("place-windows"), byId, actions: act });
  $("map-source").addEventListener("click", () => window.atlasPlaceCard.settings());
  let streetViewPanelLevel = "closed";
  window.addEventListener("atlas:streetview-state", event => {
    const previous = state.streetView;
    state.streetView = event.detail.state;
    $("atlas").toggleAttribute("data-street-view", state.streetView === "open");
    if (state.streetView === "open" && previous !== "open") {
      streetViewPanelLevel = sheet.getLevel();
      sheet.setLevel("closed");
    } else if (previous === "open" && state.streetView === "closed" && streetViewPanelLevel !== "closed") {
      const level = streetViewPanelLevel;
      streetViewPanelLevel = "closed";
      setView("layers", level);
      body.querySelector('[data-action="streetView"]')?.focus({preventScroll:true});
      return;
    }
    render();
  });
  window.addEventListener("atlas:basemap-state", event => {
    state.basemap = event.detail.state;
    state.streetViewMessage = "";
    const labels = {offline:t("离线底图","Offline map"),loading:t("正在连接 Google 地图","Connecting to Google Maps"),
      google:t("Google 底图","Google Maps"),error:t("离线底图 · 查看连接状态","Offline map · Check connection")};
    $("map-source").textContent = labels[event.detail.state] || t("京都步行地图","Kyoto walking map");
    catalog.refreshNames();
    map.setState(mapState());
    state.routes.forEach(updateEstimate);
    if (event.detail.state === "google") {
      const active = state.routes.find(r => r.id === state.activeRouteId && state.visibleIds.includes(r.id));
      locateVisibleStops();
      // Restore the starting badge even when a previous location cache expired.
      const first = byId.get(active?.stops[0]);
      if (first && !Number.isFinite(first.lat)) requestName(first);
    }
    render();
  });
  window.addEventListener("aina-map-labels-changed", () => {
    cancelAnimationFrame(observeFrame);
    observeFrame = requestAnimationFrame(watchMapLabels);
  });
  window.addEventListener("aina-place-name-updated", event => {
    if (event.detail.locationChanged) {
      refreshPlaceRoutes(byId.get(event.detail.id));
      scheduleExpiry();
    }
    render();
  });
  window.addEventListener("aina-google-walking-updated", event => {
    map.setState(mapState());
    const changed = event.detail?.routeIds || state.visibleIds;
    state.routes.filter(r => changed.includes(r.id)).forEach(updateEstimate);
    render();
  });
  map.mount({ canvas: $("map"), places, routes: state.routes, onPlace: id => travel.active() ? travel.select(id) : openPlace(id),
    onGooglePlace: data => travel.active() ? travel.select("google:"+data.placeId) : googlePlace(data, false),
    onRoute: id => travel.active() ? map.focusRoute(id) : openRoute(id), onViewChange: () => {} });
  window.addEventListener("aina-google-configured", () => {
    map.setGoogleBasemap(window.atlasGoogle.isConfigured());
    render();
  });
  window.addEventListener("aina-google-detail-loaded", event => {
    const data = event.detail;
    const existing = byId.get("google:" + data.placeId);
    if (!existing) return;
    existing.detailLoaded = true;
    catalog.register(data, {fromWidget: true});
    if (data.website) existing.url = data.website;
    refreshPlaceRoutes(existing);
    if (pendingFocus === existing.id && state.selectedId === existing.id && Number.isFinite(existing.lat)) {
      map.focusPlace(existing);
      pendingFocus = null;
    }
    render();
    requestName(existing);
    scheduleExpiry();
  });
  map.setAppearance(state.appearance);
  map.setGoogleBasemap(window.atlasGoogle.isConfigured());
  if (map.getRouteMeters) state.routes.forEach(updateEstimate);
  sheet.mount({ sheet: $("sheet"), handle: $("sheet-handle"), body, onHeight: height => !travel.active() && map.setBottom(state.view==="route" && innerWidth>=960 ? 0 : height),
    onCloseWindows: () => {
      const count = windows.closeAll();
      if (count) notify(t("已关闭 " + count + " 个地点窗口","Closed " + count + (count === 1 ? " place window" : " place windows")));
    },
    onLevelChange: level => {
      if (level === "closed") {
        if (state.streetView === "loading") map.closeStreetView();
        if (state.streetView === "open") { updateEditingChip(); watchPanelLabels(); return; }
        state.view = "routes"; state.selectedId = null; render();
      } else { updateEditingChip(); watchPanelLabels(); }
    }
  });
  render();
  scheduleExpiry();
  restoreWorkspace();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) { scheduleExpiry(); window.atlasGoogleWalking?.sync(mapState()); }
  });
  if (staleCoordinates || recoveredPlaces || restored?.schemaVersion !== 5 || !validRoutes) save();
  const untouched = routes.length === initialRoutes.length && routes.every((r,i) =>
    r.id === initialRoutes[i].id && r.nameOrigin?.preset === r.id && r.status === "complete" &&
    JSON.stringify(r.stops) === JSON.stringify(initialRoutes[i].stops)) &&
    !Object.keys(state.travelProgress).length && !state.journeys.length && !routes.some(r=>r.schedule) && !state.favorites.length && !state.pinnedIds.length && state.visibleIds.length === routes.length &&
    JSON.stringify(state.appearance) === JSON.stringify(window.atlasLayerPrefs.defaults);
  window.atlasSync.start({read:syncData, apply:applyData, untouched,
    busy:() => editor.busy() || state.view === "name" || Boolean(document.querySelector("dialog[open]:not(#sync-dialog)"))});
  if (window.AINA_CONFIG?.cloudSyncEnabled) window.atlasShare.start({read:syncData,apply:applyData,preview:previewTrip,notify});
  window.atlasJourneys.start({
    read:()=>structuredClone({routes:state.routes,journeys:state.journeys,favorites:state.favorites,visibleIds:state.visibleIds}),
    commit:next=>{
      editor.checkpoint();
      state.routes=structuredClone(next.routes);
      state.journeys=planning.journeys(next.journeys,state.routes,byId);
      state.visibleIds=[...next.visibleIds];
      if(!state.routes.some(r=>r.id===state.activeRouteId)) state.activeRouteId=state.routes[0]?.id ?? null;
      if(!state.routes.some(r=>r.id===state.editingRouteId)) state.editingRouteId=null;
      commitEdit(); locateVisibleStops();
    },
    edit:openRoute,
    show:ids=>{
      const selected=ids.filter(id=>state.routes.some(r=>r.id===id));
      if(!selected.length)return;
      state.visibleIds=selected;
      if(!selected.includes(state.editingRouteId)) state.editingRouteId=null;
      state.activeRouteId=state.editingRouteId || selected[0];
      sheet.setLevel("closed"); save(); render(); locateVisibleStops();
      if(selected.length===1) map.focusRoute(selected[0]); else map.resetView();
    },
    timeline:id=>planRoute(id,false),optimize:id=>planRoute(id,true),notify
  });
  window.atlasMemories.start({routes:()=>state.routes,focus:id=>{
    const r=state.routes.find(r=>r.id===id); if (r) previewTrip(r);
  },art:id=>act("artMap",id),preview:previewTrip,notify});
  $("undo-delete").addEventListener("click", ()=>editor.restore());
  $("editing-chip").addEventListener("click", () => openRoute(state.editingRouteId));
  window.atlasSearchBox.mount({input:query, onPlace:data => googlePlace(data, true),
    onSettings:() => window.atlasPlaceCard.settings()});
  document.addEventListener("keydown", event => {
    if (event.target === query || event.isComposing || document.querySelector("dialog[open]")) return;
    if (travel.active()) {
      if (event.key === "Escape") travel.close();
      return;
    }
    if (state.streetView === "open") return;
    const editing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (event.key === "Escape" && preview) { endPreview(); return; }
    if (event.key === "/" && !editing) { event.preventDefault(); query.focus(); }
    if (event.key === "Escape" && (editing || sheet.getLevel() !== "closed")) { event.preventDefault(); query.blur(); sheet.setLevel("closed"); }
    if (event.target === $("map")) {
      if (event.key === "ArrowUp" || event.key === "Enter") { event.preventDefault(); setView("routes"); }
    }
  });
})();

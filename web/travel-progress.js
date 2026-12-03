(() => {
  "use strict";
  // Progress belongs to a private workspace, never to the route object sent to friends.
  const marked = status => status === "visited" || status === "skipped";
  const own = (obj,key) => obj && Object.hasOwn(obj,key) ? obj[key] : undefined;
  let state, save;

  function clean(data, routes) {
    const progress = Object.create(null);
    for (const route of routes) {
      const stops = own(data,route.id);
      if (!stops || typeof stops !== "object" || Array.isArray(stops)) continue;
      for (const id of route.stops) {
        const value = own(stops,id);
        if (marked(value)) (progress[route.id] ??= Object.create(null))[id] = value;
      }
    }
    return progress;
  }
  function get(routeId, placeId) {
    return own(own(state.travelProgress,routeId),placeId) || "";
  }
  function set(routeId, placeId, status) {
    if ((!marked(status) && status !== "") || !state.routes.find(r=>r.id===routeId)?.stops.includes(placeId)
        || get(routeId,placeId) === status) return false;
    const data = state.travelProgress;
    if (status) (data[routeId] ??= Object.create(null))[placeId] = status;
    else {
      delete data[routeId][placeId];
      if (!Object.keys(data[routeId]).length) delete data[routeId];
    }
    save();
    return true;
  }
  function reset(routeId) {
    if (!own(state.travelProgress,routeId)) return false;
    delete state.travelProgress[routeId];
    save();
    return true;
  }
  // Undoing a deletion brings the deleted marks back, without rolling back
  // later check-ins or resets on stops that remained in the itinerary.
  function restore(next) {
    const restored = clean(state.travelProgress,next.routes);
    const existing = new Map(state.routes.map(r=>[r.id,new Set(r.stops)]));
    for (const [rid,stops] of Object.entries(next.travelProgress)) {
      for (const [pid,status] of Object.entries(stops)) {
        if (!existing.get(rid)?.has(pid)) (restored[rid] ??= Object.create(null))[pid] = status;
      }
    }
    return restored;
  }
  // Only a same-account cloud conflict can contribute incoming check-ins.
  function merge(local, remote, mapped, routes) {
    const data = clean(local.travelProgress,local.routes);
    if (remote) {
      const other = clean(remote.travelProgress,remote.routes);
      for (const [rid,stops] of Object.entries(other)) {
        const id = mapped.get(rid);
        if (!id) continue;
        const mine = data[id] ??= Object.create(null);
        for (const [pid,status] of Object.entries(stops)) mine[pid] ??= status;
      }
    }
    return clean(data,routes);
  }
  function start(model, persist) { state = model; save = persist; }
  window.AinaProgress = {start,clean,get,set,reset,restore,merge};
})();

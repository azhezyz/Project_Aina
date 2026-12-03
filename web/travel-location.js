/* One foreground watch for the travel panel. Fixes never enter saved places or trip state. */
(() => {
  "use strict";
  const expiry = 60000;
  let notify = null, watchId = null, generation = 0, timer = null, fix = null;

  function publish(status, point = null) {
    clearTimeout(timer);
    fix = point;
    window.atlasMap?.setUserPosition(point);
    notify?.({status, ...point});
  }

  function cancel() {
    generation++;
    clearTimeout(timer);
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }

  function stop() {
    cancel();
    notify = null;
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", pause);
    window.removeEventListener("pageshow", resume);
    if (fix) publish("off");
  }

  function end(status) {
    const callback = notify;
    stop();
    callback?.({status});
  }

  function pause() {
    cancel();
    publish("paused");
  }

  function resume() {
    if (!notify || document.hidden || watchId !== null) return;
    const token = ++generation;
    function update({coords, timestamp}) {
      if (token !== generation) return;
      const {latitude:lat, longitude:lng, accuracy} = coords;
      if (!Number.isFinite(lat) || Math.abs(lat)>90 || !Number.isFinite(lng) ||
          Math.abs(lng)>180 || !Number.isFinite(accuracy) || accuracy<0)
        return publish("unavailable");
      const age = Math.max(0, Date.now() - timestamp);
      if (!Number.isFinite(age) || age >= expiry) return publish("stale");
      publish("live", {lat,lng,accuracy});
      if (token !== generation) return;
      timer = setTimeout(() => {
        if (token !== generation) return;
        // Stationary phones may stop producing updates. Replace the old watch.
        cancel();
        publish("stale");
        resume();
      }, expiry - age);
    }
    function error({code}) {
      if (token !== generation) return;
      if (code === 1) end("denied");
      else publish(code === 3 ? "timeout" : "unavailable");
    }
    publish("locating");
    if (token !== generation) return;
    try {
      watchId = navigator.geolocation.watchPosition(update, error, {
        enableHighAccuracy:true, maximumAge:5000, timeout:15000
      });
    } catch (e) {
      end(e.name === "SecurityError" ? "denied" : "unsupported");
    }
  }

  function visibility() { document.hidden ? pause() : resume(); }

  function start(callback) {
    stop();
    notify = callback;
    if (!window.isSecureContext || !navigator.geolocation) return end("unsupported");
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", resume);
    visibility();
  }

  window.AinaLocation = {
    start, stop,
    center() { return Boolean(fix && window.atlasMap?.centerUserPosition()); }
  };
})();

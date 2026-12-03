// Both integrations wait for an authenticated Google basemap.
window.AINA_CONFIG = {
  googlePlaceNamesEnabled: true,
  googleWalkingRoutesEnabled: true,
  ...window.AINA_CONFIG
};

(() => {
  const scope = window.AINA_CONFIG.cloudUserScope;
  const local = location.protocol === "file:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const cloud = !local || scope !== undefined;
  const scoped = typeof scope === "string" && scope.trim().length > 0;
  // Never read or write unscoped data if the hosted configuration failed to load.
  function storage(type) {
    function key(name) {
      if (!cloud) return name;
      if (!scoped) throw new Error("Missing account configuration");
      return JSON.stringify(["aina", scope, name]);
    }
    return {
      getItem: name => window[type].getItem(key(name)),
      setItem: (name, value) => window[type].setItem(key(name), value),
      removeItem: name => window[type].removeItem(key(name))
    };
  }
  window.atlasStorage = {cloud, local: storage("localStorage"), session: storage("sessionStorage")};
  if (cloud) {
    window.addEventListener("pageshow", event => {
      if (event.persisted) location.reload();
    });
  }
})();

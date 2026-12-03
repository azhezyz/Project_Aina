(() => {
  "use strict";
  const {t, lang} = window.atlasLocale;
  const config = window.AINA_CONFIG || {};
  const roles = {
    viewer: t("仅查看", "View only"),
    copy: t("允许复制", "Can copy"),
    editor: t("协作编辑", "Can edit stops")
  };
  const closeLabel = t("关闭", "Close");
  let model, dialog, status, content, heading, busy = false, dirty = false;

  function element(parent, tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
  }
  function button(parent, label, action, cls) {
    const node = element(parent, "button", label, cls);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  }
  function selectRole(parent, value) {
    const node = element(parent, "select");
    node.setAttribute("aria-label", t("共享权限", "Permission"));
    for (const [id, label] of Object.entries(roles)) element(node, "option", label).value = id;
    node.value = value;
    return node;
  }
  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle("as-error", error);
  }
  function reset(title) {
    dirty = false;
    heading.textContent = title;
    content.replaceChildren();
    dialog.scrollTop = 0;
    message("");
  }
  function discard() {
    return !busy && (!dirty || confirm(t("放弃未保存的站点修改？", "Discard unsaved stop changes?")));
  }
  async function run(action) {
    if (busy) return;
    busy = content.inert = true;
    message(t("正在处理…", "Working…"));
    try {
      await action();
    } catch (err) {
      message(err.shareMessage || t("暂时无法连接共享服务，请重试。", "Could not reach sharing. Please try again."), true);
    } finally {
      busy = content.inert = false;
    }
  }
  function fail(text) {
    throw Object.assign(new Error(), {shareMessage:text});
  }
  async function api(id, body) {
    const response = await fetch("/api/shares" + (id ? "/" + encodeURIComponent(id) : ""), {
      method:body ? "POST" : "GET", cache:"no-store", redirect:"error",
      headers:{"X-Aina-Scope":config.cloudUserScope, ...(body ? {"Content-Type":"application/json"} : {})},
      body:body ? JSON.stringify(body) : undefined
    });
    const result = await response.json().catch(() => null);
    if (response.ok && result) return result;
    if (response.status === 422) fail(t("请填写另一位已有网站访问权限的好友邮箱。", "Enter another person's email with access to Aina."));
    if (result?.error === "already_shared") fail(t("已共享给这位好友，可在下方调整权限。", "Already shared. Change permission below."));
    if (result?.error === "sync_first") fail(t("路线尚未同步，请在「我的数据」中核对后再试。", "Check sync in My data before sharing."));
    if (response.status === 409) fail(t("云端内容或权限已更新。请重新打开共享路线再操作。", "The route or permission changed. Reopen the shared route and try again."));
    if ([403,404].includes(response.status)) fail(t("共享已失效或账号已变更，请重新打开页面。", "Access changed or sharing ended. Reload the page."));
    if (response.status === 413) fail(t("路线数据过大，请减少站点。", "The route is too large. Remove some stops."));
    if (response.status === 400) fail(t("请检查是否有无效或重复的站点。", "Check for invalid or duplicate stops."));
    throw new Error();
  }
  function manage(grant, showName) {
    const card = element(content, "section", null, "as-row");
    const info = element(card, "div");
    if (showName) element(info, "strong", grant.name || t("路线已删除", "Deleted route"));
    element(info, "span", grant.recipient);
    const permission = selectRole(card, grant.role);
    permission.disabled = !grant.name;
    permission.onchange = () => run(async () => {
      try {
        const next = await api(grant.id, {action:"role", revision:grant.revision, role:permission.value});
        Object.assign(grant, next);
        message(t("权限已更新", "Permission updated"));
      } finally { permission.value = grant.role; }
    });
    button(card, t("撤销", "Revoke"), () => run(async () => {
      await api(grant.id, {action:"revoke", revision:grant.revision});
      card.remove();
      message(t("已撤销访问权限，已保存的副本仍由好友保留。", "Access revoked. Previously saved copies remain with the recipient."));
    }), "as-danger");
  }
  async function list(routeId) {
    const route = routeId && model.read().trip.routes.find(r => r.id === routeId);
    if (routeId && !route) fail(t("找不到这条路线", "Route not found"));
    reset(route ? t("共享路线", "Share route") : t("好友共享", "Shared routes"));
    message(t("正在读取…", "Loading…"));
    const {incoming, outgoing} = await api();
    message("");
    if (route) {
      element(content, "h3", route.name);
      element(content, "p", t("好友可看到这条路线和后续更新。私人备注、收藏和照片仅自己可见。",
        "Friends see this route and future updates. Personal notes, favorites and photos stay private."));
      const form = element(content, "form", null, "as-invite");
      const email = element(form, "input");
      email.type = "email";
      email.required = true;
      email.maxLength = 320;
      email.placeholder = t("已获 Aina 访问权限的邮箱", "Email with Aina access");
      email.setAttribute("aria-label", t("好友邮箱", "Friend's email"));
      const permission = selectRole(form, "viewer");
      const submit = element(form, "button", t("共享", "Share"), "as-primary");
      submit.type = "submit";
      const hint = element(content, "p");
      permission.onchange = () => {
        hint.textContent = {
          viewer:t("好友可在共享收件箱查看地图和站序。", "Friends can view the map and stop order in their inbox."),
          copy:t("好友可保存独立副本。撤销共享后，副本仍会保留。", "Friends can save independent copies that remain after revocation."),
          editor:t("好友可增删和移动站点。保存后会更新你的原路线。", "Friends can add, remove and reorder stops on your original route.")
        }[permission.value];
      };
      permission.onchange();
      form.onsubmit = event => {
        event.preventDefault();
        const recipient = email.value.trim(), role = permission.value;
        run(async () => {
          if (await window.atlasSync.flush() === false) fail(t("请先在「我的数据」完成同步。", "Complete sync in My data first."));
          await api(null, {routeId, name:route.name, stops:route.stops, role, email:recipient});
          await list(routeId);
          message(t("已放入好友的共享收件箱。", "Shared in your friend's inbox."));
        });
      };
    } else {
      element(content, "h3", t("收到的路线", "Shared with me"));
      if (!incoming.length) element(content, "p", t("暂时没有好友共享的路线。", "No shared routes yet."));
      for (const item of incoming) {
        const row = element(content, "section", null, "as-row");
        const info = element(row, "div");
        element(info, "strong", item.name);
        element(info, "span", roles[item.role] + " · " + item.count + t(" 站", " stops"));
        button(row, t("打开", "Open"), () => run(() => detail(item.id)), "as-primary");
      }
    }
    const grants = route ? outgoing.filter(item => item.routeId === routeId) : outgoing;
    if (grants.length) element(content, "h3", t("已共享给", "Shared by me"));
    grants.forEach(item => manage(item, !route));
    if (!route) button(content, t("刷新收件箱", "Refresh inbox"), () => run(() => list()), "as-refresh");
  }
  function saveCopy(trip) {
    const data = model.read(), mine = data.trip;
    const route = {...trip.routes[0], id:crypto.randomUUID(), status:"draft"};
    route.name += t(" · 副本", " · Copy");
    mine.routes.unshift(route);
    mine.visibleIds.push(route.id);
    mine.activeRouteId = route.id;
    for (const place of trip.savedPlaces) {
      if (!mine.savedPlaces.some(p => p.placeId === place.placeId)) mine.savedPlaces.push(place);
    }
    model.apply(data);
    dialog.close();
    model.notify(t("已保存到我的路线", "Copy saved to My routes"));
  }
  function addPicker(parent, stops, redraw) {
    const select = element(parent, "select");
    select.setAttribute("aria-label", t("选择要加入的地点", "Choose a place to add"));
    element(select, "option", t("选择地图上的地点…", "Choose a place on your map…")).value = "";
    for (const p of window.atlasData.places) {
      if (!stops.includes(p.id)) element(select, "option", p.name).value = p.id;
    }
    select.onchange = () => {
      if (!select.value || stops.includes(select.value)) return;
      stops.push(select.value);
      redraw();
    };
    if (window.atlasMap.getBasemapState() !== "google") return;
    const session = window.atlasPlaceSearch.createSession();
    const form = element(parent, "form", null, "as-invite");
    const query = element(form, "input");
    query.type = "search";
    query.maxLength = 90;
    query.required = true;
    query.placeholder = t("搜索新的站点", "Search for another stop");
    query.setAttribute("aria-label", query.placeholder);
    element(form, "button", t("搜索", "Search")).type = "submit";
    const results = element(parent, "div", null, "as-results");
    query.oninput = () => { results.replaceChildren(); session.reset(); };
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        results.replaceChildren();
        const choices = await session.suggest(query.value, window.atlasMap.getSearchBias());
        message(choices.length ? "" : t("未找到匹配地点。", "No matching places."));
        for (const choice of choices) {
          const result = button(results, choice.title, () => run(async () => {
            const data = await session.select(choice);
            const place = window.atlasSavedPlaces.register(data, {fromPlaces:true});
            if (!place) fail(t("无法读取地点。", "Place unavailable."));
            results.replaceChildren();
            if (stops.includes(place.id)) fail(t("已在这条路线中。", "Already on this route."));
            stops.push(place.id);
            redraw();
          }));
          if (choice.subtitle) element(result, "small", choice.subtitle);
        }
        if (choices.length) element(results, "small", "Google Maps");
      });
    };
  }
  async function detail(id) {
    const item = await api(id);
    const route = item.trip.routes[0], edit = item.role === "editor";
    reset(item.name);
    button(content, t("返回收件箱", "Back to inbox"), () => {
      if (discard()) run(() => list());
    });
    element(content, "p", roles[item.role] + (edit ? t(" · 保存会更新好友的原路线", " · Saving updates the original route") : ""));
    const listNode = element(content, "ol");
    const picker = element(content, "div", null, "as-picker");
    const actions = element(content, "div", null, "as-actions");
    const map = button(actions, t("在地图中查看", "View on map"), () => {
      dialog.close();
      model.preview(item.trip);
    });
    if (item.role === "copy") button(actions, t("保存副本", "Save a copy"), () => run(async () => {
      const latest = await api(id, {action:"copy", revision:item.revision});
      saveCopy(latest.trip);
    }), "as-primary");
    const save = edit && button(actions, t("保存站点", "Save stops"), () => run(async () => {
      const saved = await api(id, {action:"edit", revision:item.revision, version:item.version, stops:route.stops});
      item.version = saved.version;
      item.trip = saved.trip;
      route.stops = saved.trip.routes[0].stops;
      draw(false);
      message(t("已更新好友的原路线", "Original route updated"));
    }), "as-primary");
    const labels = new Map();
    function draw(changed = true) {
      dirty = changed;
      message("");
      map.disabled = dirty || !route.stops.length;
      if (save) save.disabled = !dirty;
      listNode.replaceChildren();
      picker.replaceChildren();
      route.stops.forEach((key, i) => {
        const row = element(listNode, "li");
        element(row, "span", String(i + 1), "as-number");
        const place = window.atlasSavedPlaces.byId.get(key);
        const name = element(row, "strong", labels.get(key) || place?.name || t("Google 地点", "Google place"));
        if (!labels.has(key) && key.startsWith("google:") && !place?.providerName &&
            window.atlasMap.getBasemapState() === "google") {
          if (!place) window.atlasSavedPlaces.register({placeId:key.slice(7)});
          const point = window.atlasSavedPlaces.byId.get(key);
          if (point) window.atlasSavedPlaces.resolveName(point).then(() => {
            if (point.providerName) labels.set(key, name.textContent = point.providerName);
          });
        }
        if (!edit) return;
        function move(delta) {
          const other = i + delta;
          [route.stops[i], route.stops[other]] = [route.stops[other], route.stops[i]];
          draw();
        }
        const up = button(row, "↑", () => move(-1));
        up.disabled = !i;
        up.setAttribute("aria-label", t("上移第 " + (i+1) + " 站", "Move stop " + (i+1) + " up"));
        const down = button(row, "↓", () => move(1));
        down.disabled = i === route.stops.length - 1;
        down.setAttribute("aria-label", t("下移第 " + (i+1) + " 站", "Move stop " + (i+1) + " down"));
        button(row, t("移除", "Remove"), () => { route.stops.splice(i, 1); draw(); }, "as-danger");
      });
      if (edit) addPicker(picker, route.stops, draw);
    }
    draw(false);
  }
  function start(options) {
    model = options;
    dialog = element(document.body, "dialog");
    dialog.id = "share-dialog";
    dialog.setAttribute("aria-labelledby", "share-title");
    const header = element(dialog, "header");
    heading = element(header, "h2");
    heading.id = "share-title";
    button(header, closeLabel, () => { if (discard()) dialog.close(); });
    dialog.oncancel = event => { if (!discard()) event.preventDefault(); };
    status = element(dialog, "p");
    status.setAttribute("role", "status");
    content = element(dialog, "div");
  }
  function open(routeId) {
    if (!config.cloudSyncEnabled || !config.cloudUserScope) {
      model.notify(t("请在 Aina 正式站登录后共享。", "Sign in to the Aina website to share."));
      return;
    }
    if (!dialog.open) dialog.showModal();
    run(() => list(routeId));
  }
  window.atlasShare = {start, open};
})();

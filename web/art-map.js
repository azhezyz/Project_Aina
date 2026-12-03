(() => {
  "use strict";
  const {t} = window.atlasLocale;
  const cloud = window.atlasStorage.cloud;
  const styles = {
    watercolor: t("日式水彩", "Japanese watercolor"),
    ink: t("钢笔速写", "Pen-and-ink sketch"),
    woodcut: t("浮世绘 · 复古版画", "Ukiyo-e woodblock"),
    europe: t("欧洲复古地图", "Vintage European atlas"),
    nordic: t("极简北欧", "Nordic minimalism"),
    pixel: t("像素地图", "Pixel art"),
    isometric: t("等距 3D 微缩城市", "Isometric miniature"),
    journal: t("旅行手账", "Travel journal"),
    cyanotype: t("蓝晒地图", "Cyanotype"),
    neon: t("夜景霓虹", "Neon night"),
    architecture: t("黑白建筑速写", "Architectural study")
  };
  const sizes = {
    original: [1024, 1280, t("原图 · 4:5", "Original · 4:5")],
    square: [1440, 1440, t("正方形 · 1:1", "Square · 1:1")],
    social: [1440, 1920, t("竖版 · 3:4", "Portrait · 3:4")],
    phone: [1080, 1920, t("手机壁纸 · 9:16", "Phone · 9:16")],
    wide: [1920, 1080, t("电脑壁纸 · 16:9", "Desktop · 16:9")],
    a4: [1984, 2806, "A4 · 240 dpi"],
    a3: [2806, 3969, "A3 · 240 dpi"]
  };
  const sans = '"Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif';
  const serif = 'Georgia, "Yu Mincho", "Songti SC", SimSun, serif';
  const paper = "#fbf8ed";
  const ink = "#243d34";
  const sessions = new Map();
  let dialog, ui, current, pending, connection, statusRequest, googleKyoto, capture;

  const artworkSync = cloud && window.AINA_CONFIG?.cloudSyncEnabled === true;
  let saving = false;

  function artworkRequest(path = "", options = {}) {
    return fetch("/api/artworks" + path, {
      ...options, cache: "no-store", redirect: "error",
      headers: {...options.headers, "X-Aina-Scope": window.AINA_CONFIG.cloudUserScope}
    });
  }

  async function saveArtwork() {
    if (!artworkSync || saving || ui.save.disabled) return;
    const session = current;
    const style = session.version === "art" ? session.style : "route-poster";
    const title = Array.from(session.title.trim() || session.routeName).slice(0, 100).join("");
    saving = true;
    ui.save.disabled = true;
    ui.saved.textContent = t("正在保存…", "Saving…");
    let notice;
    try {
      const blob = await posterPNG(ui.preview, session.size);
      if (blob.size > 6 * 1024 * 1024) {
        notice = t("图片超过 6 MiB，请直接下载或选用更小的尺寸。", "This print exceeds 6 MiB. Download it or choose a smaller size.");
        return;
      }
      const image = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      const response = await artworkRequest("", {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({title, style, image})
      });
      if (response.status === 413) {
        notice = t("图片超过 6 MiB，请直接下载。", "This image exceeds 6 MiB. Download it instead.");
      } else {
        const {result} = await response.json();
        if (result === "full") notice = t("作品已满，请先删除一张云端作品。", "Your gallery is full. Remove one print first.");
        else if (!response.ok) throw new Error();
        else notice = result === "saved" ? t("这张海报已在云端。", "Already in your gallery.") :
          t("已保存到我的云端作品。", "Saved to your gallery.");
      }
    } catch {
      notice = t("保存失败，请检查网络和登录账号后重试。", "Save failed. Check your connection and account, then retry.");
    } finally {
      saving = false;
      if (current === session) ui.saved.textContent = notice;
      update();
    }
  }

  async function library() {
    if (!artworkSync || document.querySelector(".art-library[open]")) return;
    const gallery = document.createElement("dialog");
    gallery.className = "art-dialog art-library";
    gallery.setAttribute("aria-labelledby", "art-library-heading");
    gallery.innerHTML = `
      <header class="art-bar">
        <h2 id="art-library-heading">${t("我的云端作品", "My cloud gallery")}</h2>
        <button type="button" autofocus aria-label="${t("关闭作品集", "Close gallery")}">×</button>
      </header>
      <div class="art-gallery-body">
        <select aria-label="${t("选择已保存的作品", "Choose a saved print")}" hidden></select>
        <p role="status" class="art-status"></p>
        <img hidden alt="">
        <footer>
          <a hidden>${t("下载 PNG", "Download PNG")}</a>
          <button type="button" hidden>${t("删除云端作品", "Delete saved print")}</button>
        </footer>
      </div>`;
    const select = gallery.querySelector("select"), image = gallery.querySelector("img");
    const status = gallery.querySelector("p"), link = gallery.querySelector("a");
    const remove = gallery.querySelector("footer button");
    let items = [], url, loading;
    function clear() {
      loading?.abort();
      if (url) { URL.revokeObjectURL(url); url = null; }
      link.hidden = image.hidden = remove.hidden = true;
      image.removeAttribute("src");
      link.removeAttribute("href");
    }
    gallery.querySelector("header button").onclick = () => gallery.close();
    gallery.addEventListener("close", () => { clear(); gallery.remove(); }, {once:true});
    document.body.append(gallery);
    gallery.showModal();
    const waiting = t("正在读取云端作品…", "Loading saved prints…");
    const failed = t("无法读取作品，请检查网络和登录账号后重新打开。", "Unable to load. Check your connection and account, then reopen.");
    async function preview() {
      clear();
      const item = items[select.selectedIndex];
      if (!item) { status.textContent = t("还没有保存的作品。", "No saved prints yet."); return; }
      const controller = loading = new AbortController();
      status.textContent = waiting;
      try {
        const response = await artworkRequest("/" + item.id, {signal:controller.signal});
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) throw new Error();
        const blob = await response.blob();
        if (controller.signal.aborted || !gallery.open) return;
        url = URL.createObjectURL(blob);
        image.src = link.href = url;
        image.alt = item.title || t("艺术地图", "Art map");
        link.download = filenameFor(item.title, item.style);
        link.hidden = image.hidden = remove.hidden = false;
        status.textContent = new Date(item.created).toLocaleString() + " · " + (select.selectedIndex + 1) + " / " + items.length;
      } catch { if (!controller.signal.aborted) status.textContent = failed; }
    }
    async function refresh() {
      clear();
      status.textContent = waiting;
      select.hidden = true;
      try {
        const response = await artworkRequest();
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!gallery.open) return;
        items = data.items;
        select.replaceChildren(...items.map(item => new Option(
          (item.title || t("未命名", "Untitled")) + " · " + (styles[item.style] || t("路线海报", "Route poster")) +
          " · " + new Date(item.created).toLocaleDateString(), item.id
        )));
        select.hidden = !items.length;
        await preview();
      } catch { status.textContent = failed; }
    }
    select.onchange = preview;
    remove.onclick = async () => {
      const item = items[select.selectedIndex];
      if (!item || !confirm(t("永久删除这张云端作品？此操作无法撤销。", "Permanently delete this saved print? This cannot be undone."))) return;
      select.disabled = remove.disabled = true;
      try {
        const response = await artworkRequest("/" + item.id + "/remove", {method:"POST"});
        if (!response.ok) throw new Error();
        if (gallery.open) await refresh();
      } catch { status.textContent = t("删除失败，请重新打开作品集重试。", "Removal failed. Reopen the gallery to try again."); }
      finally { select.disabled = remove.disabled = false; }
    };
    await refresh();
  }

  function createDialog() {
    dialog = document.createElement("dialog");
    dialog.className = "art-dialog";
    dialog.setAttribute("aria-labelledby", "art-heading");
    dialog.innerHTML = `
      <header class="art-bar">
        <h2 id="art-heading">${t("艺术地图", "Art map studio")}</h2>
        <button type="button" data-close autofocus aria-label="${t("关闭艺术地图", "Close art map studio")}">×</button>
      </header>
      <div class="art-layout">
        <aside class="art-controls" aria-label="${t("海报设置", "Poster settings")}">
          <button type="button" data-download class="art-primary" disabled>${t("下载 PNG", "Download PNG")}</button>
          ${artworkSync ? `<div class="art-save">
            <button type="button" data-save disabled>${t("保存到云端", "Save to cloud")}</button>
            <button type="button" data-library>${t("我的云端作品", "My cloud gallery")}</button>
            <p data-saved class="art-status" role="status"></p>
          </div>` : ""}
          <p class="art-status" data-status role="status" aria-live="polite" aria-atomic="true"></p>
          <button type="button" class="art-recheck" data-recheck hidden></button>
          <details class="art-routes" data-routes>
            <summary data-count></summary>
            <div data-choices></div>
          </details>
          <label>${t("海报尺寸", "Poster size")}
            <select data-size>${Object.entries(sizes).map(([id, [w,h,label]]) => `<option value="${id}">${label} · ${w}×${h}</option>`).join("")}</select>
          </label>
          <label>${t("绘画风格", "Art style")}
            <select data-style>${Object.entries(styles).map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}</select>
          </label>
          <label>${t("海报标题", "Poster title")}
            <input type="text" data-title maxlength="60" autocomplete="off">
          </label>
          <label class="art-color">${t("路线颜色", "Route color")}<input type="color" data-color></label>
          <div class="art-actions">
            <button type="button" data-generate></button>
          </div>
        </aside>
        <section class="art-preview" aria-label="${t("地图预览", "Map preview")}">
          <div class="art-switch" role="group" aria-label="${t("预览版本", "Preview version")}">
            <button type="button" data-original hidden>${t("Google 地图截图", "Google Maps screenshot")}</button>
            <button type="button" data-poster>${t("路线海报", "Route poster")}</button>
            <button type="button" data-art>${t("艺术版", "Art print")}</button>
          </div>
          <div class="art-frame"><canvas data-preview width="1024" height="1280" role="img"></canvas>
            <p data-empty hidden></p>
          </div>
          <div class="art-credit" data-credit hidden><span data-provider></span> <a data-attribution href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a></div>
        </section>
      </div>`;
    document.body.append(dialog);
    ui = Object.fromEntries(["close", "size", "routes", "count", "choices", "style", "title", "color", "generate", "download", "save", "saved", "library", "status", "recheck",
      "original", "poster", "art", "preview", "empty", "credit", "provider", "attribution"].map(key => [key, dialog.querySelector(`[data-${key}]`)]));
    ui.close.onclick = () => dialog.close();
    dialog.addEventListener("close", () => { if (!dialog.open) cancelCapture(); });
    ui.size.onchange = () => {
      current.size = ui.size.value;
      if (artworkSync) ui.saved.textContent = "";
      draw();
    };
    ui.style.onchange = () => {
      current.style = ui.style.value;
      if (current.images.has(current.style)) current.version = "art";
      else if (current.version === "art") current.version = "poster";
      current.notice = "";
      update();
    };
    ui.title.oninput = () => { current.title = ui.title.value; draw(); };
    ui.color.oninput = () => { current.color = ui.color.value; draw(); };
    ui.original.onclick = () => { current.version = "original"; update(); };
    ui.poster.onclick = () => { current.version = "poster"; update(); };
    ui.art.onclick = () => { current.version = "art"; update(); };
    ui.recheck.onclick = () => {
      current.notice = current.sourceError = "";
      checkConnection();
    };
    ui.generate.onclick = generate;
    ui.download.onclick = download;
    if (artworkSync) {
      ui.save.onclick = saveArtwork;
      ui.library.onclick = library;
    }
  }

  function open(route, routes = [route]) {
    if (!dialog) createDialog();
    const options = [route, ...routes.filter(r => r.id !== route.id && r.stops?.length >= 2)];
    const checked = new Set([route.id]);
    ui.routes.hidden = options.length < 2;
    ui.routes.open = false;
    ui.choices.replaceChildren();
    for (const part of options) {
      const label = document.createElement("label"), input = document.createElement("input");
      input.type = "checkbox";
      input.checked = input.disabled = part.id === route.id;
      input.onchange = () => {
        if (input.checked) checked.add(part.id);
        else checked.delete(part.id);
        activate(options.filter(r => checked.has(r.id)), current);
      };
      label.append(input, document.createTextNode(part.name));
      ui.choices.append(label);
    }
    activate([route]);
  }

  function activate(parts, previous) {
    const route = {...parts[0], parts};
    if (parts.length > 1) route.name = t("京都旅行纪念地图", "Kyoto travel atlas");
    ui.count.textContent = t("合并路线", "Combine routes") + " · " + parts.length;
    const {master,business,attractions,transit,roads} = window.atlasLayerPrefs.read().labels;
    const key = JSON.stringify([parts.map(r => [r.id, r.stops]), master, business, attractions, transit, roads]);
    let session = sessions.get(key);
    if (!session) {
      session = {style: previous?.style || "watercolor", size: previous?.size || "original",
        version: "original", images: new Map(), notice: ""};
      if (previous && previous.title !== previous.routeName) session.title = previous.title;
    }
    if (session.mode === true && !previous) session.version = "original";
    if (session.title === undefined || session.title === session.routeName) session.title = route.name;
    if (!session.color || session.color === session.routeColor) session.color = /^#[0-9a-f]{6}$/i.test(route.color) ? route.color : "#087e83";
    session.routeName = route.name;
    session.routeColor = route.color;
    session.route = route;
    session.sourceError = "";
    cancelCapture();
    current = session;
    if (artworkSync) ui.saved.textContent = "";
    // Keep recent artwork when the dialog closes. Drop older routes' decoded images.
    sessions.delete(key);
    sessions.set(key, session);
    for (const [oldKey, old] of sessions) {
      if (sessions.size <= 2) break;
      if (old !== current && old !== pending?.session) sessions.delete(oldKey);
    }
    ui.size.value = session.size;
    ui.style.value = session.style;
    ui.title.value = session.title;
    ui.title.placeholder = route.name;
    ui.color.value = session.color;
    if (!dialog.open) dialog.showModal();
    checkConnection();
  }

  function cancelCapture() {
    if (capture) { capture.controller.abort(); capture = null; }
  }

  function errorText(error, fallback) {
    return error instanceof Error && !(error instanceof TypeError) && error.message ? error.message : fallback;
  }

  async function prepareSource() {
    const session = current;
    if (!dialog.open || !["missing", "ready"].includes(connection)) { update(); return; }
    if (session.mode !== googleKyoto) {
      session.mode = googleKyoto;
      session.source = null;
      session.images.clear();
      session.version = googleKyoto && session.route.parts.length === 1 ? "original" : "poster";
      session.notice = session.sourceError = session.routeError = "";
    }
    if ((session.source && !session.routeError) || session.sourceError || capture?.session === session) { update(); return; }
    const controller = new AbortController();
    capture = {session, controller};
    update();
    try {
      if (googleKyoto) {
        const options = {signal: controller.signal};
        let frame, routeError = "";
        try {
          frame = await window.atlasArtSource.googleFrame(session.route, options);
        } catch (error) {
          if (controller.signal.aborted) return;
          routeError = errorText(error, t("无法读取步行路线。", "The walking route is unavailable."));
          session.version = "original";
          if (session.source) { session.routeError = routeError; return; }
          frame = await window.atlasArtSource.googleFrame(session.route, {...options, stopsOnly: true});
        }
        if (controller.signal.aborted) return;
        const source = await window.atlasGoogleArt.reference(frame, options);
        if (!controller.signal.aborted) {
          session.source = source;
          session.routeError = routeError;
        }
      } else {
        session.source = window.atlasArtSource.render(session.route);
      }
    } catch (error) {
      if (!controller.signal.aborted) session.sourceError = errorText(error, googleKyoto
        ? t("无法获取 Google 地图截图。请检查连接后重试。", "Could not capture Google Maps. Check your connection and retry.")
        : t("离线地图尚未加载，请重试。", "The offline map has not loaded. Please retry."));
    } finally {
      if (capture?.controller === controller) capture = null;
      update();
    }
  }

  async function checkConnection() {
    if (statusRequest) { update(); return; }
    connection = "checking";
    update();
    statusRequest = true;
    try {
      const response = await fetch("/api/art-map/status", {cache: "no-store"});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (typeof data.configured !== "boolean" || typeof data.googleKyoto !== "boolean") throw new Error();
      googleKyoto = !cloud && data.googleKyoto === true;
      connection = data.configured ? "ready" : "missing";
    } catch { connection = "offline"; }
    finally { statusRequest = false; prepareSource(); }
  }

  function stateMessage() {
    if (current.sourceError) return current.sourceError;
    if (connection === "offline") return cloud
      ? t("无法连接艺术地图服务，请刷新页面后重试。", "The art service is unavailable. Reload the page and try again.")
      : t("无法连接艺术地图服务。请使用项目的 Python 服务器打开此页。", "The art service is unavailable. Open this page through the project's Python server.");
    if (connection === "checking") return t("正在检查地图来源…", "Checking the map source…");
    if (!current.source && googleKyoto) return t("正在截取京都 Google 地图…", "Capturing the Kyoto map from Google Maps…");
    if (capture?.session === current) return t("正在准备路线…", "Preparing the route…");
    if (current.routeError) return t("Google 地图截图可以下载。路线海报暂不可用。", "The Google Maps screenshot is ready. The route poster is unavailable.") + " " + current.routeError;
    if (pending) return pending.session === current
      ? t("正在生成艺术地图，完成后可在这里查看。", "Generating your art print. It will appear here when ready.")
      : t("另一条路线的艺术地图正在生成。", "An art print is being generated for another route.");
    if (current.notice) return current.notice;
    if (connection === "missing") return cloud
      ? t("可下载路线海报。艺术地图生成暂未启用。", "You can download the route poster. Art generation is currently unavailable.")
      : t("下载 PNG 无需 OpenAI 密钥。生成艺术版需在本地服务器配置密钥。", "You can download the PNG now. To generate an art print, set an OpenAI API key on the local server.");
    if (current.source?.google && current.version === "original") return t("下载截图会保留 Google 地图署名。点击「生成艺术地图」会调用 OpenAI，可能产生费用。", "The screenshot keeps the Google Maps attribution. Generating an art print uses OpenAI and may incur charges.");
    if (current.images.has(current.style)) return t("标题和颜色可直接修改。再画一版会重新请求 OpenAI，可能产生 API 费用。", "Title and color edits are local. Generating another version uses the OpenAI API again and may incur charges.");
    return t("生成时会将当前底图和路线标记发送给 OpenAI，可能产生 API 费用。", "Generating sends this basemap and route guide to OpenAI and may incur API charges.");
  }

  function update() {
    if (!current || !dialog.open) return;
    const modeKnown = ["ready", "missing"].includes(connection);
    const hasMap = modeKnown && Boolean(current.source);
    const hasRoute = hasMap && !current.routeError;
    const hasArt = hasRoute && current.images.has(current.style);
    const screenshot = current.version === "original" && googleKyoto;
    ui.style.disabled = !hasRoute || pending?.session === current;
    ui.size.disabled = ui.title.disabled = ui.color.disabled = !hasRoute || screenshot;
    ui.size.value = screenshot ? "original" : current.size;
    ui.generate.disabled = !hasRoute || Boolean(pending) || connection !== "ready";
    ui.generate.textContent = pending?.session === current ? t("正在生成…", "Generating…") :
      hasArt ? t("再画一版", "Generate another version") : t("生成艺术地图", "Generate art print");
    ui.download.disabled = !hasMap;
    if (artworkSync) ui.save.disabled = saving || !hasRoute || screenshot || (current.version === "art" && !hasArt);
    ui.download.textContent = !modeKnown ? t("下载 PNG", "Download PNG") : screenshot
      ? t("下载 Google 地图截图", "Download Google Maps screenshot")
      : current.version === "art" ? t("下载艺术海报", "Download art print") : t("下载路线海报", "Download route poster");
    ui.original.hidden = !modeKnown || !googleKyoto;
    ui.original.disabled = !hasMap;
    ui.poster.disabled = !hasRoute;
    ui.art.disabled = !hasArt;
    ui.original.setAttribute("aria-pressed", String(hasMap && current.version === "original"));
    ui.poster.setAttribute("aria-pressed", String(hasRoute && current.version === "poster"));
    ui.art.setAttribute("aria-pressed", String(hasArt && current.version === "art"));
    ui.preview.hidden = !hasMap;
    ui.empty.hidden = hasMap;
    ui.empty.textContent = current.sourceError || connection === "offline" ?
      t("暂无可用地图", "Map unavailable") : t("正在准备地图…", "Preparing map…");
    ui.recheck.hidden = connection === "checking" || capture?.session === current ||
      (!current.sourceError && !current.routeError && !["missing", "offline"].includes(connection) && googleKyoto);
    ui.recheck.textContent = current.sourceError || current.routeError ? t("重试", "Retry") : t("重新检查连接", "Check connection again");
    ui.credit.hidden = !modeKnown;
    ui.provider.textContent = googleKyoto ? t("底图来源 · Google Maps", "Basemap · Google Maps") :
      cloud ? t("底图来源", "Basemap") : t("离线地图 · 本机未启用 Google 地图截图", "Offline map · Google Maps capture is disabled on this computer");
    ui.attribution.hidden = !hasMap || (googleKyoto && (screenshot || !current.source.attributionUrl));
    const message = stateMessage();
    if (ui.status.textContent !== message) ui.status.textContent = message;
    if (hasMap) draw();
  }

  function draw() {
    const source = current.source;
    if (!source) return;
    const canvas = ui.preview, ctx = canvas.getContext("2d");
    const picture = source.google && current.version === "original";
    const [outW, outH] = sizes[picture ? "original" : current.size];
    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW; canvas.height = outH;
    }
    canvas.style.aspectRatio = outW + " / " + outH;
    if (picture) {
      ctx.drawImage(source.canvas, 0, 0);
      canvas.setAttribute("aria-label", t("Google 地图截图", "Google Maps screenshot") + " · " + current.routeName);
      return;
    }
    const {paths, stops, pathRoutes, routeNumbers} = source;
    const parts = current.route.parts;
    const width = outW > outH ? 1720 : outW === outH ? 1250 : 1024;
    const height = width * outH / outW, side = outW >= outH;
    const margin = 36, top = 128;
    const creditH = source.creditCanvas?.height || 0;
    const floor = height - creditH - 58;
    const title = current.title.trim() || current.routeName;
    const cols = side ? 1 : 2;
    const legends = parts.length > 1 ? parts.length : 0;
    const lines = Math.ceil(stops.length / cols) + legends;
    const keyH = side ? floor - top : Math.min(height * .38, 72 + lines * 37);
    const keyW = side ? Math.round(width * (outW > outH ? .34 : .30)) : width - 2 * margin;
    const keyX = width - margin - keyW, keyY = floor - keyH;
    const mapW = side ? keyX - 2 * margin : keyW;
    const mapH = (side ? floor : keyY - 12) - top;
    const colors = parts.map((part, i) => i ? part.color : current.color);
    const accent = current.version === "art" && current.style === "neon" ? "#33efe2" : current.color;
    colors[0] = accent;
    ctx.save();
    ctx.scale(outW / width, outW / width);
    ctx.fillStyle = paper; ctx.fillRect(0, 0, width, height);
    ctx.textBaseline = "middle"; ctx.textAlign = "left";
    ctx.fillStyle = current.color; ctx.fillRect(margin, 33, 38, 4);
    ctx.fillStyle = ink; ctx.font = `600 18px ${sans}`;
    ctx.fillText(t("京都 · 步行地图", "KYOTO   /   WALKING ATLAS"), margin + 54, 35);
    ctx.textAlign = "right"; ctx.fillText("PROJECT  AINA", width - margin, 35);
    ctx.textAlign = "left"; ctx.font = `bold 46px ${serif}`;
    const fit = Math.min(46, 46 * (width - 2 * margin) / Math.max(1, ctx.measureText(title).width));
    ctx.font = `bold ${Math.max(22, fit)}px ${serif}`;
    ctx.fillText(title, margin, 84, width - 2 * margin);

    // Only trim unused basemap margins. The same uniform transform applies to
    // the image, all recorded path vertices, marker circles and place names.
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    function include(x, y) {
      bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
    }
    for (const points of paths) for (const [x,y] of points) include(x,y);
    for (const stop of stops) include(stop.x, stop.y);
    const scale = Math.min(Math.max(mapW / source.width, mapH / source.height),
      mapW / (bounds[2] - bounds[0] + 90), mapH / (bounds[3] - bounds[1] + 90));
    const w = Math.min(mapW, source.width * scale), h = Math.min(mapH, source.height * scale);
    const left = margin + (mapW - w) / 2, upper = top + (mapH - h) / 2;
    const dx = Math.min(0, Math.max(w - source.width * scale, (w - (bounds[0] + bounds[2]) * scale) / 2));
    const dy = Math.min(0, Math.max(h - source.height * scale, (h - (bounds[1] + bounds[3]) * scale) / 2));
    ctx.save();
    ctx.beginPath(); ctx.rect(left, upper, w, h); ctx.clip();
    ctx.translate(left + dx, upper + dy); ctx.scale(scale, scale);
    const background = current.version === "art" && current.images.get(current.style) || source.canvas;
    ctx.imageSmoothingEnabled = current.version !== "art" || current.style !== "pixel";
    ctx.drawImage(background, 0, 0);
    ctx.lineCap = ctx.lineJoin = "round";
    parts.forEach((part, index) => {
      ctx.beginPath();
      paths.forEach((points, n) => {
        if (pathRoutes[n] !== index) return;
        points.forEach(([x,y], i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
      });
      for (const [color, lineWidth] of [[ink,12],[paper,10],[colors[index],6]]) {
        ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.stroke();
      }
    });
    stops.forEach(({x,y}, i) => {
      ctx.beginPath(); ctx.arc(x, y, 20, 0, 2 * Math.PI);
      ctx.fillStyle = paper; ctx.fill();
      ctx.strokeStyle = ink; ctx.lineWidth = 5; ctx.stroke();
      ctx.strokeStyle = colors[routeNumbers.findIndex(numbers => numbers.includes(i+1))];
      ctx.lineWidth = 3; ctx.stroke();
      ctx.fillStyle = ink; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.font = `bold 24px ${sans}`; ctx.fillText(i + 1, x, y + 1);
    });
    labelStops(ctx, source, [-dx/scale, -dy/scale, (w-dx)/scale, (h-dy)/scale]);
    ctx.restore();
    ctx.fillStyle = ink; ctx.font = `bold 21px ${sans}`;
    ctx.fillText(t("路线站点", "ROUTE INDEX"), keyX, keyY + 24);
    ctx.fillStyle = "#b5c1b7"; ctx.fillRect(keyX, keyY + 47, keyW, 1);
    const row = Math.min(side ? 55 : 37, (keyH - 54) / lines);
    const font = Math.min(side ? 25 : 23, row * .75);
    const y = i => keyY + 54 + (i + .5) * row;
    if (legends) parts.forEach((part, i) => {
      ctx.fillStyle = colors[i]; ctx.fillRect(keyX, y(i)-3, 25, 6);
      ctx.fillStyle = ink; ctx.font = `600 ${font * .82}px ${sans}`;
      const sequence = routeNumbers[i].join(" → ");
      ctx.fillText(part.name + "   " + sequence, keyX + 36, y(i), keyW - 44);
    });
    stops.forEach(({name}, i) => {
      const x = keyX + (i % cols) * keyW / cols, line = y(legends + Math.floor(i / cols));
      ctx.fillStyle = "#53695f"; ctx.font = `bold ${font * .78}px ${sans}`;
      ctx.fillText(String(i+1).padStart(2,"0"), x, line);
      ctx.fillStyle = ink; ctx.font = `${font}px ${sans}`;
      ctx.fillText(name, x+40, line, keyW/cols - 51);
    });
    ctx.fillStyle = "#b5c1b7"; ctx.fillRect(margin, floor+8, width - 2*margin, 1);
    ctx.fillStyle = ink; ctx.font = `16px ${sans}`;
    const credit = source.attributionUrl?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
    const attribution = source.google ? source.routeAttribution : source.attribution;
    ctx.fillText([attribution, credit].filter(Boolean).join(" · "), margin, floor+32, width - 2*margin);
    if (source.creditCanvas) ctx.drawImage(source.creditCanvas, margin, height-creditH,
      Math.min(width-2*margin, source.width), creditH * Math.min(1, (width-2*margin)/source.width));
    ctx.restore();
    canvas.setAttribute("aria-label", `${title} · ${stops.map((s,i) => `${i+1}. ${s.name}`).join(", ")}`);
  }

  function labelStops(ctx, {stops, paths}, [leftEdge, upperEdge, rightEdge, lowerEdge]) {
    const occupied = stops.map(({x, y}) => [x - 23, y - 23, x + 23, y + 23]);
    const routePoints = paths.flat();
    ctx.font = `600 26px ${sans}`;
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    for (const {name, x, y} of stops) {
      const w = Math.ceil(ctx.measureText(name).width) + 20, h = 38;
      const candidates = [[x + 28, y - h / 2], [x - 28 - w, y - h / 2],
        [x - w / 2, y - 28 - h], [x - w / 2, y + 28]];
      let position, bestScore = Infinity;
      for (const [l, top] of candidates) {
        const r = l + w, b = top + h;
        if (l < leftEdge + 8 || r > rightEdge - 8 || top < upperEdge + 8 || b > lowerEdge - 8) continue;
        if (occupied.some(([left, upper, right, lower]) => l < right && r > left && top < lower && b > upper)) continue;
        const score = routePoints.reduce((n, [px, py]) => n + (px >= l && px <= r && py >= top && py <= b), 0);
        if (score < bestScore) { bestScore = score; position = [l, top, r, b]; }
        if (!score) break;
      }
      // The numbered key still identifies this stop if its label would obscure the route.
      if (!position || bestScore > 0) continue;
      const [left, top] = position;
      occupied.push(position);
      ctx.fillStyle = "rgba(251,248,237,.94)"; ctx.fillRect(left, top, w, h);
      ctx.fillStyle = ink; ctx.fillText(name, left + 9, top + h / 2 + 1);
    }
  }

  const errors = {
    not_configured: t("服务器尚未配置 OpenAI API 密钥。", "An OpenAI API key is required on the server."),
    billing: t("OpenAI 项目的计费额度不足，请检查项目账单。", "Check billing and available credits for the OpenAI project."),
    rate_limit: t("服务请求过于频繁，请稍后再试。", "The image service is rate-limited. Try again later."),
    busy: t("服务正在处理另一张地图，请稍后再试。", "The server is already generating a map. Try again later."),
    timeout: t("等待图像服务超时，未收到成品。", "The image service timed out before returning a print."),
    invalid_image: t("服务无法读取地图参考图。", "The service could not read the reference maps."),
    invalid_key: t("服务器的 OpenAI API 密钥无效。", "The OpenAI API key on the server is invalid."),
    model_access: t("该 OpenAI 项目无权使用所选图像模型。", "This OpenAI project cannot access the selected image model."),
    content_policy: t("图像服务拒绝生成这张地图。", "The image service declined to generate this map."),
    unsupported_style: t("服务尚不支持此风格。", "This style is unavailable on the server."),
    upstream: t("图像服务未能返回成品。", "The image service could not return a print.")
  };

  async function generate() {
    const session = current, style = session.style;
    const source = session.source;
    if (!source || session.routeError || pending || connection !== "ready") return;
    pending = {session, style};
    session.notice = "";
    update();
    try {
      const {canvas, markedCanvas, width, height} = source;
      const response = await fetch("/api/art-map", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({style, reference: canvas.toDataURL("image/png"), markup: markedCanvas.toDataURL("image/png")})
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.error?.code === "not_configured") connection = "missing";
        throw new Error(errors[data.error?.code] || errors.upstream);
      }
      if (typeof data.image !== "string" || !data.image.startsWith("data:image/png;base64,")) throw new Error(errors.upstream);
      const bitmap = new Image();
      bitmap.src = data.image;
      await bitmap.decode();
      if (bitmap.naturalWidth !== width || bitmap.naturalHeight !== height) throw new Error(errors.invalid_image);
      if (session.source !== source) return;
      session.images.set(style, bitmap);
      session.version = "art";
    } catch (error) {
      session.notice = Object.values(errors).includes(error.message) ? error.message :
        t("未收到艺术地图。请检查服务连接。", "No art print was received. Check the connection to the server.");
    } finally { pending = null; update(); }
  }

  function filenameFor(title, suffix) {
    const name = Array.from(title.normalize("NFKC")
      .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, "-")).slice(0, 64).join("").replace(/[. ]+$/g, "");
    return `Aina-${name || "map"}-${suffix}.png`;
  }

  // Canvas encoders usually mark PNGs as 96 dpi. Write the print density into
  // pHYs without resampling pixels or modifying the map and its attribution.
  async function posterPNG(canvas, size) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG export failed");
    if (size !== "a4" && size !== "a3") return blob;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const density = new Uint8Array(21), values = new DataView(density.buffer);
    values.setUint32(0, 9);
    density.set([112, 72, 89, 115], 4); // pHYs
    values.setUint32(8, Math.round(240 / .0254));
    values.setUint32(12, Math.round(240 / .0254));
    density[16] = 1;
    let crc = 0xffffffff;
    for (const byte of density.subarray(4,17)) {
      crc ^= byte;
      for (let i=0; i<8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    values.setUint32(17, ~crc);
    let start = 33, end = 33;
    for (let offset = 33; offset + 12 <= bytes.length; offset += 12 + view.getUint32(offset)) {
      const type = view.getUint32(offset+4);
      if (type === 0x49444154) break; // IDAT
      if (type === 0x70485973) {
        start = offset; end = offset + 12 + view.getUint32(offset); break;
      }
    }
    return new Blob([bytes.subarray(0,start), density, bytes.subarray(end)], {type:"image/png"});
  }

  async function download() {
    const session = current;
    if (!session.source) return;
    const screenshot = session.source.google && session.version === "original";
    const suffix = screenshot ? "google-maps" : session.version === "art" ? session.style : "route-poster";
    const filename = filenameFor(session.title.trim() || session.routeName, suffix);
    const canvas = screenshot ? session.source.canvas : ui.preview;
    try {
      const blob = await posterPNG(canvas, screenshot ? "original" : session.size);
      const url = URL.createObjectURL(blob), link = document.createElement("a");
      link.href = url; link.download = filename;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      session.notice = t("无法导出 PNG。", "The PNG could not be exported."); update();
    }
  }

  window.atlasArtMap = Object.freeze({open, library});
})();

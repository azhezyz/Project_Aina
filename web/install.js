(() => {
  "use strict";
  const {t} = window.atlasLocale;
  const dialog = document.getElementById("aina-install");
  const confirm = document.getElementById("aina-install-confirm");
  const tip = document.getElementById("aina-install-tip");
  const standalone = window.matchMedia("(display-mode: standalone)");
  let pending = null;
  let installed = false;
  let installing = false;

  function instructions() {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (ios) return t("在 Safari 打开此页，点「分享」→「添加到主屏幕」。如有「作为网页 App 打开」，请开启后点「添加」。",
      "Open this page in Safari, tap Share → Add to Home Screen, enable Open as Web App if shown, then tap Add.");
    if (/Android/.test(navigator.userAgent)) return t("在 Chrome 中打开此页，点右上角 ⋮ →「添加到主屏幕」→「安装」。",
      "Open this page in Chrome and tap ⋮ → Add to Home screen → Install.");
    return t("在 Chrome 或 Edge 中，点击地址栏的安装图标，或在浏览器菜单中选择安装此网站。Mac 上也可以在 Safari 中选「文件」→「添加到程序坞」。",
      "Use the install icon in the address bar or the install option in Chrome or Edge’s menu. In Safari on Mac, choose File → Add to Dock.");
  }

  function render() {
    const active = standalone.matches || navigator.standalone || installed;
    confirm.hidden = active || !pending || installing;
    tip.textContent = active ? t("Aina 已安装。可从设备上直接打开。", "Aina is installed. Open it directly from your device.")
      : installing ? t("请在系统提示中确认安装。", "Confirm installation on your device.")
      : pending ? t("将 Aina 添加到设备，出发时一键打开旅行地图。", "Add Aina to your device for quick access to your travel map.")
      : instructions();
  }

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    pending = event;
    render();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    pending = null;
    render();
  });
  confirm.addEventListener("click", async () => {
    if (!pending || installing) return;
    const event = pending;
    pending = null;
    installing = true;
    render();
    try {
      await event.prompt();
      const {outcome} = await event.userChoice;
      if (outcome === "accepted") dialog.close();
    } catch { /* The browser menu remains available after a rejected prompt. */ }
    finally { installing = false; render(); }
  });
  window.AinaInstall = Object.freeze({
    open() {
      render();
      if (!dialog.open) dialog.showModal();
    }
  });

  if (window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js", {updateViaCache: "none"}).catch(() => {
      // Private browsing and device policy may disable workers. The online atlas still works.
    });
  }
})();

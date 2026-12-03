const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const file = name => fs.readFileSync(path.join(__dirname, "../web", name));
const origin = "https://aina.example";

test("authenticated manifest and complete standalone icon set", () => {
  const index = String(file("index.html"));
  assert.match(index, /rel="manifest" href="\/manifest.json" crossorigin="use-credentials"/);
  const manifest = JSON.parse(file("manifest.json"));
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some(icon => icon.purpose === "maskable"));
  for (const n of [192, 512]) assert.ok(manifest.icons.some(i => i.sizes === n + "x" + n && !i.purpose));
  const apple = index.match(/rel="apple-touch-icon" sizes="180x180" href="([^"]+)"/)[1];
  for (const {src, sizes} of [...manifest.icons, {src:apple, sizes:"180x180"}]) {
    const png = file(src);
    assert.equal(png.toString("ascii",1,4), "PNG");
    assert.equal(png.readUInt32BE(16) + "x" + png.readUInt32BE(20), sizes);
  }
});

function worker(fetch) {
  const listeners = {};
  const self = {location:{origin}, navigator:{language:"zh-CN"},
    addEventListener(type, handler) { listeners[type] = handler; }};
  vm.runInNewContext(String(file("sw.js")), {self, URL, Response, fetch});
  return (url, options = {}) => {
    let result;
    listeners.fetch({request: {method:"GET", mode:"navigate", url:new URL(url, origin).href, ...options},
      respondWith(response) { result = response; }});
    return result;
  };
}

test("worker leaves configuration, APIs, auth and subresources alone", () => {
  const request = worker(() => assert.fail("Unexpected fetch"));
  for (const url of ["/api/sync", "/local-config.js", "/icons/aina-192.png", "/_gcp_iap/handleRedirect", "https://example.org/"]) {
    assert.equal(request(url), undefined);
  }
  assert.equal(request("/", {method:"POST"}), undefined);
  assert.equal(request("/", {mode:"cors"}), undefined);
});

test("each online navigation goes to the server, preserving login redirects and denials", async () => {
  const sequence = [200, 302, 401, 403, 503].map(status => new Response(null,{status}));
  const request = worker(async () => sequence.shift());
  while (sequence.length) {
    const expected = sequence[0];
    assert.equal(await request("/"), expected);
  }
});

test("network failure returns only a localized no-store reconnect page", async () => {
  const request = worker(async () => { throw new Error("unreachable"); });
  for (const [url, label] of [["/?s=private", "重新连接"],["/index.html?lang=en&s=private", "Try again"]]) {
    const response = await request(url);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const html = await response.text();
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /private|local-config|<script/);
  }
});

test("installation waits for a user action and consumes the prompt once", async () => {
  const listeners = {};
  const confirm = {addEventListener(type, fn) { listeners[type] = fn; }};
  const dialog = {showModal(){this.open = true;}, close(){this.open = false;}};
  const tip = {};
  const window = {atlasLocale:{t:(zh,en) => en}, matchMedia:() => ({matches:false}),
    addEventListener(type, fn){listeners[type] = fn;}};
  const document = {getElementById(id) {return {"aina-install":dialog, "aina-install-confirm":confirm, "aina-install-tip":tip}[id];}};
  vm.runInNewContext(String(file("install.js")), {window, document, navigator:{userAgent:"iPhone"}});
  window.AinaInstall.open();
  assert.ok(dialog.open && confirm.hidden);
  assert.match(tip.textContent, /Safari/);
  let prompts = 0;
  listeners.beforeinstallprompt({preventDefault(){}, prompt(){prompts++;}, userChoice:Promise.resolve({outcome:"accepted"})});
  assert.equal(prompts, 0);
  assert.equal(confirm.hidden, false);
  await listeners.click();
  await listeners.click();
  assert.equal(prompts, 1);
  assert.ok(!dialog.open && confirm.hidden);
  listeners.appinstalled();
  window.AinaInstall.open();
  assert.match(tip.textContent, /is installed/);
});

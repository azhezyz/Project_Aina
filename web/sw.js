"use strict";

// Keep the fallback self-contained. Never cache the authenticated app or intercept API,
// configuration, login callbacks, tile, photo, or other subresource requests.
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !["/", "/index.html"].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(() => offline(url.searchParams.get("lang"))));
});

function offline(language) {
  const en = language ? language === "en" : !/^zh/i.test(self.navigator.language);
  const title = en ? "Connect to open your map" : "联网后即可打开地图";
  const detail = en ? "Aina couldn’t reach the server. Check your connection and try again." : "Aina 暂时无法连接服务器。请检查网络后重试。";
  const page = `<!doctype html><html lang="${en ? "en" : "zh-CN"}">
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="theme-color" content="#f5f4ee"><title>Aina · ${title}</title>
    <style>
      body{margin:0;display:grid;place-items:center;min-height:100vh;min-height:100dvh;background:#f5f4ee;color:#27382f;font:1rem/1.6 system-ui,sans-serif}
      main{max-width:24rem;padding:2rem}b{color:#5551ab;font-size:1.25rem}h1{font-size:1.6rem;line-height:1.25;margin:1rem 0}
      p{color:#53645b}a{display:inline-block;border-radius:.8rem;padding:.75rem 1.5rem;background:#126c62;color:white;text-decoration:none}
    </style>
    <main><b>Aina</b><h1>${title}</h1><p>${detail}</p><a href="/?lang=${en ? "en" : "zh-CN"}">${en ? "Try again" : "重新连接"}</a></main></html>`;
  return new Response(page, {status: 503, headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer"
  }});
}

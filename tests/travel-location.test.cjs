const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../web/travel-location.js"),"utf8");

function fixture(secure = true) {
  const document = Object.assign(new EventTarget(), {hidden:false});
  const watches = [], cleared = [], statuses = [], markers = [];
  let timer, centered = 0;
  const window = Object.assign(new EventTarget(), {isSecureContext:secure, atlasMap:{
    setUserPosition(fix) {markers.push(fix);},
    centerUserPosition() {centered++; return true;}
  }});
  const geolocation = {
    watchPosition(ok,error,options) {return watches.push({ok,error,options}) - 1;},
    clearWatch(id) {cleared.push(id);}
  };
  vm.runInNewContext(source,{document,window,navigator:{geolocation},
    setTimeout(cb) {timer=cb; return 1;}, clearTimeout() {timer=null;}});
  return {api:window.AinaLocation, document, window, watches, cleared, statuses, markers,
    begin:()=>window.AinaLocation.start(state=>statuses.push(state.status)),
    expire:()=>timer(), centered:()=>centered};
}
const position = () => ({timestamp:Date.now(),coords:{latitude:35,longitude:135.77,accuracy:8}});

test("foreground opt-in, manual recenter and stop ignore late fixes",()=>{
  const f = fixture();
  assert.equal(f.watches.length,0);
  f.begin();
  assert.equal(f.api.center(),false);
  f.watches[0].ok(position());
  assert.equal(f.markers.at(-1).accuracy,8);
  assert.equal(f.centered(),0);
  assert.equal(f.api.center(),true);
  assert.equal(f.centered(),1);
  f.api.stop();
  f.watches[0].ok(position());
  assert.deepEqual(f.cleared,[0]);
  assert.equal(f.markers.at(-1),null);
  assert.equal(f.api.center(),false);
  assert.deepEqual(f.statuses,["locating","live"]);
});

test("hidden tabs and back-forward cache drop fixes and resume only once",()=>{
  const f = fixture();
  f.begin();
  f.watches[0].ok(position());
  f.document.hidden = true;
  f.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(f.markers.at(-1),null);
  f.window.dispatchEvent(new Event("pagehide"));
  f.document.hidden = false;
  f.window.dispatchEvent(new Event("pageshow"));
  f.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(f.watches.length,2);
  f.watches[0].error({code:1});
  assert.equal(f.statuses.at(-1),"locating");
  f.watches[1].error({code:1});
  assert.equal(f.statuses.at(-1),"denied");
  f.window.dispatchEvent(new Event("pageshow"));
  assert.deepEqual(f.cleared,[0,1]);
  assert.equal(f.watches.length,2);
});

test("unsupported, temporary errors, stale and invalid coordinates never leave a usable fix",()=>{
  const insecure = fixture(false);
  insecure.begin();
  assert.deepEqual(insecure.statuses,["unsupported"]);
  assert.equal(insecure.watches.length,0);
  const f = fixture();
  f.begin();
  f.watches[0].error({code:3});
  f.watches[0].error({code:2});
  f.watches[0].ok({...position(),timestamp:Date.now()-61000});
  const bad = position(); bad.coords.latitude = NaN;
  f.watches[0].ok(bad);
  assert.deepEqual(f.statuses,["locating","timeout","unavailable","stale","unavailable"]);
  f.watches[0].ok(position());
  f.expire();
  assert.deepEqual(f.cleared,[0]);
  assert.equal(f.watches.length,2);
  assert.equal(f.api.center(),false);
  f.api.stop();
});

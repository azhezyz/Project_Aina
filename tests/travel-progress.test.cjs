const {test}=require("node:test");
const assert=require("node:assert/strict");
global.window={atlasLocale:{t:(_,en)=>en},atlasData:{places:[{id:"a"},{id:"b"}]}};
require("../web/travel-progress.js");
require("../web/planning.js");
require("../web/trip-transfer.js");
const progress=window.AinaProgress;
const plain=value=>JSON.parse(JSON.stringify(value));
function model() {
  const routes=["first","second"].map(id=>({id,name:id,color:"#124535",status:"draft",stops:["a","b"]}));
  const state={schemaVersion:5,routes,activeRouteId:"first",visibleIds:["first","second"],pinnedIds:[],
    savedPlaces:[],travelProgress:progress.clean(undefined,routes)};
  let writes=0;
  progress.start(state,()=>{state.travelProgress=progress.clean(state.travelProgress,state.routes);writes++;});
  return {state,count:()=>writes};
}
test("Visited and skipped marks are independent per day and survive ordering and reloading",()=>{
  const {state,count}=model();
  assert.equal(progress.get("first","a"),"");
  assert.ok(progress.set("first","a","visited"));
  assert.equal(progress.get("second","a"),"");
  assert.ok(progress.set("second","a","skipped"));
  assert.ok(!progress.set("second","a","skipped"));
  assert.ok(!progress.set("second","none","visited"));
  assert.ok(!progress.set("second","a","bad"));
  assert.equal(count(),2);
  state.routes[0].stops.reverse();
  state.travelProgress=progress.clean(plain(state.travelProgress),state.routes);
  assert.equal(progress.get("first","a"),"visited");
  assert.ok(progress.reset("first"));
  assert.ok(!progress.reset("first"));
  assert.equal(progress.get("second","a"),"skipped");
  assert.ok(progress.set("second","a",""));
  assert.deepEqual(plain(state.travelProgress),{});
});
test("Undo restores removed marks while keeping changes to remaining stops",()=>{
  const {state}=model();
  progress.set("first","a","visited");
  progress.set("first","b","skipped");
  const before=structuredClone(state);
  state.routes[0].stops=["a"];
  progress.set("first","a","");
  assert.deepEqual(plain(state.travelProgress),{});
  assert.deepEqual(plain(progress.restore(before)),{first:{b:"skipped"}});
  assert.deepEqual(plain(progress.clean(before.travelProgress,[state.routes[1]])),{});
});
test("File imports keep existing private progress and ignore incoming marks. Cloud conflicts merge both",()=>{
  const {state}=model();
  progress.set("first","a","visited");
  const incoming=plain(state);
  incoming.travelProgress={first:{a:"skipped",b:"visited"},second:{a:"skipped"}};
  const merge=opts=>plain(window.atlasTransfer.merge({trip:state},{trip:incoming},opts).trip.travelProgress);
  assert.deepEqual(merge(),{first:{a:"visited"}});
  assert.deepEqual(merge({sameAccount:true}),{first:{a:"visited",b:"visited"},second:{a:"skipped"}});
  incoming.routes[0].stops.reverse();
  const remapped=merge({sameAccount:true});
  assert.deepEqual(remapped.first,{a:"visited"});
  const copy=Object.keys(remapped).find(id=>id!=="first" && id!=="second");
  assert.deepEqual(remapped[copy],{a:"skipped",b:"visited"});
});
test("Arbitrary route identifiers and corrupted records cannot create phantom marks",()=>{
  const {state}=model();
  state.routes.push({id:"__proto__",stops:["constructor"]});
  assert.ok(progress.set("__proto__","constructor","skipped"));
  assert.equal(progress.get("__proto__","constructor"),"skipped");
  assert.equal(progress.get("constructor","toString"),"");
  const dirty={first:{a:true,b:"visited",c:"visited"},second:["visited"],deleted:{a:"visited"}};
  assert.deepEqual(plain(progress.clean(dirty,state.routes)),{first:{b:"visited"}});
});

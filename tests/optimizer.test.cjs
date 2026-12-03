// Run with node --test tests/optimizer.test.cjs from the repository root.
const test = require("node:test");
const assert = require("node:assert/strict");
const {leg,model,solve} = require("../web/optimizer.js");

const point = (lat, lng, i) => ({id:"p"+i,lat,lng});
function setup(coords, segment) {
  const points = coords.map(([x,y],i)=>point(35+y/1000,135+x/1000,i));
  const ids = points.map(p=>p.id);
  global.atlasSavedPlaces = {byId:new Map(points.map(p=>[p.id,p]))};
  global.atlasMap = {getWalkingSegment:segment};
  global.kyotoGeo = undefined;
  global.atlasWalking = undefined;
  return {points, ids};
}

test("leg uses local distances, cached times, estimates and missing data without requests",()=>{
  const {ids}=setup([[0,0],[2,0]],(a,b)=>a==="p0" && b==="p1"?
    {source:"google",meters:301,durationMillis:381000}:null);
  assert.deepEqual(leg(...ids),{source:"google",meters:301,minutes:6,estimated:false,timed:true});
  assert.equal(leg("p1","p0").estimated,true);
  assert.equal(leg("p1","p1").minutes,0);
  assert.equal(leg("p1","unavailable"),null);
  global.kyotoGeo={distances:{"p0|p1":670}};
  assert.deepEqual(leg(...ids),{meters:670,minutes:10,estimated:false,source:"osm",timed:false});
});

test("one missing directed leg switches the entire comparison to a consistent estimate",async()=>{
  const {ids,points}=setup([[0,0],[5,0],[1,0],[3,0]],(a,b)=>a==="p2" && b==="p1" ? null : {meters:10000,source:"google"});
  const data=await model(ids,points);
  assert.ok(data.estimated);
  const [original,short,turns]=solve(data,new Set([0]));
  assert.deepEqual(short.order,[0,2,3,1]);
  assert.equal(original.turns,2);
  assert.equal(turns.turns,0);
  assert.ok(short.meters<original.meters && original.meters<1500);
  assert.equal(original.minutes,Math.round(original.meters/67));
});

test("exact search agrees with exhaustive enumeration on directed costs and arbitrary locks",async()=>{
  const coords=[[0,0],[6,0],[3,1],[0,5],[8,4],[4,2],[9,0]];
  const {ids,points}=setup(coords,(a,b)=>({meters:((+a[1]+8)*(+b[1]+3)*307)%809+40,source:"osm"}));
  const data=await model(ids,points);
  assert.equal(data.estimated,false);
  for (const fixed of [[],[0,6],[3],[1,4,6],[0,1,2,3,4,5,6]]) {
    const locked = new Set(fixed);
    const [before,short,turns] = solve(data,locked);
    let best=Infinity, least=Infinity;
    function enumerate(prefix) {
      if(prefix.length===ids.length){
        const x=data.measure(prefix);
        best=Math.min(best,x.meters);
        least=Math.min(least,x.turns*1e10+x.meters);
        return;
      }
      for(let i=0;i<ids.length;i++){
        if(prefix.includes(i) || ((locked.has(prefix.length)||locked.has(i)) && i!==prefix.length)) continue;
        enumerate([...prefix,i]);
      }
    }
    enumerate([]);
    assert.equal(short.meters,best);
    assert.equal(turns.turns*1e10+turns.meters,least);
    for(const order of [short.order,turns.order]){
      assert.deepEqual(order.slice().sort((a,b)=>a-b),before.order);
      for (const i of fixed) assert.equal(order[i],i);
    }
  }
});

test("ties preserve original order, including empty, one-stop, repeated and fully locked routes",async()=>{
  for(const n of [0,1,2,3,9,11]){
    const {ids,points}=setup(Array.from({length:n},()=>[0,0]));
    const data=await model(ids,points);
    const original=ids.map((_,i)=>i);
    for(const proposal of solve(data,new Set())) assert.deepEqual(proposal.order,original);
  }
});

test("long routes have bounded search without any network matrix and preserve locked positions",async()=>{
  const {ids,points}=setup(Array.from({length:130},(_,i)=>[(i*11)%67,(i*17)%71]),
    ()=>assert.fail("large comparisons should not request all-pairs walking legs"));
  const data=await model(ids,points), locked=new Set([0,4,9,66,129]);
  const [before,short,turns]=solve(data,locked);
  assert.equal(data.estimated,true);
  assert.ok(short.meters<=before.meters);
  assert.ok(turns.turns<=before.turns);
  for(const item of [short,turns]){
    assert.deepEqual(item.order.slice().sort((a,b)=>a-b),before.order);
    for(const index of locked) assert.equal(item.order[index],index);
  }
});

test("bundled Kyoto pedestrian graph provides actual network lengths without Google",async()=>{
  global.window=global;
  global.atlasLocale={en:true};
  require("../web/places.js");
  require("../web/map-data.js");
  require("../web/walking-network-data.js");
  require("../web/walking-network.js");
  global.atlasMap={};
  global.atlasSavedPlaces={byId:new Map(global.atlasData.places.map(p=>[p.id,p]))};
  const ids=["yasaka","kiyomizu","ninen","gion","kennin","arabica"];
  const data=await model(ids,ids.map(id=>global.atlasSavedPlaces.byId.get(id)));
  const [original,short,turns]=solve(data,new Set([0,5]));
  assert.equal(data.estimated,false);
  assert.ok(short.meters<original.meters);
  assert.ok(turns.turns<=original.turns);
  assert.equal(short.order[0],0); assert.equal(short.order.at(-1),5);
});

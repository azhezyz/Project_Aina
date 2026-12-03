const {test}=require("node:test");
const assert=require("node:assert/strict");
global.window={atlasLocale:{t:(_,en)=>en},atlasData:{places:[{id:"a"},{id:"b"}]}};
require("../web/planning.js");
require("../web/trip-transfer.js");
const {schedule,journeys,dayFor}=window.atlasPlanning;
const {merge}=window.atlasTransfer;
function bundle() {
  const routes=["first","second"].map(id=>({id,name:"Walk",color:"#124535",status:"draft",stops:["a","b"],
    schedule:{start:540,stays:{a:30},hours:{a:{open:540,close:960}}}}));
  return {trip:{schemaVersion:5,routes,activeRouteId:"first",visibleIds:["first","second"],pinnedIds:[],
    savedPlaces:[{placeId:"unplanned",number:8}],favorites:[],
    journeys:[{id:"trip",name:"Kyoto",startDate:"2026-12-31",days:["first","second"],unassigned:["google:unplanned"],
      poolSchedule:{stays:{"google:unplanned":35},hours:{}}}]},preferences:null};
}
test("Schedule follows IDs after reorder, removes departed stops, preserves midnight",()=>{
  assert.deepEqual(schedule({start:0,stays:{a:0,b:31,c:20},hours:{a:{open:1320,close:60},b:{open:0,close:0}}},["b","a"]),
    {start:0,stays:{a:0,b:31},hours:{a:{open:1320,close:60}}});
});
test("Restore keeps unique valid day references and resolves cross-year dates",()=>{
  const {trip}=bundle();
  const j=journeys([...trip.journeys,{id:"other",name:"Other",days:["first","unknown"],unassigned:[]}],trip.routes,new Set(["google:unplanned"]));
  assert.deepEqual(j[1].days,[]);
  assert.equal(dayFor(j,"second").date,"2027-01-01");
});
test("Import keeps identically named days separate and carries the unscheduled pool",()=>{
  const local=bundle(), incoming=bundle();
  Object.assign(local.trip,{routes:[],journeys:[],activeRouteId:null,savedPlaces:[],visibleIds:[]});
  const result=merge(local,incoming);
  assert.equal(result.trip.routes.length,2);
  assert.deepEqual(result.trip.journeys[0].days,result.trip.routes.map(r=>r.id));
  assert.equal(result.trip.savedPlaces[0].placeId,"unplanned");
  assert.equal(result.trip.journeys[0].poolSchedule.stays["google:unplanned"],35);
  assert.equal(merge(result,incoming).trip.routes.length,2);
});
test("Same route IDs with conflicting plans preserve both trips with separate days",()=>{
  const local=bundle(), incoming=bundle();
  incoming.trip.routes[0].schedule.start=600;
  const {trip}=merge(local,incoming);
  assert.equal(trip.journeys.length,2);
  assert.equal(new Set(trip.journeys.flatMap(j=>j.days)).size,4);
  assert.deepEqual(trip.journeys.map(j=>trip.routes.find(r=>r.id===j.days[0]).schedule.start),[540,600]);
});

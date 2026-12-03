const test = require("node:test");
const assert = require("node:assert/strict");
const {details,addDay,moveDay,moveStop,removeDay,removeJourney,addFavorite,
  removePlace,freeRoutes,dateAt} = require("../web/journeys.js");

function setup() {
  const data={routes:[],journeys:[],visibleIds:[],favorites:[{id:"cafe"}]};
  const id=details(data,null,"  Kyoto  ","2028-02-28",2);
  const trip=data.journeys[0];
  assert.equal(trip.id,id);
  const [a,b]=data.routes;
  Object.assign(a,{stops:["cafe","park"],status:"complete",schedule:{
    start:425,stays:{cafe:0,park:40},hours:{cafe:{open:1140,close:60}}
  }});
  Object.assign(b,{stops:["shrine"],status:"complete",schedule:{
    start:700,stays:{shrine:15},hours:{}
  }});
  return {data,trip,a,b};
}

test("create, rename and reorder days as route references across leap days and year boundaries",()=>{
  const {data,trip,a,b}=setup();
  assert.equal(trip.name,"Kyoto");
  assert.deepEqual(data.visibleIds,[a.id,b.id]);
  assert.equal(dateAt(trip.startDate,1),"2028-02-29");
  moveDay(trip,b.id,-1);
  assert.deepEqual(trip.days,[b.id,a.id]);
  assert.deepEqual(a.stops,["cafe","park"]);
  assert.throws(()=>moveDay(trip,b.id,-1),/stale/);
  details(data,trip,"January","2027-12-31");
  assert.equal(dateAt(trip.startDate,1),"2028-01-01");
  assert.throws(()=>details(data,trip,"Invalid","2026-02-29"),/date/);
  assert.equal(trip.name,"January");
  details(data,trip,"No dates","");
  assert.equal(dateAt(trip.startDate,1),"");
});

test("one trip per route, unique daily colors, removal retains the original routes",()=>{
  const {data,trip,a,b}=setup();
  const otherId=details(data,null,"Other","",0);
  const other=data.journeys.find(j=>j.id===otherId);
  assert.deepEqual(freeRoutes(data),[]);
  assert.throws(()=>addDay(data,other,a.id),/taken/);
  removeDay(trip,a.id);
  assert.deepEqual(freeRoutes(data),[a]);
  a.color=b.color;
  addDay(data,trip,a.id);
  assert.notEqual(a.color,b.color);
  assert.equal(data.visibleIds.length,2);
  removeJourney(data,trip.id);
  assert.deepEqual(data.routes,[a,b]);
  assert.equal(freeRoutes(data).length,2);
  assert.deepEqual(data.journeys,[other]);
});

test("move before the selected slot with zero-minute stays and overnight hours",()=>{
  const {data,trip,a,b}=setup();
  moveStop(data,trip,a.id,b.id,"cafe",0);
  assert.deepEqual(a.stops,["park"]);
  assert.deepEqual(b.stops,["cafe","shrine"]);
  assert.deepEqual(a.schedule,{start:425,stays:{park:40},hours:{}});
  assert.deepEqual(b.schedule,{start:700,stays:{shrine:15,cafe:0},hours:{cafe:{open:1140,close:60}}});
  assert.equal(a.status,"draft");
  assert.equal(b.status,"draft");
  assert.equal(moveStop(data,trip,b.id,b.id,"cafe",1),false);
  moveStop(data,trip,b.id,b.id,"cafe",2);
  assert.deepEqual(b.stops,["shrine","cafe"]);
  assert.equal(b.schedule.stays.cafe,0);
});

test("pool preserves metadata through JSON roundtrip and handles missing destination schedule",()=>{
  const {data,trip,a,b}=setup();
  delete b.schedule;
  moveStop(data,trip,a.id,null,"cafe");
  assert.deepEqual(trip.unassigned,["cafe"]);
  const restored=JSON.parse(JSON.stringify(data)), j=restored.journeys[0];
  moveStop(restored,j,null,b.id,"cafe");
  assert.deepEqual(restored.routes[1].schedule,{start:540,stays:{cafe:0},hours:{cafe:{open:1140,close:60}}});
  assert.equal(j.poolSchedule,undefined);
  assert.deepEqual(j.unassigned,[]);
  removePlace(trip,"cafe");
  assert.equal(trip.poolSchedule,undefined);
});

test("duplicate and stale moves preserve both ends, including favorites and route settings",()=>{
  const {data,trip,a,b}=setup();
  addFavorite(data,trip,"cafe");
  const before=structuredClone(data);
  assert.throws(()=>moveStop(data,trip,a.id,null,"cafe"),/duplicate/);
  assert.throws(()=>moveStop(data,trip,null,a.id,"cafe"),/duplicate/);
  assert.throws(()=>moveStop(data,trip,"lost",b.id,"cafe"),/stale/);
  assert.throws(()=>moveStop(data,trip,a.id,b.id,"park",9),/stale/);
  assert.throws(()=>addFavorite(data,trip,"cafe"),/duplicate/);
  assert.deepEqual(data,before);
  moveStop(data,trip,null,b.id,"cafe");
  assert.deepEqual(b.stops,["shrine","cafe"]);
  assert.deepEqual(data.favorites,[{id:"cafe"}]);
});

test("90 days have valid distinct colors and invalid edits fail without changing the trip",()=>{
  const {data,trip}=setup();
  while(trip.days.length<90) addDay(data,trip);
  assert.equal(new Set(data.routes.map(r=>r.color)).size,90);
  assert.ok(data.routes.every(r=>/^#[a-f0-9]{6}$/i.test(r.color)));
  const before=structuredClone(data);
  assert.throws(()=>addDay(data,trip),/days/);
  assert.throws(()=>details(data,trip," ",""),/name/);
  assert.throws(()=>details(data,null,"bad date","9999-12-31",2),/date/);
  assert.deepEqual(data,before);
});

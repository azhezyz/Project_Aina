const test=require("node:test");
const assert=require("node:assert/strict");
const {directions,distance,summary}=require("../web/travel.js");

test("directions target only the selected place and request walking",()=>{
  const url=new URL(directions({lat:0,lng:-75,googlePlaceId:"a&b",name:"Private label",origin:"secret"}));
  assert.equal(url.origin+url.pathname,"https://www.google.com/maps/dir/");
  assert.deepEqual(Object.fromEntries(url.searchParams),{
    api:"1",destination:"0,-75",travelmode:"walking",dir_action:"navigate",destination_place_id:"a&b"
  });
  assert.equal(directions({lat:95,lng:0}),"");
  assert.equal(directions(null),"");
  assert.equal(new URL(directions({googlePlaceId:"p",name:"Kyoto"})).searchParams.get("destination_place_id"),"p");
});
test("distance handles zero, unavailable fixes and the date line",()=>{
  const a={lat:0,lng:179.999};
  assert.equal(distance(a,a),0);
  assert.equal(distance(null,a),null);
  assert.equal(Math.round(distance(a,{lat:0,lng:-179.999})),222);
});
test("resume finds the first pending stop, honors explicit selections and ends after skips",()=>{
  const stops=["a","b","c"],data={b:"visited"};
  const read=id=>data[id];
  assert.equal(summary(stops,read,"c").next,"c");
  assert.equal(summary(stops,read,"b").next,"a");
  data.a="skipped";
  assert.deepEqual(summary(stops,read),{visited:1,skipped:1,next:"c"});
  data.c="visited";
  assert.equal(summary(stops,read).next,undefined);
});

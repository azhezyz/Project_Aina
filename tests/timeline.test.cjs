const test = require("node:test");
const assert = require("node:assert/strict");

let english = false;
global.window = {
  atlasLocale: {t:(zh, en) => english ? en : zh},
  kyotoGeo:{distances:{"a|b":670}},
  atlasMap:{getWalkingSegment:(a,b) => a === "b" && b === "c" ?
    {source:"google", meters:1000, durationMillis:720000} : null},
  atlasSavedPlaces:{byId:new Map([["c",{lat:35,lng:135}],["d",{lat:35.001,lng:135}]])}
};
window.atlasOptimizer = require("../web/optimizer.js");
const {calculate, summary, stamp, parseTime, walkingText, hoursCheck} = require("../web/timeline.js");

test("Uses per-leg Google times, OSM distance and a marked straight-line fallback", () => {
  const route = {stops:["a","b","c","d"]};
  const result = calculate(route, {start:0, stays:{a:0, b:20, c:35, d:0}});
  assert.deepEqual(result.rows.map(r=>r.arrival), [0,10,42,79]);
  assert.equal(result.walking, 24);
  assert.equal(result.visiting, 55);
  assert.match(walkingText(result.rows[1].leg), /按路程估算/);
  assert.match(walkingText(result.rows[2].leg), /Google Maps/);
  assert.match(walkingText(result.rows[3].leg), /直线粗估/);
});

test("Missing legs propagate as unknown, while the remaining stops retain their stay values", () => {
  const route = {stops:["a","unknown","b","c"], schedule:{start:540}};
  const result = calculate(route, route.schedule);
  assert.equal(result.walking, null);
  assert.equal(result.visiting, 240);
  assert.deepEqual(result.rows.map(r=>r.departure), [600,null,null,null]);
  assert.equal(result.rows[3].leg.minutes, 12);
  assert.equal(summary(route), "09:00 – 待定");
  assert.equal(hoursCheck(result.rows[1], {open:0,close:60}), null);
});

test("Midnight, multi-day stays, localized summary and unscheduled routes", () => {
  const route = {stops:["a","b"], schedule:{start:1435, stays:{a:0,b:1440}}};
  assert.equal(summary(route), "23:55 – +2 天 00:05");
  assert.equal(stamp(1440), "次日 00:00");
  assert.equal(summary({stops:["a"]}), "未排时间");
  assert.equal(parseTime("00:00"), 0);
  assert.equal(parseTime("23:59"), 1439);
  assert.equal(parseTime("24:00"), null);
  assert.equal(parseTime(""), null);
  english = true;
  assert.equal(summary(route), "23:55 – +2 days 00:05");
  assert.equal(stamp(1440), "Next day 00:00");
  english = false;
});

test("Manual overnight hours include the previous evening, with exclusive closing time", () => {
  const check = (arrival, departure) => hoursCheck({arrival,departure}, {open:1320,close:120});
  assert.equal(check(30,120).warning, undefined);
  assert.equal(check(1320,1560).warning, undefined);
  assert.match(check(1410,1561).warning, /超过关门/);
  assert.match(check(120,121).warning, /不在营业/);
  assert.equal(check(30,40).label, "22:00–02:00（次日）");
});

test("Regular hours follow the travel date across weekends and split business windows", () => {
  const point = (day,hour) => ({day,hour,minute:0});
  const periods = [
    {open:point(6,22), close:point(0,2)},
    {open:point(0,9), close:point(0,12)},
    {open:point(0,14), close:point(0,18)}
  ];
  const check = (arrival,departure) => hoursCheck({arrival,departure},null,periods,"2026-12-05");
  assert.equal(check(1410,1500).warning, undefined);
  assert.equal(check(1500,1530).warning, undefined);
  assert.match(check(1440+660,1440+900).warning, /超过关门/);
  assert.match(check(1440+780,1440+840).warning, /不在营业/);
  assert.equal(check(2880+540,2880+600).label, "当天不营业");
  assert.equal(hoursCheck({arrival:0,departure:10},null,periods,""), null);
  assert.equal(hoursCheck({arrival:0,departure:10},null,[],"2026-12-05"), null);
  assert.equal(hoursCheck({arrival:0,departure:10},null,[{open:point(0,0)}],"2026-12-05").label, "全天开放");
});

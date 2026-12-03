(() => {
  "use strict";
  // Shared by local restore, cloud sync and JSON import. Day references always
  // point to real routes, so no second copy of a day's stops can go stale.
  function schedule(value, ids, pool=false) {
    if (!value || typeof value !== "object") return;
    const minute=n=>Number.isInteger(n) && n>=0 && n<1440;
    if (!pool && !minute(value.start)) return;
    const clean=pool ? {} : {start:value.start};
    const stays=[], hours=[];
    for (const id of ids) {
      const time=value.stays?.[id], range=value.hours?.[id];
      if (minute(time) || time===1440) stays.push([id,time]);
      if (minute(range?.open) && minute(range.close) && range.open!==range.close)
        hours.push([id,{open:range.open,close:range.close}]);
    }
    return {...clean,stays:Object.fromEntries(stays),hours:Object.fromEntries(hours)};
  }
  function dateAt(start,index) {
    if (typeof start!=="string" || !/^\d{4}-\d\d-\d\d$/.test(start) || start.startsWith("0000")) return "";
    const d=new Date(start+"T00:00:00Z");
    if (!Number.isFinite(+d) || d.toISOString().slice(0,10)!==start) return "";
    d.setUTCDate(d.getUTCDate()+index);
    return d.getUTCFullYear() <= 9999 ? d.toISOString().slice(0,10) : "";
  }
  function journeys(input, routes, known) {
    const out=[], assigned=new Set(), seen=new Set(), ids=new Set(routes.map(r=>r.id));
    for (const j of Array.isArray(input)?input:[]) {
      if (!j || typeof j.id!=="string" || !j.id || seen.has(j.id) || typeof j.name!=="string" ||
          !j.name.trim() || !Array.isArray(j.days) || !Array.isArray(j.unassigned))continue;
      const days=[];
      for(const id of j.days) if(ids.has(id) && !assigned.has(id) && days.length<90) {
        assigned.add(id); days.push(id);
      }
      seen.add(j.id);
      const unassigned=[...new Set(j.unassigned.filter(id=>known.has(id)))];
      const item={id:j.id,name:j.name.trim().slice(0,60),startDate:dateAt(j.startDate,0),days,unassigned};
      if(j.poolSchedule) item.poolSchedule=schedule(j.poolSchedule,unassigned,true);
      out.push(item);
      if(out.length===100) break;
    }
    return out;
  }
  function dayFor(journeys,id) {
    const journey=journeys.find(j=>j.days.includes(id));
    if(!journey)return null;
    const index=journey.days.indexOf(id);
    return {journey,index,date:dateAt(journey.startDate,index)};
  }
  window.atlasPlanning={schedule,journeys,dayFor,dateAt};
})();

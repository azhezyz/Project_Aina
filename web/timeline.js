(() => {
  "use strict";
  const {t} = window.atlasLocale;
  const day = 1440, week = 7 * day;
  const integer = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
  const validTime = n => integer(n, day - 1);
  const pad = n => String(n).padStart(2, "0");
  const clock = n => pad(Math.floor(n / 60) % 24) + ":" + pad(n % 60);
  function stamp(n) {
    if (n == null) return t("待定", "TBD");
    const d = Math.floor(n / day);
    const prefix = !d ? "" : d === 1 ? t("次日 ", "Next day ") : t("+" + d + " 天 ", "+" + d + " days ");
    return prefix + clock(n);
  }
  function parseTime(value) {
    const [h,m] = value.split(":").map(Number);
    return integer(h, 23) && integer(m, 59) ? h * 60 + m : null;
  }
  function calculate(route, schedule) {
    const start = validTime(schedule?.start) ? schedule.start : 540;
    let time = start, walking = 0, visiting = 0;
    const rows = route.stops.map((id, i) => {
      const leg = i ? window.atlasOptimizer.leg(route.stops[i-1], id) : null;
      const duration = leg?.minutes;
      if (i && (!Number.isInteger(duration) || duration < 0)) {
        time = walking = null;
      } else if (i && time !== null) {
        time += duration;
        walking += duration;
      }
      const arrival = time;
      const stay = integer(schedule?.stays?.[id], day) ? schedule.stays[id] : 60;
      visiting += stay;
      if (time !== null) time += stay;
      return {id, leg, arrival, stay, departure:time};
    });
    return {rows, start, end:time, walking, visiting};
  }
  const range = result => clock(result.start) + " – " + stamp(result.end);
  function summary(route) {
    if (!route.schedule || !route.stops.length) return t("未排时间", "Not scheduled");
    return range(calculate(route, route.schedule));
  }

  // Google regular hours are recurring local weekdays, Sunday = 0. Use UTC
  // only to obtain the weekday of the travel date independent of browser zone.
  function weeklyIntervals(periods, date) {
    if (!Array.isArray(periods) || !periods.length || !/^\d{4}-\d\d-\d\d$/.test(date)) return null;
    const start = new Date(date + "T00:00:00Z");
    if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0,10) !== date) return null;
    const offset = start.getUTCDay() * day;
    function point(p) {
      return integer(p?.day, 6) && integer(p.hour, 23) && integer(p.minute, 59)
        ? p.day * day + p.hour * 60 + p.minute : null;
    }
    const intervals = [];
    for (const period of periods) {
      const a = point(period?.open), b = point(period?.close);
      if (a === 0 && !period.close && periods.length === 1) return [[-Infinity, Infinity]];
      if (a == null || b == null || a === b) return null;
      intervals.push([a - offset, b - offset + (b < a ? week : 0)]);
    }
    return intervals;
  }
  function hoursCheck(row, manual, periods, date) {
    const intervals = manual ? [[manual.open, manual.close + (manual.close < manual.open ? day : 0)]]
      : weeklyIntervals(periods, date);
    if (!intervals || row.arrival == null) return null;
    if (!Number.isFinite(intervals[0][0])) return {label:t("全天开放", "Open 24 hours")};
    const cycle = manual ? day : week;
    const dateStart = Math.floor(row.arrival / day) * day;
    const spans = [];
    for (const [open, close] of intervals) {
      const shift = Math.floor((dateStart - open) / cycle) * cycle;
      for (const delta of [shift, shift + cycle]) {
        const a = open + delta, b = close + delta;
        if (a < dateStart + day && b > dateStart) spans.push([a,b]);
      }
    }
    spans.sort((a,b) => a[0]-b[0]);
    const active = spans.find(([a,b]) => a <= row.arrival && row.arrival < b);
    const label = manual ? clock(manual.open) + "–" + clock(manual.close) +
      (manual.close < manual.open ? t("（次日）", " (+1)") : "") :
      spans.length ? spans.map(([a,b]) => (a < dateStart ? t("前日 ", "Prev. day ") : "") +
        clock((a + week) % day) + "–" + stamp(b-dateStart)).join(" / ") : t("当天不营业", "Closed that day");
    if (!active) return {label, warning:t("抵达时不在营业时段", "Closed at arrival")};
    if (row.departure > active[1]) return {label, warning:t("停留将超过关门时间", "Visit extends past closing")};
    return {label};
  }
  function availableHours() {
    const result = new Map();
    for (const card of document.querySelectorAll("gmp-advanced-place-details, gmp-advanced-place-details-compact")) {
      const place = card.place;
      if (place?.id && place.regularOpeningHours?.periods) result.set(place.id, place.regularOpeningHours.periods);
    }
    return result;
  }
  function walkingText(leg) {
    if (!Number.isInteger(leg?.minutes)) return t("步行时间未知，后续时间待定", "Walk unknown · later times pending");
    const source = leg.timed ? "Google Maps" : leg.estimated ? t("直线粗估", "Straight-line estimate") : t("按路程估算", "Distance estimate");
    return t("步行 " + leg.minutes + " 分钟", leg.minutes + " min walk") + " · " + source;
  }
  function node(parent, tag, text, cls) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  function field(parent, label, type, value) {
    const wrap = node(parent, "label");
    node(wrap, "span", label);
    const input = node(wrap, "input");
    input.type = type;
    input.value = value;
    return input;
  }
  function stopControls(list, row, index, schedule) {
    const li = node(list, "li");
    const walk = index ? node(li, "p", "", "tl-walk") : null;
    const head = node(li, "div", "", "tl-head");
    node(head, "span", String(index + 1), "tl-mark");
    const place = window.atlasSavedPlaces.byId.get(row.id);
    const name = node(head, "strong", place?.name || t("未命名地点", "Unnamed place"));
    const times = node(li, "div", "", "tl-times");
    const arrival = node(times, "span");
    const departure = node(times, "span");
    const stay = field(times, t("停留（分）", "Stay (min)"), "number", row.stay);
    Object.assign(stay, {required:true, min:0, max:day, step:1, inputMode:"numeric"});
    const details = node(li, "details");
    const toggle = node(details, "summary");
    const values = schedule?.hours?.[row.id];
    const fields = node(details, "div", "", "tl-hours");
    const from = field(fields, t("开门", "Opens"), "time", validTime(values?.open) ? clock(values.open) : "");
    const to = field(fields, t("关门", "Closes"), "time", validTime(values?.close) ? clock(values.close) : "");
    const clear = node(fields, "button", t("清除", "Clear"));
    clear.type = "button";
    clear.onclick = () => { from.value = to.value = ""; from.dispatchEvent(new Event("input", {bubbles:true})); };
    node(details, "p", t("手填时间优先。关门早于开门时，按次日关门计算。", "Manual hours override regular hours. Earlier closing times mean the next day."));
    if (place?.hours) node(details, "p", place.hours);
    const warning = node(li, "p", "", "tl-warning");
    return {walk, place, name, arrival, departure, stay, details, toggle, from, to, warning};
  }

  function open(route, {apply, notify, date} = {}) {
    const dialog = node(document.body, "dialog");
    dialog.id = "timeline-dialog";
    dialog.setAttribute("aria-labelledby", "timeline-title");
    const form = node(dialog, "form");
    const header = node(form, "header");
    node(header, "h2", t("行程时间轴", "Itinerary timeline")).id = "timeline-title";
    const cancel = node(header, "button", t("取消", "Cancel"));
    cancel.type = "button";
    cancel.onclick = () => dialog.close();
    const body = node(form, "section");
    const top = node(body, "div", "", "tl-top");
    const title = node(top, "div");
    node(title, "strong", route.name);
    node(title, "p", [date, t("当地时间", "Local time")].filter(Boolean).join(" · "));
    const initial = calculate(route, route.schedule);
    const start = field(top, t("出发时间", "Start time"), "time", clock(initial.start));
    start.required = true;
    const list = node(body, "ol");
    const controls = initial.rows.map((row, i) => stopControls(list, row, i, route.schedule));
    if (!controls.length) node(body, "p", t("请先在路线中添加地点。", "Add a stop to your route first."));
    const footer = node(form, "footer");
    const totals = node(footer, "div");
    totals.setAttribute("aria-live","polite");
    const span = node(totals, "strong");
    const duration = node(totals, "small");
    const save = node(footer, "button", t("保存时间", "Save times"));
    save.type = "submit";
    save.disabled = !controls.length;
    function update() {
      const schedule = {start:parseTime(start.value), stays:{}, hours:{}};
      const googleHours = availableHours();
      controls.forEach(({stay, from, to, details}, i) => {
        const id = route.stops[i];
        schedule.stays[id] = stay.valueAsNumber;
        const a = parseTime(from.value), b = parseTime(to.value);
        from.required = !!to.value;
        to.required = !!from.value;
        to.setCustomValidity(a !== null && a === b ? t("开门和关门时间需不同", "Opening and closing must differ") : "");
        if (a !== null && b !== null && a !== b) schedule.hours[id] = {open:a, close:b};
        if (!from.validity.valid || !to.validity.valid) details.open = true;
      });
      const result = calculate(route, schedule);
      result.rows.forEach((row, i) => {
        const ui = controls[i];
        if (ui.walk) ui.walk.textContent = walkingText(row.leg);
        if (ui.place?.name) ui.name.textContent = ui.place.name;
        ui.arrival.textContent = t("抵达", "Arrive") + "\n" + stamp(row.arrival);
        ui.departure.textContent = t("离开", "Leave") + "\n" + stamp(row.departure);
        const manual = schedule.hours[row.id];
        const periods = ui.place?.regularOpeningHours?.periods || googleHours.get(ui.place?.googlePlaceId);
        const check = hoursCheck(row, manual, periods, date);
        const label = manual ? t("手填营业时间", "Manual hours") : check ? t("Google 常规时间", "Google regular hours") : t("填写营业时间", "Set opening hours");
        ui.toggle.textContent = label + (check ? " · " + check.label : "");
        ui.warning.textContent = check?.warning || "";
      });
      span.textContent = range(result);
      const walk = result.walking;
      duration.textContent = [walk === null ? t("步行待定", "Walk TBD") : t("步行 " + walk + " 分", walk + " min walking"),
        t("停留 " + result.visiting + " 分", result.visiting + " min visiting")].join(" · ");
      return schedule;
    }
    form.oninput = update;
    form.onsubmit = event => {
      event.preventDefault();
      const schedule = update();
      if (!controls.length || !form.reportValidity()) return;
      if (apply(schedule) === false) return;
      dialog.close();
      notify?.(t("已保存行程时间", "Schedule saved"));
    };
    const events = ["aina-google-walking-updated", "aina-place-name-updated", "aina-google-detail-loaded"];
    for (const event of events) window.addEventListener(event, update);
    dialog.onclose = () => {
      for (const event of events) window.removeEventListener(event, update);
      dialog.remove();
    };
    update();
    dialog.showModal();
  }
  window.atlasTimeline = {open, summary, calculate, stamp};
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {calculate, summary, hoursCheck, parseTime, stamp, walkingText};
  }
})();

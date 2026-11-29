/*
 * Farmington App - shared rules.
 *
 * Plain functions with no screen code, used by both the local mode
 * (store-local.js) and the synced mode (store-firebase.js). Keeping the rules
 * in one place means both modes behave exactly the same, and the automated
 * tests in tests/ can check them.
 *
 * All data here is invented for the demo. Head counts only, never names.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FarmLogic = factory();
})(this, function () {
  "use strict";

  var MAX_PEOPLE = 60;
  var MIN = 60000;
  var STADIUM_ID = "stadium";
  var DRIVERS = ["Driver A", "Driver B"];

  function remaining(r) { return Math.max(0, r.headCount - r.taken); }
  function isDone(r) { return remaining(r) === 0; }

  function clampInt(v, min, max) {
    v = Math.floor(Number(v));
    if (!isFinite(v)) v = min;
    return Math.min(max, Math.max(min, v));
  }

  function cleanDriver(d) { return DRIVERS.indexOf(d) >= 0 ? d : DRIVERS[0]; }

  // Builds a clean H2B ride request from the form. Only these fields are ever
  // saved, so nothing else (like a name) can sneak into the shared database.
  function makeRequest(input, now) {
    return {
      type: "h2b",
      headCount: clampInt(input.headCount, 1, MAX_PEOPLE),
      taken: 0,
      log: [],
      createdAt: now,
      note: String(input.note || "").trim().slice(0, 80)
    };
  }

  function fail(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  // H2B rule: a driver logs `wanted` people picked up on request `r`.
  // Never logs more than are left on the request. Returns the number actually
  // logged and the new values to save. Throws if nobody is left.
  // In synced mode this runs inside a Firestore transaction, so `r` is always
  // the latest saved version, even if another driver tapped at the same moment.
  function applyTake(r, wanted, driver, at) {
    if (!r) throw fail("not-found", "This request no longer exists.");
    var left = remaining(r);
    if (left < 1) throw fail("done", "Nobody is left on this request.");
    wanted = clampInt(wanted, 1, MAX_PEOPLE);
    var n = Math.min(wanted, left);
    return {
      n: n,
      wanted: wanted,
      left: left - n,
      update: {
        taken: r.taken + n,
        log: (r.log || []).concat([{ driver: cleanDriver(driver), n: n, at: at }])
      }
    };
  }

  // ---------- Stadium runs ----------
  // One shared record ("stadium") holds every run of the day:
  //   { driver: "Driver A", dir: "to" or "back", n: 6, at: time }
  // People brought "to" the stadium go into one pool. Runs "back" take people
  // out of that pool, whichever driver brought them.

  function stadiumTotals(doc) {
    var t = { brought: 0, back: 0, waiting: 0, drivers: {} };
    DRIVERS.forEach(function (d) { t.drivers[d] = { to: 0, back: 0 }; });
    ((doc && doc.log) || []).forEach(function (e) {
      var d = t.drivers[e.driver] || (t.drivers[e.driver] = { to: 0, back: 0 });
      if (e.dir === "back") { t.back += e.n; d.back += e.n; }
      else { t.brought += e.n; d.to += e.n; }
    });
    t.waiting = Math.max(0, t.brought - t.back);
    return t;
  }

  // A driver logs a run. Never takes back more people than are waiting.
  // Like applyTake, this runs inside a transaction in synced mode.
  function applyRun(doc, dir, wanted, driver, at) {
    dir = dir === "back" ? "back" : "to";
    wanted = clampInt(wanted, 1, MAX_PEOPLE);
    var waiting = stadiumTotals(doc).waiting;
    var n = wanted;
    if (dir === "back") {
      if (waiting < 1) throw fail("all-back", "Everyone is already back. Nobody is waiting.");
      n = Math.min(wanted, waiting);
    }
    var log = ((doc && doc.log) || []).concat([{ driver: cleanDriver(driver), dir: dir, n: n, at: at }]);
    return {
      n: n,
      wanted: wanted,
      dir: dir,
      waiting: dir === "back" ? waiting - n : waiting + n,
      doc: { type: "stadium", log: log }
    };
  }

  // Removes the most recent run, to fix a wrong tap.
  function applyUndoRun(doc) {
    var log = ((doc && doc.log) || []).slice();
    if (!log.length) throw fail("empty", "There is no run to undo.");
    var removed = log.pop();
    return { removed: removed, doc: { type: "stadium", log: log } };
  }

  // Sample data. Fixed ids ("seed-1" ..., "stadium") so two phones seeding at
  // the same time write the same documents instead of creating duplicates.
  // The stadium starts with 14 brought, 6 driven back, so 8 still waiting.
  function seedRequests(now) {
    var ago = function (m) { return now - m * MIN; };
    var list = [
      { type: "h2b", headCount: 6, taken: 6, note: "Early shift crew", createdAt: ago(70),
        log: [{ driver: "Driver B", n: 6, at: ago(60) }] },
      { type: "h2b", headCount: 5, taken: 2, note: "", createdAt: ago(12),
        log: [{ driver: "Driver A", n: 2, at: ago(3) }] },
      { type: "h2b", headCount: 3, taken: 0, note: "Two bag carts", createdAt: ago(2), log: [] }
    ];
    list.forEach(function (r, i) { r.id = "seed-" + (i + 1); });
    list.push({ id: STADIUM_ID, type: "stadium", log: [
      { driver: "Driver A", dir: "to", n: 8, at: ago(95) },
      { driver: "Driver B", dir: "to", n: 6, at: ago(88) },
      { driver: "Driver A", dir: "back", n: 4, at: ago(9) },
      { driver: "Driver B", dir: "back", n: 2, at: ago(4) }
    ] });
    return list;
  }

  // ---------- Trip timer (kept on each driver's own phone) ----------

  // 754000 ms -> "12:34", 3723000 ms -> "1:02:03".
  function formatDuration(ms) {
    var total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    var h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, sec = total % 60;
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return h ? h + ":" + pad(m) + ":" + pad(sec) : m + ":" + pad(sec);
  }

  // Finished trips for one driver that ended on the same calendar day as `now`.
  function tripsToday(trips, driver, now) {
    var day = new Date(now).toDateString();
    return (trips || []).filter(function (t) {
      return t.driver === driver && new Date(t.end).toDateString() === day;
    });
  }

  // How many trips and the average trip time.
  function tripStats(trips) {
    var n = trips.length;
    if (!n) return { count: 0, avgMs: 0 };
    var sum = trips.reduce(function (a, t) { return a + (t.end - t.start); }, 0);
    return { count: n, avgMs: Math.round(sum / n) };
  }

  return {
    formatDuration: formatDuration,
    tripsToday: tripsToday,
    tripStats: tripStats,
    MAX_PEOPLE: MAX_PEOPLE,
    STADIUM_ID: STADIUM_ID,
    DRIVERS: DRIVERS,
    stadiumTotals: stadiumTotals,
    applyRun: applyRun,
    applyUndoRun: applyUndoRun,
    remaining: remaining,
    isDone: isDone,
    makeRequest: makeRequest,
    applyTake: applyTake,
    seedRequests: seedRequests,
    fail: fail
  };
});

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

  // One 14-passenger vehicle: a run never carries more than 14 people.
  var MAX_PEOPLE = 14;
  var MIN = 60000;
  var STADIUM_ID = "stadium";
  // One vehicle, one driver. Older runs may still say "Driver A" or "Driver B".
  var DRIVER = "Driver";

  function clampInt(v, min, max) {
    v = Math.floor(Number(v));
    if (!isFinite(v)) v = min;
    return Math.min(max, Math.max(min, v));
  }


  function fail(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  // ---------- Stadium runs ----------
  // One shared record ("stadium") holds every run of the day:
  //   { driver: "Driver", dir: "to" or "back", n: 6, at: time }
  // People brought "to" the stadium go into one pool. Runs "back" take people
  // out of that pool.

  function stadiumTotals(doc) {
    var t = { brought: 0, back: 0, waiting: 0 };
    ((doc && doc.log) || []).forEach(function (e) {
      if (e.dir === "back") t.back += e.n;
      else t.brought += e.n;
    });
    t.waiting = Math.max(0, t.brought - t.back);
    return t;
  }

  // The driver logs a run: at most 14 people, and never more back than are waiting.
  // In synced mode this runs inside a Firestore transaction, so `doc` is always
  // the latest saved version, even if another phone tapped at the same moment.
  function applyRun(doc, dir, wanted, at) {
    dir = dir === "back" ? "back" : "to";
    wanted = clampInt(wanted, 1, MAX_PEOPLE);
    var waiting = stadiumTotals(doc).waiting;
    var n = wanted;
    if (dir === "back") {
      if (waiting < 1) throw fail("all-back", "Everyone is already back. Nobody is waiting.");
      n = Math.min(wanted, waiting);
    }
    var log = ((doc && doc.log) || []).concat([{ driver: DRIVER, dir: dir, n: n, at: at }]);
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

  // When the game's runs started and ended, for the top of the recap.
  // Start: the first run to the stadium. End: the run back that brought the
  // last people home. If people are still waiting, there is no end yet.
  function gameTimes(doc) {
    var log = (doc && doc.log) || [];
    var start = null, end = null, waiting = 0;
    log.forEach(function (e) {
      if (e.dir === "back") {
        waiting = Math.max(0, waiting - e.n);
        if (waiting === 0 && start !== null) end = e.at;
      } else {
        if (start === null) start = e.at;
        waiting += e.n;
        end = null;
      }
    });
    return { start: start, end: end };
  }

  // A new game: the stadium record with no runs. Used for the live test.
  function emptyStadium() {
    return [{ id: STADIUM_ID, type: "stadium", log: [] }];
  }

  // Sample data. A fixed id ("stadium") so two phones seeding at the same
  // time write the same record instead of creating duplicates.
  // Starts with 14 brought, 6 driven back, so 8 still waiting.
  function seedRequests(now) {
    var ago = function (m) { return now - m * MIN; };
    return [{ id: STADIUM_ID, type: "stadium", log: [
      { driver: DRIVER, dir: "to", n: 8, at: ago(95) },
      { driver: DRIVER, dir: "to", n: 6, at: ago(70) },
      { driver: DRIVER, dir: "back", n: 4, at: ago(9) },
      { driver: DRIVER, dir: "back", n: 2, at: ago(4) }
    ] }];
  }

  return {
    MAX_PEOPLE: MAX_PEOPLE,
    STADIUM_ID: STADIUM_ID,
    DRIVER: DRIVER,
    stadiumTotals: stadiumTotals,
    applyRun: applyRun,
    applyUndoRun: applyUndoRun,
    gameTimes: gameTimes,
    emptyStadium: emptyStadium,
    seedRequests: seedRequests,
    fail: fail
  };
});

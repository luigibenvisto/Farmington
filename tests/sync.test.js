/*
 * Automated checks for the sync and counting rules.
 * Run with:  node --test tests/sync.test.js
 *
 * Uses the real store code (store-firebase.js, store-local.js, logic.js)
 * against the fake Firestore in fake-firestore.js. Each "phone" below is a
 * separate fake client connected to one shared fake backend.
 */
"use strict";
var test = require("node:test");
var assert = require("node:assert/strict");
var L = require("../logic.js");
var FB = require("../store-firebase.js");
var Local = require("../store-local.js");
var Fake = require("./fake-firestore.js");

var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms || 5); }); };

function memoryStorage() {
  var m = {};
  return { getItem: function (k) { return k in m ? m[k] : null; }, setItem: function (k, v) { m[k] = String(v); } };
}

// Makes one simulated phone: a fake Firestore client plus the real synced store.
function phone(backend, extra) {
  var c = backend.client();
  var onlineFns = [], offlineFns = [], visibleFns = [];
  var p = { client: c, data: [], status: null, notices: [], errors: [], shows: [] };
  p.store = FB.createFirebaseStore(c, c.initializeFirestore(), {
    storage: memoryStorage(),
    isOnline: c.isOnline,
    onOnline: function (fn) { onlineFns.push(fn); },
    onOffline: function (fn) { offlineFns.push(fn); },
    onVisible: function (fn) { visibleFns.push(fn); },
    isVisible: function () { return true; },
    live: extra && extra.live,
    readOnly: extra && extra.readOnly
  });
  p.goOffline = function () { c.setOnline(false); offlineFns.forEach(function (f) { f(); }); };
  p.comeBack = function () { visibleFns.forEach(function (f) { f(); }); };
  p.goOnline = function () { c.setOnline(true); onlineFns.forEach(function (f) { f(); }); };
  p.find = function (id) { return p.data.filter(function (r) { return r.id === id; })[0]; };
  p.waiting = function () { return L.stadiumTotals(p.find("stadium")).waiting; };
  p.store.start({
    onData: function (list) { p.data = list; p.shows.push(L.stadiumTotals(list.filter(function (r) { return r.id === "stadium"; })[0]).waiting); },
    onStatus: function (s) { p.status = s; },
    onNotice: function (m) { p.notices.push(m); },
    onError: function (e) { p.errors.push(e); }
  });
  return p;
}

// Two phones on a freshly seeded backend.
async function twoPhones() {
  var backend = Fake.createBackend();
  var a = phone(backend), b = phone(backend);
  // The first phone sees the empty database and seeds it. Wait until both
  // phones have the record (a slow machine can take longer than a few ms).
  for (var i = 0; i < 100 && !(a.find("stadium") && b.find("stadium")); i++) await wait(5);
  await wait(5);
  return { backend: backend, a: a, b: b };
}

// ---------- Pure rules ----------

test("seed data: only the stadium record, 14 brought, 6 back, 8 waiting", function () {
  var seed = L.seedRequests(Date.now());
  assert.deepEqual(seed.map(function (r) { return r.id; }), ["stadium"]);
  var t = L.stadiumTotals(seed[0]);
  assert.deepEqual([t.brought, t.back, t.waiting], [14, 6, 8]);
});

test("stadium: with 3 waiting, a run back of 6 logs only 3", function () {
  var doc = L.applyRun(null, "to", 6, 1).doc;
  doc = L.applyRun(doc, "back", 3, 2).doc;
  var r = L.applyRun(doc, "back", 6, 3);
  assert.equal(r.n, 3);
  assert.equal(r.wanted, 6);
  assert.equal(r.waiting, 0);
  assert.equal(L.stadiumTotals(r.doc).back, 6);
});

test("stadium: people brought go into one pool; runs back take them out", function () {
  var doc = null;
  var r1 = L.applyRun(doc, "to", 6, 1); doc = r1.doc;
  var r2 = L.applyRun(doc, "to", 4, 2); doc = r2.doc;
  assert.equal(r2.waiting, 10);
  var r3 = L.applyRun(doc, "back", 7, 3); doc = r3.doc;
  assert.equal(r3.n, 7);
  assert.equal(r3.waiting, 3);
  var r4 = L.applyRun(doc, "back", 5, 4); doc = r4.doc;
  assert.equal(r4.n, 3, "never drives back more than are waiting");
  assert.equal(r4.waiting, 0);
  var t = L.stadiumTotals(doc);
  assert.deepEqual([t.brought, t.back, t.waiting], [10, 10, 0]);
  assert.throws(function () { L.applyRun(doc, "back", 1, 5); }, { code: "all-back" });
  assert.equal(L.applyRun(doc, "to", 2, 6).doc.log.pop().driver, "Driver");
});

test("one 14-passenger van: a run never carries more than 14", function () {
  var r = L.applyRun(null, "to", 20, 1);
  assert.equal(r.n, 14);
  var doc = L.applyRun(r.doc, "to", 14, 2).doc;
  assert.equal(L.stadiumTotals(doc).waiting, 28, "the pool can grow past 14 over several runs");
  var back = L.applyRun(doc, "back", 30, 3);
  assert.equal(back.n, 14);
  assert.equal(back.waiting, 14);
});

test("stadium: undo removes the most recent run", function () {
  var doc = L.applyRun(null, "to", 6, 1).doc;
  doc = L.applyRun(doc, "back", 2, 2).doc;
  var u = L.applyUndoRun(doc);
  assert.deepEqual([u.removed.driver, u.removed.dir, u.removed.n], ["Driver", "back", 2]);
  assert.equal(L.stadiumTotals(u.doc).waiting, 6);
  assert.throws(function () { L.applyUndoRun({ log: [] }); }, { code: "empty" });
});

test("isConfigured spots the placeholder config", function () {
  assert.equal(FB.isConfigured({ apiKey: "PASTE_API_KEY_HERE", authDomain: "PASTE_X", projectId: "PASTE_X", appId: "PASTE_X" }), false);
  assert.equal(FB.isConfigured({ apiKey: "AIza123", authDomain: "x.firebaseapp.com", projectId: "x", appId: "1:2:web:3" }), true);
  assert.equal(FB.isConfigured(undefined), false);
});

// ---------- Live sync between phones ----------

test("empty database is seeded once, even when two phones open it together", async function () {
  var t = await twoPhones();
  assert.equal(t.a.data.length, 1);
  assert.equal(t.b.data.length, 1);
  assert.equal(t.a.waiting(), 8);
  assert.equal(t.b.waiting(), 8);
});

test("stadium: phone A logs 6 out, phone B shows 14 waiting and logs 10 back", async function () {
  var t = await twoPhones();
  var res = await t.a.store.run("to", 6);
  assert.equal(res.waiting, 14);
  await wait();
  assert.equal(t.b.waiting(), 14);
  await t.b.store.run("back", 10);
  await wait();
  assert.equal(t.a.waiting(), 4);
  await t.a.store.undoRun();
  await wait();
  assert.equal(t.b.waiting(), 14, "undo on one phone shows on the other");
});

test("stadium: two phones log the last 8 back at the same moment, the pool never goes below 0", async function () {
  var t = await twoPhones();
  var results = await Promise.allSettled([
    t.a.store.run("back", 8),
    t.b.store.run("back", 8)
  ]);
  var ok = results.filter(function (r) { return r.status === "fulfilled"; });
  var bad = results.filter(function (r) { return r.status === "rejected"; });
  assert.equal(ok.length, 1);
  assert.equal(ok[0].value.n, 8);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.code, "all-back");
  await wait();
  var tot = L.stadiumTotals(t.a.find("stadium"));
  assert.deepEqual([tot.brought, tot.back, tot.waiting], [14, 14, 0]);
});

// ---------- Offline ----------

test("offline: a stadium run waits on the phone and syncs safely when back", async function () {
  var t = await twoPhones();
  t.b.goOffline();
  await wait();
  assert.equal(t.b.status.offline, true);
  var queued = await t.b.store.run("back", 8);
  assert.equal(queued.queued, true);
  assert.equal(t.b.status.pending, 1);
  await t.a.store.run("back", 5);
  t.b.goOnline();
  await wait(30);
  await t.b.store._flush();
  await wait();
  assert.equal(t.b.status.pending, 0);
  assert.equal(t.a.waiting(), 0);
  assert.equal(L.stadiumTotals(t.a.find("stadium")).back, 14);
  assert.match(t.b.notices.join(" "), /only 3 of 8/);
  t.a.goOffline();
  await assert.rejects(t.a.store.undoRun(), { code: "offline" });
});

test("offline: reset is refused with a clear message", async function () {
  var t = await twoPhones();
  t.a.goOffline();
  await assert.rejects(t.a.store.reset(), { code: "offline" });
});

// ---------- Reset ----------

test("reset clears everything, removes old data and reseeds, on every phone", async function () {
  var t = await twoPhones();
  await t.a.store.run("back", 8);
  // An old record left over from an earlier version of the demo.
  var c = t.backend.client();
  var db = c.initializeFirestore();
  await c.setDoc(c.doc(db, FB.COLLECTION, "old-h2b"), { type: "h2b", headCount: 3 });
  await wait(10);
  assert.equal(t.b.data.length, 2);
  assert.equal(t.b.waiting(), 0);
  await t.b.store.reset();
  await wait(10);
  assert.deepEqual(t.a.data.map(function (r) { return r.id; }), ["stadium"]);
  assert.equal(t.a.waiting(), 8);
});

// ---------- Local mode ----------

test("local mode: seeds, logs runs, caps runs back, undoes and resets in this browser only", async function () {
  var data = [];
  var s = Local.createLocalStore({ storage: memoryStorage() });
  var status;
  s.start({ onData: function (l) { data = l; }, onStatus: function (x) { status = x; } });
  assert.equal(status.mode, "local");
  var waiting = function () { return L.stadiumTotals(data.filter(function (r) { return r.id === "stadium"; })[0]).waiting; };
  assert.equal(data.length, 1);
  assert.equal(waiting(), 8);
  await s.run("to", 4);
  assert.equal(waiting(), 12);
  var back = await s.run("back", 20);
  assert.equal(back.n, 12, "20 asked: 14 seats, 12 waiting, so 12");
  assert.equal(waiting(), 0);
  await assert.rejects(s.run("back", 1), { code: "all-back" });
  await s.undoRun();
  assert.equal(waiting(), 12);
  await s.reset();
  assert.equal(data.length, 1);
  assert.equal(waiting(), 8);
});

// ---------- Live test: start and end times, sign-in roles, empty start ----------

test("game times: start is the first run out, end is the run that brought the last people back", function () {
  var t = L.gameTimes;
  assert.deepEqual(t(null), { start: null, end: null });
  assert.deepEqual(t({ log: [] }), { start: null, end: null });
  var log = [
    { dir: "to", n: 8, at: 100 }, { dir: "to", n: 6, at: 200 },
    { dir: "back", n: 10, at: 900 }
  ];
  assert.deepEqual(t({ log: log }), { start: 100, end: null }, "4 still waiting: not ended");
  log.push({ dir: "back", n: 4, at: 1000 });
  assert.deepEqual(t({ log: log }), { start: 100, end: 1000 });
  log.push({ dir: "to", n: 3, at: 1100 });
  assert.deepEqual(t({ log: log }), { start: 100, end: null }, "more people out: open again");
});

test("roles: drivers and viewers come from the access lists, any letter case", function () {
  var access = { drivers: ["Luigi@Example.com", "driver2@example.com"], viewers: ["ben@example.com"] };
  assert.equal(FB.roleFor(access, "luigi@example.com"), "driver");
  assert.equal(FB.roleFor(access, " BEN@example.com "), "viewer");
  assert.equal(FB.roleFor(access, "stranger@example.com"), null);
  assert.equal(FB.roleFor(null, "ben@example.com"), null);
  assert.equal(FB.roleFor({ drivers: "not a list" }, "x@example.com"), null);
});

test("roles: readRole reads farmingtonAccess/people", async function () {
  var backend = Fake.createBackend();
  var c = backend.client();
  await c.setDoc(c.doc(c._db, "farmingtonAccess", "people"), { drivers: ["a@example.com"], viewers: ["b@example.com"] });
  assert.equal(await FB.readRole(c, c._db, "a@example.com"), "driver");
  assert.equal(await FB.readRole(c, c._db, "b@example.com"), "viewer");
  assert.equal(await FB.readRole(c, c._db, "c@example.com"), null);
});

test("live test: a new database starts at zero, and a new game clears the count", async function () {
  var backend = Fake.createBackend();
  var a = phone(backend, { live: true });
  await wait(20);
  assert.deepEqual(a.find("stadium").log, []);
  await a.store.run("to", 5);
  await wait(20);
  assert.equal(a.waiting(), 5);
  await a.store.reset();
  await wait(20);
  assert.deepEqual(a.find("stadium").log, []);
  assert.equal(Object.keys(backend.docs).filter(function (k) { return k.indexOf("farmingtonAccess") === 0; }).length, 0);
});

test("live test: reset leaves the access list alone", async function () {
  var backend = Fake.createBackend();
  var a = phone(backend, { live: true });
  await a.client.setDoc(a.client.doc(a.client._db, "farmingtonAccess", "people"), { drivers: ["a@example.com"] });
  await wait(20);
  await a.store.reset();
  await wait(20);
  assert.ok(backend.docs["farmingtonAccess/people"], "access list still there");
});

test("live test: a viewer never writes, not even the first record", async function () {
  var backend = Fake.createBackend();
  var v = phone(backend, { live: true, readOnly: true });
  await wait(20);
  assert.equal(Object.keys(backend.docs).length, 0);
  assert.equal(v.waiting(), 0);
  var d = phone(backend, { live: true });
  await wait(20);
  await d.store.run("to", 7);
  await wait(20);
  assert.equal(v.waiting(), 7, "the viewer follows the count live");
});

test("sign out: stop() ends the live updates", async function () {
  var backend = Fake.createBackend();
  var a = phone(backend, { live: true }), b = phone(backend, { live: true });
  await wait(20);
  b.store.stop();
  await a.store.run("to", 4);
  await wait(20);
  assert.equal(a.waiting(), 4);
  assert.equal(b.waiting(), 0, "stopped phone no longer updates");
});

// ---------- Live updates that must not need a refresh ----------

test("a viewer whose live updates stopped (locked phone) catches up when the page is back on screen", async function () {
  var backend = Fake.createBackend();
  var d = phone(backend, { live: true }), v = phone(backend, { live: true, readOnly: true });
  await wait(20);
  v.client._freezeListeners();
  await d.store.run("to", 6);
  await wait(20);
  assert.equal(v.waiting(), 0, "frozen listener: still the old count");
  v.comeBack();
  await wait(20);
  assert.equal(v.waiting(), 6, "back on screen: the new count, no reload");
  await d.store.run("to", 2);
  await wait(20);
  assert.equal(v.waiting(), 8, "and live updates flow again");
});

test("the server check fills in a missed update even if the listener stays stuck", async function () {
  var backend = Fake.createBackend();
  var d = phone(backend, { live: true }), v = phone(backend, { live: true, readOnly: true });
  await wait(20);
  v.client._freezeListeners();
  await d.store.run("to", 5);
  await wait(20);
  assert.equal(v.waiting(), 0);
  // what the 20 second timer does
  var fs = v.client;
  var snap = await fs.getDocsFromServer(fs.collection(fs._db, "farmingtonDemo"));
  assert.equal(snap.docs.length, 1);
  await v.store.refresh();
  assert.equal(v.waiting(), 5);
});

test("a server check with no signal is quiet, not an error", async function () {
  var backend = Fake.createBackend();
  var v = phone(backend, { live: true, readOnly: true });
  await wait(20);
  v.client.setOnline(false);
  await v.store.refresh();
  assert.equal(v.errors.length, 0);
});

test("two drivers' phones log at the same moment: both runs count", async function () {
  var backend = Fake.createBackend();
  var a = phone(backend, { live: true }), b = phone(backend, { live: true });
  await wait(20);
  await Promise.all([a.store.run("to", 5), b.store.run("to", 4)]);
  await wait(20);
  assert.equal(a.waiting(), 9);
  assert.equal(b.waiting(), 9);
});

// ---------- The driver's own screen ----------
// On Luigi's phone the live update for the driver's own run came one run late,
// so the driver's tally stayed one run behind. These tests make the live
// updates late on purpose and check what the driver's screen is given.

test("driver's screen: right after each run, also when live updates come late", async function () {
  var backend = Fake.createBackend();
  var d = phone(backend, { live: true });
  await wait(20);
  d.client.setLag(true);
  await d.store.run("to", 6);
  assert.equal(d.waiting(), 6, "first run shows at once");
  assert.equal(d.find("stadium").log.length, 1, "first run is in the list");
  await d.store.run("to", 4);
  assert.equal(d.waiting(), 10);
  await d.store.run("back", 3);
  assert.equal(d.waiting(), 7, "return shows at once");
  await wait(30);
  assert.equal(d.waiting(), 7, "the late update doesn't pull the tally back");
  await d.store.undoRun();
  assert.equal(d.waiting(), 10, "undo shows at once");
  await wait(30);
  assert.equal(d.waiting(), 10);
  await d.store.reset();
  assert.equal(d.waiting(), 0, "new game shows at once");
  await wait(30);
  assert.equal(d.waiting(), 0, "the old count doesn't come back");
  assert.equal(d.find("stadium").log.length, 0);
});

test("driver's screen matches the viewer's after a mix of runs", async function () {
  var backend = Fake.createBackend();
  var d = phone(backend, { live: true }), v = phone(backend, { live: true, readOnly: true });
  await wait(20);
  d.client.setLag(true);
  for (var x of [["to", 5], ["to", 3], ["back", 4], ["to", 2], ["back", 6]]) await d.store.run(x[0], x[1]);
  await wait(30);
  assert.equal(d.waiting(), 0);
  assert.equal(v.waiting(), 0);
  assert.deepEqual(d.find("stadium").log, v.find("stadium").log);
});

test("a run saved on a slow connection whose answer got lost is counted once, not twice", async function () {
  var backend = Fake.createBackend();
  var d = phone(backend, { live: true });
  await wait(20);
  d.client.loseNextAnswer();
  var res = await d.store.run("to", 6);
  assert.equal(res.queued, true, "the phone didn't hear back, so it keeps the run to send again");
  await d.store._flush();
  await wait(20);
  assert.equal(d.waiting(), 6, "sent again, but counted once");
  assert.equal(d.find("stadium").log.length, 1);
});

test("the same run sent twice is counted once", function () {
  var r1 = L.applyRun(null, "to", 6, 1, "run-1");
  var r2 = L.applyRun(r1.doc, "to", 6, 2, "run-1");
  assert.equal(r2.duplicate, true);
  assert.equal(L.stadiumTotals(r2.doc).waiting, 6);
  var r3 = L.applyRun(r2.doc, "to", 6, 3, "run-2");
  assert.equal(L.stadiumTotals(r3.doc).waiting, 12);
  assert.equal(r3.doc.rev, 2);
});

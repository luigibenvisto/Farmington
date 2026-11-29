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
function phone(backend) {
  var c = backend.client();
  var onlineFns = [], offlineFns = [];
  var p = { client: c, data: [], status: null, notices: [], errors: [] };
  p.store = FB.createFirebaseStore(c, c.initializeFirestore(), {
    storage: memoryStorage(),
    isOnline: c.isOnline,
    onOnline: function (fn) { onlineFns.push(fn); },
    onOffline: function (fn) { offlineFns.push(fn); }
  });
  p.goOffline = function () { c.setOnline(false); offlineFns.forEach(function (f) { f(); }); };
  p.goOnline = function () { c.setOnline(true); onlineFns.forEach(function (f) { f(); }); };
  p.find = function (id) { return p.data.filter(function (r) { return r.id === id; })[0]; };
  p.left = function (id) { return L.remaining(p.find(id || "seed-3")); };
  p.waiting = function () { return L.stadiumTotals(p.find("stadium")).waiting; };
  p.store.start({
    onData: function (list) { p.data = list; },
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
  await wait(20); // first phone sees the empty database and seeds it
  return { backend: backend, a: a, b: b };
}

// ---------- Pure rules ----------

test("applyTake never logs more than are left", function () {
  var r = { headCount: 5, taken: 3, log: [] };
  var res = L.applyTake(r, 4, "Driver A", 1000);
  assert.equal(res.n, 2);
  assert.equal(res.left, 0);
  assert.equal(res.update.taken, 5);
  assert.deepEqual(res.update.log, [{ driver: "Driver A", n: 2, at: 1000 }]);
  assert.throws(function () { L.applyTake({ headCount: 5, taken: 5, log: [] }, 1, "Driver A", 0); }, { code: "done" });
  assert.throws(function () { L.applyTake(null, 1, "Driver A", 0); }, { code: "not-found" });
});

test("makeRequest keeps only head counts and allowed fields (no names)", function () {
  var r = L.makeRequest({ type: "h2b", headCount: 999, note: " hi ", name: "Real Person", phone: "555" }, 1);
  assert.deepEqual(Object.keys(r).sort(), ["createdAt", "headCount", "log", "note", "taken", "type"]);
  assert.equal(r.headCount, L.MAX_PEOPLE);
  assert.equal(L.makeRequest({ type: "game", headCount: 0 }, 1).type, "h2b");
  assert.equal(L.makeRequest({ headCount: 0 }, 1).headCount, 1);
});

test("seed data: 14 brought to the stadium, 6 back, 8 waiting, plus H2B requests", function () {
  var seed = L.seedRequests(Date.now());
  var st = seed.filter(function (r) { return r.id === "stadium"; })[0];
  assert.deepEqual(L.stadiumTotals(st).brought, 14);
  assert.deepEqual(L.stadiumTotals(st).back, 6);
  assert.deepEqual(L.stadiumTotals(st).waiting, 8);
  assert.equal(seed.filter(function (r) { return r.type === "h2b"; }).length, 3);
});

test("stadium: people brought go into one pool; runs back by either driver take them out", function () {
  var doc = null;
  var r1 = L.applyRun(doc, "to", 6, "Driver A", 1); doc = r1.doc;
  var r2 = L.applyRun(doc, "to", 4, "Driver B", 2); doc = r2.doc;
  assert.equal(r2.waiting, 10);
  var r3 = L.applyRun(doc, "back", 7, "Driver B", 3); doc = r3.doc;
  assert.equal(r3.n, 7);
  assert.equal(r3.waiting, 3);
  var r4 = L.applyRun(doc, "back", 5, "Driver A", 4); doc = r4.doc;
  assert.equal(r4.n, 3, "never drives back more than are waiting");
  assert.equal(r4.waiting, 0);
  var t = L.stadiumTotals(doc);
  assert.deepEqual([t.brought, t.back, t.waiting], [10, 10, 0]);
  assert.deepEqual(t.drivers["Driver A"], { to: 6, back: 3 });
  assert.deepEqual(t.drivers["Driver B"], { to: 4, back: 7 });
  assert.throws(function () { L.applyRun(doc, "back", 1, "Driver A", 5); }, { code: "all-back" });
  assert.equal(L.applyRun(doc, "to", 2, "Someone Else", 6).doc.log.pop().driver, "Driver A", "only Driver A or B");
});

test("stadium: undo removes the most recent run", function () {
  var doc = L.applyRun(null, "to", 6, "Driver A", 1).doc;
  doc = L.applyRun(doc, "back", 2, "Driver B", 2).doc;
  var u = L.applyUndoRun(doc);
  assert.deepEqual([u.removed.driver, u.removed.dir, u.removed.n], ["Driver B", "back", 2]);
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
  assert.equal(t.a.data.length, 4);
  assert.equal(t.b.data.length, 4);
  assert.equal(t.a.waiting(), 8);
  assert.equal(t.b.waiting(), 8);
});

test("Driver A logs 3 picked up on an H2B request, Driver B sees it right away", async function () {
  var t = await twoPhones();
  var res = await t.a.store.take("seed-3", 3, "Driver A");
  assert.equal(res.n, 3);
  await wait();
  assert.equal(t.b.left(), 0);
  var log = t.b.find("seed-3").log;
  assert.deepEqual([log[0].driver, log[0].n], ["Driver A", 3]);
});

test("a request sent from one phone appears on the other", async function () {
  var t = await twoPhones();
  await t.a.store.add({ type: "h2b", headCount: 4, note: "" });
  await wait(10);
  assert.equal(t.b.data.length, 5);
});

test("stadium: Driver A brings 6, Driver B's phone shows 14 waiting; B drives 10 back", async function () {
  var t = await twoPhones();
  var res = await t.a.store.run("to", 6, "Driver A");
  assert.equal(res.waiting, 14);
  await wait();
  assert.equal(t.b.waiting(), 14);
  await t.b.store.run("back", 10, "Driver B");
  await wait();
  assert.equal(t.a.waiting(), 4);
  await t.a.store.undoRun();
  await wait();
  assert.equal(t.b.waiting(), 14, "undo on one phone shows on the other");
});

test("stadium: both drivers drive back the last 8 at the same moment, the pool never goes below 0", async function () {
  var t = await twoPhones();
  var results = await Promise.allSettled([
    t.a.store.run("back", 8, "Driver A"),
    t.b.store.run("back", 8, "Driver B")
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

// ---------- Transactions: simultaneous taps ----------

test("two drivers tap at the same moment for all 3 left: one gets 3, the other is told nobody is left", async function () {
  var t = await twoPhones();
  var results = await Promise.allSettled([
    t.a.store.take("seed-3", 3, "Driver A"),
    t.b.store.take("seed-3", 3, "Driver B")
  ]);
  var ok = results.filter(function (r) { return r.status === "fulfilled"; });
  var bad = results.filter(function (r) { return r.status === "rejected"; });
  assert.equal(ok.length, 1);
  assert.equal(ok[0].value.n, 3);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.code, "done");
  assert.ok(t.backend.stats.conflicts >= 1, "the second transaction should have hit a conflict and re-run");
  await wait();
  assert.equal(t.a.find("seed-3").taken, 3);
  assert.equal(t.a.left(), 0);
});

test("two drivers tap 2 each with 3 left: one logs 2, the other is limited to 1", async function () {
  var t = await twoPhones();
  var res = await Promise.all([
    t.a.store.take("seed-3", 2, "Driver A"),
    t.b.store.take("seed-3", 2, "Driver B")
  ]);
  var ns = res.map(function (r) { return r.n; }).sort();
  assert.deepEqual(ns, [1, 2]);
  await wait();
  assert.equal(t.b.find("seed-3").taken, 3);
  assert.equal(t.b.find("seed-3").log.length, 2);
});

test("stress: 8 phones tap at once on the same request, total never goes over", async function () {
  var backend = Fake.createBackend();
  var phones = [];
  for (var i = 0; i < 8; i++) phones.push(phone(backend));
  await wait(20);
  // seed-2 has 5 people, 2 already taken, so 3 left. Everyone tries to take 1 or 2.
  var res = await Promise.allSettled(phones.map(function (p, i) {
    return p.store.take("seed-2", 1 + (i % 2), "Driver " + "AB"[i % 2]);
  }));
  await wait();
  var r = phones[0].find("seed-2");
  var logged = res.filter(function (x) { return x.status === "fulfilled"; })
    .reduce(function (s, x) { return s + x.value.n; }, 0);
  assert.equal(r.taken, 5);
  assert.equal(logged, 3);
  assert.equal(r.log.reduce(function (s, e) { return s + e.n; }, 0), 5);
  res.filter(function (x) { return x.status === "rejected"; }).forEach(function (x) {
    assert.ok(["done", "aborted"].indexOf(x.reason.code) >= 0, "unexpected error " + x.reason.code);
  });
});

// ---------- Offline ----------

test("offline: status says offline, a tap waits on the phone, then syncs safely when back", async function () {
  var t = await twoPhones();
  t.b.goOffline();
  await wait();
  assert.equal(t.b.status.offline, true);

  var queued = await t.b.store.take("seed-3", 3, "Driver B");
  assert.equal(queued.queued, true);
  assert.equal(t.b.status.pending, 1);

  // Meanwhile Driver A, online, takes 2 of the 3.
  await t.a.store.take("seed-3", 2, "Driver A");
  await wait();
  assert.equal(t.a.left(), 1);

  // B comes back: its waiting tap runs as a transaction and is limited to the 1 left.
  t.b.goOnline();
  await wait(30);
  await t.b.store._flush();
  await wait();
  assert.equal(t.b.status.pending, 0);
  assert.equal(t.b.status.offline, false);
  assert.equal(t.a.find("seed-3").taken, 3);
  assert.equal(t.a.left(), 0);
  assert.match(t.b.notices.join(" "), /only 1 of 3/);
});

test("offline: a stadium run waits on the phone and syncs safely when back", async function () {
  var t = await twoPhones();
  t.b.goOffline();
  await wait();
  var queued = await t.b.store.run("back", 8, "Driver B");
  assert.equal(queued.queued, true);
  await t.a.store.run("back", 5, "Driver A");
  t.b.goOnline();
  await wait(30);
  await t.b.store._flush();
  await wait();
  assert.equal(t.a.waiting(), 0);
  assert.equal(L.stadiumTotals(t.a.find("stadium")).back, 14);
  assert.match(t.b.notices.join(" "), /only 3 of 8/);
  t.a.goOffline();
  await assert.rejects(t.a.store.undoRun(), { code: "offline" });
});

test("offline: a new request is kept on the phone and reaches the other phone after reconnect", async function () {
  var t = await twoPhones();
  t.a.goOffline();
  await t.a.store.add({ type: "h2b", headCount: 2, note: "" });
  await wait();
  assert.equal(t.a.data.length, 5, "shows on the offline phone at once");
  assert.equal(t.b.data.length, 4, "not on the other phone yet");
  t.a.goOnline();
  await wait(20);
  assert.equal(t.b.data.length, 5);
});

test("offline: reset is refused with a clear message", async function () {
  var t = await twoPhones();
  t.a.goOffline();
  await assert.rejects(t.a.store.reset(), { code: "offline" });
});

// ---------- Reset ----------

test("reset clears everything and reseeds, on every phone", async function () {
  var t = await twoPhones();
  await t.a.store.add({ type: "h2b", headCount: 2, note: "" });
  await t.a.store.take("seed-3", 3, "Driver A");
  await t.a.store.run("back", 8, "Driver A");
  await wait(10);
  assert.equal(t.b.data.length, 5);
  await t.b.store.reset();
  await wait(10);
  assert.equal(t.a.data.length, 4);
  assert.equal(t.a.left(), 3);
  assert.equal(t.a.waiting(), 8);
  assert.deepEqual(t.a.data.map(function (r) { return r.id; }).sort(),
    ["seed-1", "seed-2", "seed-3", "stadium"]);
});

// ---------- Local mode ----------

test("local mode: seeds, adds, takes and resets in this browser only", async function () {
  var data = [];
  var s = Local.createLocalStore({ storage: memoryStorage() });
  var status;
  s.start({ onData: function (l) { data = l; }, onStatus: function (x) { status = x; } });
  assert.equal(status.mode, "local");
  var waiting = function () { return L.stadiumTotals(data.filter(function (r) { return r.id === "stadium"; })[0]).waiting; };
  assert.equal(waiting(), 8);
  var res = await s.take("seed-3", 5, "Driver B");
  assert.equal(res.n, 3);
  await assert.rejects(s.take("seed-3", 1, "Driver B"), { code: "done" });
  await s.run("to", 4, "Driver A");
  assert.equal(waiting(), 12);
  var back = await s.run("back", 20, "Driver B");
  assert.equal(back.n, 12);
  assert.equal(waiting(), 0);
  await assert.rejects(s.run("back", 1, "Driver A"), { code: "all-back" });
  await s.undoRun();
  assert.equal(waiting(), 12);
  await s.add({ type: "h2b", headCount: 2 });
  assert.equal(data.length, 5);
  await s.reset();
  assert.equal(data.length, 4);
  assert.equal(waiting(), 8);
});

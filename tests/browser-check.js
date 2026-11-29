/*
 * Browser check: runs the real app as two phones side by side.
 * Needs Playwright (a developer tool), so it is optional:
 *   node tests/browser-check.js [folder-for-screenshots]
 *
 * The Firebase files from Google's CDN are swapped for the fake Firestore in
 * fake-firestore.js, shared by both phones. Nothing goes over the network.
 */
"use strict";
var fs = require("fs");
var path = require("path");
var assert = require("assert/strict");
var { chromium } = require("playwright");

var ROOT = path.join(__dirname, "..");
var SHOTS = process.argv[2] || null;
var ORIGIN = "http://farmington.test";
var SDK = "https://www.gstatic.com/firebasejs/12.19.0/";

var FAKE_CONFIG = 'window.FARMINGTON_FIREBASE_CONFIG = { apiKey: "test-key", authDomain: "test.firebaseapp.com",' +
  ' projectId: "test", storageBucket: "test.appspot.com", messagingSenderId: "1", appId: "1:1:web:1" };';

// The fake SDK, shaped like the real firebase-firestore.js module.
var fakeSrc = fs.readFileSync(path.join(__dirname, "fake-firestore.js"), "utf8");
var FAKE_FIRESTORE_MODULE =
  "const FakeFirestore = (function () { var module; " + fakeSrc + "\n return this.FakeFirestore; }).call({});\n" +
  "const top = window.top;\n" +
  "const backend = top.__fakeBackend || (top.__fakeBackend = FakeFirestore.createBackend());\n" +
  "const c = backend.client();\n" +
  "window.__fakeClient = c;\n" +
  ["initializeFirestore", "persistentLocalCache", "persistentMultipleTabManager", "memoryLocalCache",
    "collection", "doc", "onSnapshot", "runTransaction", "writeBatch", "getDocs", "setDoc"]
    .map(function (n) { return "export const " + n + " = c." + n + ";"; }).join("\n");
var FAKE_APP_MODULE = "export function initializeApp(options) { return { options: options }; }";

var HARNESS = '<!doctype html><meta charset="utf-8"><style>body{margin:0;display:flex;gap:12px;background:#888}' +
  'iframe{width:390px;height:1500px;border:0;background:#fff}</style>' +
  '<iframe id="a" src="index.html"></iframe><iframe id="b" src="index.html"></iframe>';

function serveRepo(useFakeFirebase, gstaticHits) {
  return async function (route) {
    var url = new URL(route.request().url());
    if (url.hostname === "www.gstatic.com") {
      gstaticHits.push(url.href);
      if (!useFakeFirebase) return route.abort();
      var body = url.href === SDK + "firebase-app.js" ? FAKE_APP_MODULE
        : url.href === SDK + "firebase-firestore.js" ? FAKE_FIRESTORE_MODULE : null;
      if (!body) return route.abort();
      return route.fulfill({ body: body, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" } });
    }
    if (url.origin !== ORIGIN) return route.abort(); // the app must make no other network calls
    var file = url.pathname === "/" ? "/index.html" : url.pathname;
    if (file === "/harness.html") return route.fulfill({ body: HARNESS, contentType: "text/html" });
    if (useFakeFirebase && file === "/firebase-config.js") {
      return route.fulfill({ body: FAKE_CONFIG, contentType: "text/javascript" });
    }
    var full = path.join(ROOT, file);
    if (!fs.existsSync(full)) return route.fulfill({ status: 404, body: "" });
    var type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(full)] || "text/plain";
    return route.fulfill({ body: fs.readFileSync(full), contentType: type });
  };
}

async function textOf(frame, sel) { return (await frame.textContent(sel)).trim(); }

async function waitText(frame, sel, expected, ms) {
  var start = Date.now();
  while (Date.now() - start < (ms || 5000)) {
    if ((await textOf(frame, sel)).indexOf(expected) >= 0) return Date.now() - start;
    await new Promise(function (r) { setTimeout(r, 20); });
  }
  throw new Error(sel + ' never showed "' + expected + '", last: "' + (await textOf(frame, sel)) + '"');
}

async function syncedTwoPhones(browser) {
  var hits = [];
  var page = await browser.newPage({ viewport: { width: 800, height: 1500 } });
  var errors = [];
  page.on("pageerror", function (e) { errors.push(e.message); });
  page.on("console", function (m) { if (m.type() === "error") errors.push(m.text()); });
  await page.route("**/*", serveRepo(true, hits));
  await page.goto(ORIGIN + "/harness.html");
  await page.waitForFunction(function () { return document.querySelectorAll("iframe").length === 2; });
  var frames = page.frames().filter(function (f) { return f !== page.mainFrame(); });
  var A = frames[0];
  var B = frames[1];
  await waitText(A, "#sync-status", "Live sync on");
  await waitText(B, "#sync-status", "Live sync on");

  // Both phones open on the one screen. Phone B is Driver B.
  await B.check("#form-run input[value='Driver B']", { force: true });
  await waitText(A, "#waiting-total", "8");
  await waitText(B, "#waiting-total", "8");
  console.log("ok  both phones start with 8 still waiting at the stadium");

  // 1. Driver A brings 6 to the stadium -> B sees 14 waiting.
  await A.check("#form-run input[value='to']", { force: true });
  await A.fill("#form-run input[name='n']", "6");
  await A.click("#run-btn");
  var ms = await waitText(B, "#waiting-total", "14");
  console.log("ok  Driver A brought 6; Driver B's screen showed 14 waiting after " + ms + " ms");
  await waitText(B, "#run-log", "Driver A brought 6 people to the stadium");

  // 2. Both drivers bring back 14 at the same moment: one logs it, the other is told everyone is back.
  for (var f of [A, B]) {
    await f.check("#form-run input[value='back']", { force: true });
    await f.fill("#form-run input[name='n']", "14");
  }
  await page.evaluate(function () {
    Array.prototype.forEach.call(document.querySelectorAll("iframe"), function (fr) {
      fr.contentDocument.querySelector("#form-run").requestSubmit();
    });
  });
  await waitText(A, "#waiting-label", "Everyone is back");
  await waitText(B, "#waiting-label", "Everyone is back");
  await new Promise(function (r) { setTimeout(r, 200); });
  var toasts = [await textOf(A, "#toast"), await textOf(B, "#toast")];
  assert.ok(toasts.some(function (t) { return /Everyone is already back/.test(t); }), "one phone is told everyone is back: " + toasts);
  assert.equal(await textOf(A, "#back-total"), "20");
  console.log("ok  simultaneous runs back: the pool stopped at 0 and back total is 20");
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "two-phones-synced.png") });

  // 3. Phone B loses signal and logs a run; it syncs when back.
  await B.check("#form-run input[value='to']", { force: true });
  await B.evaluate(function () {
    Object.defineProperty(navigator, "onLine", { get: function () { return false; }, configurable: true });
    window.__fakeClient.setOnline(false);
    window.dispatchEvent(new Event("offline"));
  });
  await waitText(B, "#sync-status", "Offline, will sync", 4000);
  await B.fill("#form-run input[name='n']", "3");
  await B.click("#run-btn");
  await waitText(B, "#sync-status", "1 waiting");
  console.log("ok  offline run saved on phone B ('1 waiting')");
  await B.evaluate(function () {
    Object.defineProperty(navigator, "onLine", { get: function () { return true; }, configurable: true });
    window.__fakeClient.setOnline(true);
    window.dispatchEvent(new Event("online"));
  });
  await waitText(B, "#sync-status", "Live sync on");
  await waitText(A, "#waiting-total", "3");
  console.log("ok  back online: phone B's run reached phone A");

  // 4. Two-tap reset on phone A resets both phones.
  await A.click("#reset-btn");
  await waitText(A, "#reset-btn", "Tap again to reset");
  await A.click("#reset-btn");
  await waitText(A, "#waiting-total", "8");
  await waitText(B, "#waiting-total", "8");
  var count = await page.evaluate(function () {
    return Object.keys(window.__fakeBackend.docs).length;
  });
  assert.equal(count, 1);
  console.log("ok  two-tap reset reseeded the sample data on both phones");

  assert.deepEqual(errors, [], "no errors in the browser console");
  await page.close();
}

async function localMode(browser) {
  var hits = [];
  var page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  var errors = [];
  page.on("pageerror", function (e) { errors.push(e.message); });
  await page.route("**/*", serveRepo(false, hits));
  await page.goto(ORIGIN + "/index.html");
  await waitText(page, "#sync-status", "Local demo mode, not synced");
  await waitText(page, "#waiting-total", "8");
  // Trip timer: start, let it run, complete; the trip shows in today's list and survives a reload.
  await waitText(page, "#trip-summary", "No trips yet today");
  await page.click("#trip-btn");
  await waitText(page, "#trip-btn", "Trip complete");
  await waitText(page, "#trip-clock", "0:02", 4000);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "trip-running.png"), fullPage: true });
  await page.click("#trip-btn");
  await waitText(page, "#trip-btn", "Start trip");
  await waitText(page, "#trip-summary", "1 trip today, avg 0:0");
  await waitText(page, "#trip-log", "Trip done");
  await page.check("#form-run input[value='Driver B']", { force: true });
  await waitText(page, "#trip-summary", "No trips yet today");
  await page.check("#form-run input[value='Driver A']", { force: true });
  await page.reload();
  await waitText(page, "#trip-summary", "1 trip today");
  console.log("ok  trip timer: start, live clock, complete, per driver, kept after reload");
  await page.click("#reset-btn");
  await page.click("#reset-btn");
  await waitText(page, "#trip-summary", "No trips yet today");
  console.log("ok  reset demo clears the trip timer too");
  await waitText(page, "#waiting-total", "8");
  // Going back, the count starts empty and can't go above the 8 waiting.
  await page.check("#form-run input[value='back']", { force: true });
  assert.equal(await page.inputValue("#form-run input[name='n']"), "");
  await page.fill("#form-run input[name='n']", "12");
  assert.equal(await page.inputValue("#form-run input[name='n']"), "8");
  assert.ok(await page.isDisabled("#plus-btn"));
  await page.check("#form-run input[value='to']", { force: true });
  await page.fill("#form-run input[name='n']", "6");
  await page.click("#run-btn");
  await waitText(page, "#waiting-total", "14");
  console.log("ok  return count starts empty and is capped at the people waiting");
  var width = await page.evaluate(function () { return document.documentElement.scrollWidth; });
  assert.equal(width, 390, "no sideways scrolling on a phone");
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "local-mode.png"), fullPage: true });
  assert.deepEqual(hits, [], "local mode never contacts Firebase");
  assert.deepEqual(errors, []);
  console.log("ok  placeholder config: 'Local demo mode, not synced', works, no Firebase requests");
  await page.close();
}

(async function () {
  var browser = await chromium.launch();
  try {
    await localMode(browser);
    await syncedTwoPhones(browser);
    console.log("All browser checks passed.");
  } finally {
    await browser.close();
  }
})().catch(function (e) { console.error("FAILED:", e.message); process.exit(1); });

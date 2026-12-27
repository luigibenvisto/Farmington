// The driver's own screen, signed in to the live test, with live updates
// arriving one change late (as on a phone). Needs jsdom: npm i jsdom.
// Run with:  node tests/driver-screen-check.js
const { JSDOM, VirtualConsole } = require("jsdom");
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, ".."), LAG = process.argv[2] !== "nolag";
const Fake = require(path.join(ROOT, "tests/fake-firestore.js"));
const backend = Fake.createBackend();
const users = { "luigi@example.com": "a", "ben@example.com": "b" };
let html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
html = html.replace(/<script src="([^"]+)"><\/script>/g, (m, f) =>
  (f === "app.js" ? "<script>window.FarmFirebaseStore.loadSdk = window.__loadSdk;</script>" : "") +
  "<script>" + fs.readFileSync(path.join(ROOT, f), "utf8") + "</script>");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const errs = [], fails = [];
const check = (got, want, what) => { const ok = got === want; if (!ok) fails.push(what + ": shows " + got + ", should be " + want); console.log((ok ? "ok   " : "FAIL ") + what + ": " + got); };
function fakeAuth() { let user = null; const cbs = [];
  return { getAuth: () => ({}), onAuthStateChanged: (a, cb) => { cbs.push(cb); setTimeout(() => cb(user), 0); },
    signInWithEmailAndPassword: (a, e, p) => users[e] === p ? (user = { email: e }, setTimeout(() => cbs.forEach(c => c(user)), 0), Promise.resolve()) : Promise.reject({ code: "auth/invalid-credential" }),
    signOut: () => { user = null; cbs.forEach(c => c(null)); return Promise.resolve(); }, sendPasswordResetEmail: () => Promise.resolve() }; }
function phone(name) {
  const vc = new VirtualConsole(); vc.on("jsdomError", e => { if (!/scrollTo/.test(e.message)) errs.push(name + ": " + e.message); });
  const c = backend.client();
  const dom = new JSDOM(html, { runScripts: "dangerously", url: "http://x.test/", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) { w.__loadSdk = () => Promise.resolve({ app: { initializeApp: () => ({}) }, fs: c, auth: fakeAuth() }); } });
  const w = dom.window, d = w.document, $ = s => d.querySelector(s), t = s => $(s).textContent.trim();
  return { w, d, $, t, c,
    runs: () => d.querySelectorAll("#run-log .run-row").length,
    login: async (e, p) => { const f = $("#form-login"); f.elements.email.value = e; f.elements.password.value = p; f.requestSubmit(); await sleep(150); },
    log: async (dir, n) => { const r = $(`#form-run input[value='${dir}']`); r.checked = true; r.dispatchEvent(new w.Event("change", { bubbles: true }));
      const i = $("#form-run input[name='n']"); i.value = String(n); i.dispatchEvent(new w.Event("input", { bubbles: true }));
      $("#form-run").requestSubmit(); await sleep(120); } };
}
(async () => {
  await backend.client().setDoc({ path: "farmingtonAccess/people" }, { drivers: ["luigi@example.com"], viewers: ["ben@example.com"] });
  const D = phone("driver"), V = phone("viewer");
  await sleep(100);
  await D.login("luigi@example.com", "a"); await V.login("ben@example.com", "b");
  if (LAG) D.c.setLag(true);
  await D.log("to", 6);
  check(D.t("#waiting-total"), "6", "driver after 6 out"); check(D.runs(), 1, "driver's list after the first run");
  await D.log("to", 4);
  check(D.t("#waiting-total"), "10", "driver after 4 more"); check(D.runs(), 2, "driver's list after the second run");
  await D.log("back", 3);
  check(D.t("#waiting-total"), "7", "driver after 3 back"); check(D.t("#back-total"), "3", "driver's brought back");
  D.$("[data-action='undo-run']").click(); await sleep(120);
  check(D.t("#waiting-total"), "10", "driver after undo"); check(D.runs(), 2, "driver's list after undo");
  D.$("#reset-btn").click(); D.$("#reset-btn").click(); await sleep(200);
  check(D.t("#waiting-total"), "0", "driver after Start a new game"); check(D.runs(), 0, "driver's list after new game");
  await D.log("to", 2);
  check(D.t("#waiting-total"), "2", "driver after 2 out in the new game");
  await sleep(100);
  check(V.t("#waiting-total"), D.t("#waiting-total"), "viewer matches driver");
  if (errs.length) console.log("ERRORS", errs);
  console.log(fails.length ? fails.length + " WRONG" : "DRIVER SCREEN OK"); process.exit(fails.length || errs.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

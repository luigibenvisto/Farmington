/*
 * Farmington App - the screen.
 *
 * This file only draws the screen and reacts to taps. The data lives in a
 * "store": either the synced Firebase store (store-firebase.js) or the local
 * store (store-local.js) when firebase-config.js still has placeholders.
 * Whenever the store says the data changed, we redraw.
 *
 * All data is invented for the demo. Head counts only, never names.
 */
(function () {
  "use strict";

  var L = window.FarmLogic;
  var SETTINGS_KEY = "farmingtonApp.settings.v5";
  var TRIPS_KEY = "farmingtonApp.trips.v1";

  // Per-phone choice: which driver uses this phone. Not shared between phones.
  var settings = loadSettings();
  // The shared data, as last sent by the store.
  var docs = [];
  var store = null;
  var els = {};
  var resetTimer, offlineTimer, tripTick;
  // Trip timer: kept on this phone only. active is keyed by driver, done is a list of finished trips.
  var trips = loadTrips();

  // ---------- Per-phone settings ----------

  function loadSettings() {
    var s = { driver: "Driver A" };
    try { Object.assign(s, JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}); } catch (e) { /* defaults */ }
    if (L.DRIVERS.indexOf(s.driver) < 0) s.driver = "Driver A";
    return s;
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ }
  }

  function loadTrips() {
    var t = { active: {}, done: [] };
    try { Object.assign(t, JSON.parse(localStorage.getItem(TRIPS_KEY)) || {}); } catch (e) { /* defaults */ }
    if (!t.active || typeof t.active !== "object") t.active = {};
    if (!Array.isArray(t.done)) t.done = [];
    return t;
  }

  function saveTrips() {
    trips.done = trips.done.slice(-200); // keep the phone's list small
    try { localStorage.setItem(TRIPS_KEY, JSON.stringify(trips)); } catch (e) { /* ignore */ }
  }

  // ---------- Helpers ----------

  function $(sel, root) { return (root || document).querySelector(sel); }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function clockTime(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function people(n) { return n + (n === 1 ? " person" : " people"); }

  function stadiumDoc() {
    return docs.filter(function (r) { return r.id === L.STADIUM_ID; })[0] || null;
  }

  function waitingNow() { return L.stadiumTotals(stadiumDoc()).waiting; }

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { els.toast.classList.remove("show"); }, 3000);
  }

  // ---------- The run form ----------
  // The head count starts empty every time. Going back, it can never be more
  // than the people still waiting; going to the stadium, never more than 60.

  function formDir() { return els.formRun.elements.dir.value; } // "to", "back" or ""

  function maxPeople() { return formDir() === "back" ? waitingNow() : L.MAX_PEOPLE; }

  // Reads the typed number, keeps it between 0 and the limit, and writes it back.
  // 0 shows as an empty box.
  function readCount() {
    var input = els.formRun.elements.n;
    var v = parseInt(input.value, 10);
    if (isNaN(v) || v < 1) v = 0;
    var max = maxPeople();
    var capped = v > max;
    if (capped) v = max;
    var text = v ? String(v) : "";
    if (input.value !== text) input.value = text;
    return { n: v, capped: capped };
  }

  function clearForm() {
    els.formRun.elements.n.value = "";
    els.formRun.querySelectorAll("input[name='dir']").forEach(function (r) { r.checked = false; });
  }

  function updateForm(capped) {
    var f = els.formRun.elements;
    var waiting = waitingNow();
    var input = f.n;

    // Nobody waiting: "Back to Farmington" can't be picked.
    els.dirBack.disabled = waiting < 1;
    if (waiting < 1 && els.dirBack.checked) els.dirBack.checked = false;

    var dir = formDir();
    var max = maxPeople();
    input.max = String(max);
    var c = readCount();
    els.plusBtn.disabled = !dir || c.n >= max;

    if (!dir) els.runHint.textContent = "Pick where you are going first.";
    else if (dir === "back") {
      els.runHint.textContent = (capped || c.capped)
        ? "Only " + people(waiting) + " waiting. You can bring back up to " + waiting + "."
        : people(waiting) + " waiting. You can bring back up to " + waiting + ".";
    } else els.runHint.textContent = "";
    els.runHint.classList.toggle("warn", !!(capped || c.capped));

    els.runBtn.disabled = !dir || c.n < 1;
    els.runBtn.textContent = !dir ? "Pick where you are going"
      : c.n < 1 ? "Enter how many people"
      : settings.driver + (dir === "back" ? " brought back " + people(c.n) + " to Farmington"
        : " brought " + people(c.n) + " to the stadium");
  }

  // ---------- Status label (Local / Live / Offline) ----------

  function showStatus(s) {
    var label = els.syncStatus;
    clearTimeout(offlineTimer);
    if (s.mode === "local") {
      label.className = "sync-status local";
      label.textContent = "Local demo mode, not synced";
    } else if (s.mode === "problem") {
      label.className = "sync-status broken";
      label.textContent = "Sync problem, not saving";
    } else if (s.mode === "broken") {
      label.className = "sync-status broken";
      label.textContent = "Not connected. Reload when online";
    } else if (s.offline || s.pending) {
      // Wait a moment before saying "Offline", so a normal start-up doesn't flash it.
      var text = "Offline, will sync" + (s.pending ? " (" + s.pending + " waiting)" : "");
      var show = function () { label.className = "sync-status offline"; label.textContent = text; };
      if (s.pending || label.classList.contains("offline")) show();
      else offlineTimer = setTimeout(show, 2000);
    } else {
      label.className = "sync-status live";
      label.textContent = "Live sync on";
    }
  }

  // ---------- Drawing ----------

  function renderDriver() {
    els.formRun.querySelectorAll("input[name='driver']").forEach(function (r) {
      r.checked = r.value === settings.driver;
    });
  }

  // The stadium count: one shared pool for every driver.
  function renderStadium() {
    var doc = stadiumDoc();
    var t = L.stadiumTotals(doc);
    els.waitingTotal.textContent = t.waiting;
    els.broughtTotal.textContent = t.brought;
    els.backTotal.textContent = t.back;

    var allBack = t.brought > 0 && t.waiting === 0;
    els.waitingBox.classList.toggle("all-back", allBack);
    els.waitingLabel.textContent = allBack ? "Everyone is back. No need to wait."
      : t.brought ? (t.waiting === 1 ? "person still at the stadium" : "people still at the stadium")
      : "Nobody brought to the stadium yet";

    els.driverSplit.textContent = L.DRIVERS.map(function (d) {
      var x = t.drivers[d];
      return d + ": brought " + x.to + ", brought back " + x.back;
    }).join(" · ");

    var log = ((doc && doc.log) || []).slice().reverse();
    els.runCount.textContent = log.length ? log.length + (log.length === 1 ? " run" : " runs") : "";
    els.runLog.innerHTML = store && store.mode === "broken"
      ? '<li class="empty">Could not connect to live sync. Check the connection and reload.</li>'
      : log.length ? log.map(function (e, i) {
        var what = e.dir === "back" ? " brought back " + people(e.n) + " to Farmington"
          : " brought " + people(e.n) + " to the stadium";
        var undo = i === 0 ? '<button type="button" class="link-btn" data-action="undo-run">Undo</button>' : "";
        return '<li class="run-row ' + (e.dir === "back" ? "back" : "to") + '"><span><strong>' + esc(e.driver) +
          "</strong>" + what + ", " + esc(clockTime(e.at)) + "</span>" + undo + "</li>";
      }).join("") : '<li class="empty">No runs yet.</li>';
    updateForm();
  }

  // ---------- Trip timer ----------

  function renderTrip() {
    var active = trips.active[settings.driver];
    var now = Date.now();
    clearInterval(tripTick);
    if (active) {
      els.tripClock.textContent = L.formatDuration(now - active.start);
      els.tripSub.textContent = settings.driver + " trip started " + clockTime(active.start);
      els.tripBtn.textContent = "Trip complete";
      els.tripBtn.className = "btn btn-complete btn-block";
      tripTick = setInterval(function () {
        els.tripClock.textContent = L.formatDuration(Date.now() - active.start);
      }, 1000);
    } else {
      els.tripClock.textContent = L.formatDuration(0);
      els.tripSub.textContent = "Tap Start trip when you leave with riders.";
      els.tripBtn.textContent = "Start trip";
      els.tripBtn.className = "btn btn-start btn-block";
    }

    var today = L.tripsToday(trips.done, settings.driver, now);
    var st = L.tripStats(today);
    els.tripSummary.textContent = st.count
      ? st.count + (st.count === 1 ? " trip" : " trips") + " today, avg " + L.formatDuration(st.avgMs)
      : "No trips yet today";
    els.tripLog.innerHTML = today.slice().reverse().slice(0, 5).map(function (t) {
      return "<li><span>Trip done " + esc(clockTime(t.end)) + "</span>" +
        '<span class="done-dur">' + esc(L.formatDuration(t.end - t.start)) + "</span></li>";
    }).join("");
  }

  function onTripButton() {
    var d = settings.driver;
    var active = trips.active[d];
    if (active) {
      var t = { driver: d, start: active.start, end: Date.now() };
      trips.done.push(t);
      delete trips.active[d];
      toast("Trip complete in " + L.formatDuration(t.end - t.start));
    } else {
      trips.active[d] = { start: Date.now() };
      toast("Trip started");
    }
    saveTrips();
    renderTrip();
  }

  function render() {
    renderDriver();
    renderStadium();
    renderTrip();
  }

  // ---------- Actions ----------

  function logRun() {
    var dir = formDir();
    var c = readCount();
    if (!dir || c.n < 1) { updateForm(); return; }
    var n = c.n;
    els.runBtn.disabled = true;
    els.runBtn.textContent = "Saving...";
    store.run(dir, n, settings.driver).then(function (res) {
      clearForm();
      if (res.queued) toast("No signal. Run saved on this phone, will sync when back online.");
      else if (res.n < res.wanted) toast("Only " + res.n + " were waiting. Logged " + res.n + ". Everyone is back.");
      else if (dir === "back" && res.waiting === 0) toast("Logged. Everyone is back. No need to wait.");
      else toast("Logged. " + people(res.waiting) + " still at the stadium.");
    }, function (e) { toast(e.message); }).then(function () {
      renderStadium();
    });
  }

  function undoRun() {
    store.undoRun().then(function (res) {
      var e = res.removed;
      toast("Removed: " + e.driver + (e.dir === "back" ? " brought back " : " brought ") + people(e.n));
    }, function (e) { toast(e.message); });
  }

  // Two-tap reset: the first tap arms the button, a second tap within 4 seconds resets.
  function onReset() {
    var btn = els.resetBtn;
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.textContent = "Tap again to reset";
      resetTimer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    btn.disabled = true;
    store.reset().then(function () {
      clearForm();
      trips = { active: {}, done: [] };
      saveTrips();
      renderTrip();
      renderStadium();
      window.scrollTo(0, 0);
      toast(store.mode === "sync" ? "Demo reset for every phone" : "Demo reset to sample data");
    }, function (e) { toast(e.message); }).then(function () { btn.disabled = false; });
  }

  function disarm() {
    clearTimeout(resetTimer);
    els.resetBtn.dataset.armed = "";
    els.resetBtn.textContent = "Reset demo";
  }

  // ---------- Picking the store ----------

  function browserHooks() {
    return {
      storage: window.localStorage,
      isOnline: function () { return navigator.onLine !== false; },
      onOnline: function (fn) { window.addEventListener("online", fn); },
      onOffline: function (fn) { window.addEventListener("offline", fn); }
    };
  }

  // A stand-in used only if Firebase is set up but could not be loaded.
  function brokenStore() {
    var no = function () { return Promise.reject(new Error("Not connected. Reload when online.")); };
    return {
      mode: "broken",
      start: function (h) { h.onStatus({ mode: "broken" }); h.onData([]); },
      run: no, undoRun: no, reset: no
    };
  }

  function chooseStore() {
    var FB = window.FarmFirebaseStore;
    var cfg = window.FARMINGTON_FIREBASE_CONFIG;
    if (!FB.isConfigured(cfg)) {
      return Promise.resolve(window.FarmLocalStore.createLocalStore({ storage: window.localStorage, window: window }));
    }
    return Promise.all([
      import(FB.SDK_BASE + "firebase-app.js"),
      import(FB.SDK_BASE + "firebase-firestore.js")
    ]).then(function (sdk) {
      var db = FB.connect(cfg, sdk[0], sdk[1]);
      return FB.createFirebaseStore(sdk[1], db, browserHooks());
    }).catch(function (e) {
      console.error("Firebase failed to load", e);
      return brokenStore();
    });
  }

  // ---------- Wiring ----------

  function init() {
    els = {
      formRun: $("#form-run"),
      dirBack: $("#dir-back"),
      plusBtn: $("#plus-btn"),
      runHint: $("#run-hint"),
      runBtn: $("#run-btn"),
      runLog: $("#run-log"),
      runCount: $("#run-count"),
      waitingBox: $("#waiting-box"),
      waitingTotal: $("#waiting-total"),
      waitingLabel: $("#waiting-label"),
      broughtTotal: $("#brought-total"),
      backTotal: $("#back-total"),
      driverSplit: $("#driver-split"),
      syncStatus: $("#sync-status"),
      resetBtn: $("#reset-btn"),
      tripClock: $("#trip-clock"),
      tripSub: $("#trip-sub"),
      tripBtn: $("#trip-btn"),
      tripSummary: $("#trip-summary"),
      tripLog: $("#trip-log"),
      toast: $("#toast")
    };

    var f = els.formRun;

    // Driver A or B: remembered on this phone. A new driver starts with an empty count.
    f.querySelectorAll("input[name='driver']").forEach(function (r) {
      r.addEventListener("change", function () {
        settings.driver = r.value; saveSettings();
        f.elements.n.value = "";
        updateForm(); renderTrip();
      });
    });

    // Changing direction always empties the count, so nothing carries over.
    f.querySelectorAll("input[name='dir']").forEach(function (r) {
      r.addEventListener("change", function () { f.elements.n.value = ""; updateForm(); });
    });

    // The − and + buttons.
    f.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-stepper] button[data-step]");
      if (!btn || btn.disabled) return;
      var input = f.elements.n;
      var v = (parseInt(input.value, 10) || 0) + Number(btn.dataset.step);
      input.value = v > 0 ? v : "";
      updateForm();
    });

    // Typing: capped straight away, with a note when the number was too high.
    f.elements.n.addEventListener("input", function () {
      var c = readCount();
      updateForm(c.capped);
    });

    f.addEventListener("submit", function (e) {
      e.preventDefault();
      if (store && !els.runBtn.disabled) logRun();
    });

    els.runLog.addEventListener("click", function (e) {
      if (e.target.closest("[data-action='undo-run']") && store) undoRun();
    });

    els.tripBtn.addEventListener("click", onTripButton);

    els.resetBtn.addEventListener("click", function () { if (store) onReset(); });

    render();

    chooseStore().then(function (s) {
      store = s;
      store.start({
        // A change from the other driver can lower the pool; the count box
        // is re-capped on every redraw.
        onData: function (list) { docs = list; renderStadium(); },
        onStatus: showStatus,
        onNotice: toast,
        onError: function (e) {
          // For example the demo rules have expired, or Firebase refused access.
          console.error(e);
          showStatus({ mode: "problem" });
          toast("Sync problem: " + e.message);
        }
      });
    });

    // Keep today's trip list current past midnight.
    setInterval(renderTrip, 30000);
  }

  document.addEventListener("DOMContentLoaded", init);
})();

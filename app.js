/*
 * Farmington App - screens.
 *
 * This file only draws the screens and reacts to taps. The data lives in a
 * "store": either the synced Firebase store (store-firebase.js) or the local
 * store (store-local.js) when firebase-config.js still has placeholders.
 * Whenever the store says the data changed, we redraw.
 *
 * All data is invented for the demo. Head counts only, never names.
 */
(function () {
  "use strict";

  var L = window.FarmLogic;
  var MIN = 60000;
  var SETTINGS_KEY = "farmingtonApp.settings.v4";
  var TRIPS_KEY = "farmingtonApp.trips.v1";

  // Per-phone choices (which screen, which driver). Not shared between phones.
  var settings = loadSettings();
  // The shared request list, as last sent by the store.
  var requests = [];
  // Numbers a driver has dialled on each request's counter, kept across redraws.
  var counters = {};
  var store = null;
  var els = {};
  var resetTimer, offlineTimer, tripTick;
  // Trip timer: kept on this phone only. active is keyed by driver, done is a list of finished trips.
  var trips = loadTrips();

  // ---------- Per-phone settings ----------

  function loadSettings() {
    var s = { view: "driver", driverList: "stadium", driver: "Driver A" };
    try { Object.assign(s, JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}); } catch (e) { /* defaults */ }
    if (L.DRIVERS.indexOf(s.driver) < 0) s.driver = "Driver A";
    if (s.driverList !== "h2b") s.driverList = "stadium";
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

  function ago(ts) {
    var m = Math.round((Date.now() - ts) / MIN);
    return m < 1 ? "just now" : m + " min ago";
  }

  function people(n) { return n + (n === 1 ? " person" : " people"); }

  function title() { return "H2B ride"; }

  function meta(r) { return "Requested " + clockTime(r.createdAt); }

  function h2bRequests() { return requests.filter(function (r) { return r.type === "h2b"; }); }

  function stadiumDoc() {
    return requests.filter(function (r) { return r.id === L.STADIUM_ID; })[0] || null;
  }

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { els.toast.classList.remove("show"); }, 3000);
  }

  function clampInput(input) {
    var min = Number(input.min), max = Number(input.max);
    var v = parseInt(input.value, 10);
    if (isNaN(v)) v = min;
    input.value = Math.min(max, Math.max(min, v));
    return Number(input.value);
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

  function renderView() {
    document.querySelectorAll(".view-toggle button").forEach(function (b) {
      b.setAttribute("aria-selected", b.dataset.view === settings.view ? "true" : "false");
    });
    els.viewRequest.hidden = settings.view !== "request";
    els.viewDriver.hidden = settings.view !== "driver";

    els.sent.hidden = true;

    document.querySelectorAll(".driver-toggle button").forEach(function (b) {
      b.setAttribute("aria-checked", b.dataset.list === settings.driverList ? "true" : "false");
    });
    document.querySelectorAll(".driver-pick button").forEach(function (b) {
      b.setAttribute("aria-checked", b.dataset.driver === settings.driver ? "true" : "false");
    });
    els.stadiumView.hidden = settings.driverList !== "stadium";
    els.h2bView.hidden = settings.driverList !== "h2b";
    updateRunButton();
  }

  function logHTML(r) {
    var log = (r.log || []).slice().reverse(); // newest first
    if (!log.length) return "";
    var shown = log.slice(0, 4).map(function (e) {
      return "<li>" + esc(e.driver) + " took " + e.n + ", " + ago(e.at) + "</li>";
    }).join("");
    var more = log.length > 4 ? "<li>and " + (log.length - 4) + " earlier</li>" : "";
    return '<ul class="item-log">' + shown + more + "</ul>";
  }

  function itemHTML(r) {
    var left = L.remaining(r);
    var value = Math.min(counters[r.id] || left, left);
    var status = r.taken ? "active" : "waiting";
    var html = '<li class="item ' + status + '" data-id="' + esc(r.id) + '">' +
      '<div class="item-top"><div>' +
      '<div class="item-title"><span class="count-pill">' + left + '</span>' + esc(title(r)) + '</div>' +
      '<div class="item-meta">' + esc(meta(r)) + '</div>' +
      '</div><span class="badge ' + status + '">' + (r.taken ? "Partly done" : "Waiting") + '</span></div>';
    html += '<div class="item-meta left-chip">' + left + " of " + r.headCount + " still to go</div>";
    if (r.note) html += '<div class="item-note">' + esc(r.note) + '</div>';
    html += logHTML(r);
    var verb = settings.driver + " picked up";
    html += '<div class="pick-row"><div class="stepper" data-stepper>' +
      '<button type="button" data-step="-1" aria-label="One fewer">−</button>' +
      '<input type="number" inputmode="numeric" min="1" max="' + left + '" value="' + value + '" aria-label="People just taken">' +
      '<button type="button" data-step="1" aria-label="One more">+</button></div>' +
      '<button type="button" class="btn btn-start" data-action="take">' + verb + '</button></div>';
    return html + "</li>";
  }

  function renderDriver() {
    var all = h2bRequests();
    var open = all.filter(function (r) { return !L.isDone(r); })
      .sort(function (a, b) { return a.createdAt - b.createdAt; });
    var done = all.filter(L.isDone).sort(function (a, b) { return b.createdAt - a.createdAt; });

    // Don't redraw the list while a "Saving..." button is showing; it redraws when the save ends.
    var busy = els.openList.querySelector("button[data-action='take'][disabled]");
    if (!busy) {
      els.listCount.textContent = open.length + " open";
      els.openList.innerHTML = store && store.mode === "broken"
        ? '<li class="empty">Could not connect to live sync. Check the connection and reload.</li>'
        : open.length ? open.map(itemHTML).join("") : '<li class="empty">Nothing waiting. Nice work.</li>';
    }

    els.doneSummary.textContent = done.length;
    els.doneList.innerHTML = done.length ? done.map(function (r) {
      return '<li class="item done"><div class="item-title"><span class="count-pill">' + r.headCount + '</span>' +
        esc(title(r)) + '</div><div class="item-meta">' + esc(meta(r)) + '</div>' + logHTML(r) + '</li>';
    }).join("") : '<li class="empty">None yet.</li>';

    renderStadium();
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
      : t.brought ? (t.waiting === 1 ? "person still waiting to come back" : "people still waiting to come back")
      : "Nobody brought to the stadium yet";

    els.driverSplit.textContent = L.DRIVERS.map(function (d) {
      var x = t.drivers[d];
      return d + ": brought " + x.to + ", drove back " + x.back;
    }).join(" · ");

    var log = ((doc && doc.log) || []).slice().reverse();
    els.runCount.textContent = log.length ? log.length + (log.length === 1 ? " run" : " runs") : "";
    els.runLog.innerHTML = log.length ? log.map(function (e, i) {
      var what = e.dir === "back" ? "drove back " : "brought ";
      var where = e.dir === "back" ? "" : " to the stadium";
      var undo = i === 0 ? '<button type="button" class="link-btn" data-action="undo-run">Undo</button>' : "";
      return '<li class="run-row ' + (e.dir === "back" ? "back" : "to") + '"><span><strong>' + esc(e.driver) + "</strong> " +
        what + people(e.n) + where + ', ' + esc(clockTime(e.at)) + "</span>" + undo + "</li>";
    }).join("") : '<li class="empty">No runs yet.</li>';
    updateRunButton();
  }

  // The log button names the driver and the direction, so it is clear who is logging what.
  function updateRunButton() {
    if (!els.formRun) return;
    var f = els.formRun.elements;
    var back = f.dir.value === "back";
    var n = parseInt(f.n.value, 10) || 0;
    els.runBtn.textContent = settings.driver + (back ? " drove back " : " brought ") + people(n) +
      (back ? "" : " to the stadium");
  }

  // ---------- Trip timer ----------

  function listName(list) { return list === "h2b" ? "H2B" : "Stadium"; }

  function renderTrip() {
    var active = trips.active[settings.driver];
    var now = Date.now();
    clearInterval(tripTick);
    if (active) {
      els.tripClock.textContent = L.formatDuration(now - active.start);
      els.tripSub.textContent = listName(active.list) + " trip started " + clockTime(active.start);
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
      return "<li><span>" + esc(listName(t.list)) + " trip, done " + esc(clockTime(t.end)) + "</span>" +
        '<span class="done-dur">' + esc(L.formatDuration(t.end - t.start)) + "</span></li>";
    }).join("");
  }

  function onTripButton() {
    var d = settings.driver;
    var active = trips.active[d];
    if (active) {
      var t = { driver: d, list: active.list, start: active.start, end: Date.now() };
      trips.done.push(t);
      delete trips.active[d];
      toast("Trip complete in " + L.formatDuration(t.end - t.start));
    } else {
      trips.active[d] = { list: settings.driverList, start: Date.now() };
      toast("Trip started");
    }
    saveTrips();
    renderTrip();
  }

  function render() {
    renderView();
    renderDriver();
    renderTrip();
  }

  // ---------- Actions ----------

  function addRequest(input) {
    store.add(input).then(function (r) {
      els.sent.textContent = "Sent to the H2B list: " + people(r.headCount) + ". Drivers can see it now.";
      els.sent.hidden = false;
      toast("Sent to drivers");
    }, function (e) { toast(e.message); });
  }

  function take(li, btn) {
    var id = li.dataset.id;
    var n = parseInt($("input", li).value, 10) || 0;
    if (n < 1) return;
    btn.disabled = true;
    btn.textContent = "Saving...";
    store.take(id, n, settings.driver).then(function (res) {
      delete counters[id];
      if (res.queued) toast("No signal. " + n + " saved on this phone, will sync when back online.");
      else if (res.n < res.wanted) toast("Only " + res.n + " were left. Logged " + res.n + ".");
      else toast(res.n + " logged. " + res.left + " left on this request.");
    }, function (e) {
      toast(e.message);
    }).then(function () {
      btn.disabled = false;
      renderDriver();
    });
  }

  function logRun() {
    var f = els.formRun.elements;
    var dir = f.dir.value === "back" ? "back" : "to";
    var n = clampInput(f.n);
    els.runBtn.disabled = true;
    store.run(dir, n, settings.driver).then(function (res) {
      if (res.queued) toast("No signal. Run saved on this phone, will sync when back online.");
      else if (res.n < res.wanted) toast("Only " + res.n + " were waiting. Logged " + res.n + ". Everyone is back.");
      else if (dir === "back" && res.waiting === 0) toast("Logged. Everyone is back. No need to wait.");
      else toast("Logged. " + people(res.waiting) + " still waiting.");
    }, function (e) { toast(e.message); }).then(function () {
      els.runBtn.disabled = false;
      renderStadium();
    });
  }

  function undoRun() {
    store.undoRun().then(function (res) {
      var e = res.removed;
      toast("Removed: " + e.driver + (e.dir === "back" ? " drove back " : " brought ") + people(e.n));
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
      counters = {};
      trips = { active: {}, done: [] };
      saveTrips();
      renderTrip();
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
      add: no, take: no, run: no, undoRun: no, reset: no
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

  // Remember a driver's counter value so a live update doesn't undo it.
  function rememberCounter(input, value) {
    var li = input.closest("#open-list [data-id]");
    if (li) counters[li.dataset.id] = value;
  }

  function init() {
    els = {
      viewRequest: $("#view-request"),
      viewDriver: $("#view-driver"),
      formH2b: $("#form-h2b"),
      formRun: $("#form-run"),
      runBtn: $("#run-btn"),
      runLog: $("#run-log"),
      runCount: $("#run-count"),
      sent: $("#sent-note"),
      stadiumView: $("#stadium-view"),
      h2bView: $("#h2b-view"),
      waitingBox: $("#waiting-box"),
      waitingTotal: $("#waiting-total"),
      waitingLabel: $("#waiting-label"),
      broughtTotal: $("#brought-total"),
      backTotal: $("#back-total"),
      driverSplit: $("#driver-split"),
      listCount: $("#list-count"),
      openList: $("#open-list"),
      doneList: $("#done-list"),
      doneSummary: $("#done-summary"),
      syncStatus: $("#sync-status"),
      resetBtn: $("#reset-btn"),
      tripClock: $("#trip-clock"),
      tripSub: $("#trip-sub"),
      tripBtn: $("#trip-btn"),
      tripSummary: $("#trip-summary"),
      tripLog: $("#trip-log"),
      toast: $("#toast")
    };

    document.querySelectorAll(".view-toggle button").forEach(function (b) {
      b.addEventListener("click", function () {
        settings.view = b.dataset.view; saveSettings(); renderView(); renderDriver(); window.scrollTo(0, 0);
      });
    });

    document.querySelectorAll(".driver-toggle button").forEach(function (b) {
      b.addEventListener("click", function () {
        settings.driverList = b.dataset.list; saveSettings(); renderView(); renderDriver();
      });
    });

    document.querySelectorAll(".driver-pick button").forEach(function (b) {
      b.addEventListener("click", function () {
        settings.driver = b.dataset.driver; saveSettings(); renderView(); renderDriver(); renderTrip();
      });
    });

    // Steppers, including the ones inside the driver list.
    document.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-stepper] button[data-step]");
      if (!btn) return;
      var input = $("input", btn.closest("[data-stepper]"));
      input.value = (parseInt(input.value, 10) || 0) + Number(btn.dataset.step);
      rememberCounter(input, clampInput(input));
      updateRunButton();
    });
    document.addEventListener("change", function (e) {
      if (e.target.matches("[data-stepper] input")) rememberCounter(e.target, clampInput(e.target));
      updateRunButton();
    });
    document.addEventListener("input", updateRunButton);

    els.formH2b.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!store) return;
      var f = els.formH2b.elements;
      addRequest({ type: "h2b", headCount: clampInput(f.headCount), note: f.note.value });
      f.note.value = "";
    });

    els.formRun.addEventListener("submit", function (e) {
      e.preventDefault();
      if (store && !els.runBtn.disabled) logRun();
    });

    els.runLog.addEventListener("click", function (e) {
      if (e.target.closest("[data-action='undo-run']") && store) undoRun();
    });

    els.openList.addEventListener("click", function (e) {
      var btn = e.target.closest("button[data-action='take']");
      if (btn && store) take(btn.closest("[data-id]"), btn);
    });

    els.tripBtn.addEventListener("click", onTripButton);

    els.resetBtn.addEventListener("click", function () { if (store) onReset(); });

    render();

    chooseStore().then(function (s) {
      store = s;
      store.start({
        onData: function (list) { requests = list; renderDriver(); },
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

    // Keep "2 min ago" up to date, and today's trip list current past midnight.
    setInterval(function () { renderDriver(); renderTrip(); }, 30000);
  }

  document.addEventListener("DOMContentLoaded", init);
})();

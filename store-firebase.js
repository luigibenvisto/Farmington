/*
 * Farmington App - synced mode (Firebase Firestore).
 *
 * Used when firebase-config.js has real values. Every phone listens to the
 * same Firestore collection, so a change on one phone shows on all the others
 * within a second or two.
 *
 * Offers the same functions as store-local.js: start, run, undoRun and reset.
 *
 * How the important parts work:
 * - Live updates: onSnapshot() calls us every time anything in the collection
 *   changes, on any phone.
 * - Safe counting: run() runs inside a Firestore transaction. Firestore reads
 *   the latest stadium record, we check how many are waiting, and the write
 *   only goes through if nobody changed it in between. If someone did,
 *   Firestore re-runs it with the fresh numbers. So two phones tapping at the
 *   same moment can never drive back more people than are waiting.
 * - Weak signal: Firestore keeps a copy of the data on the phone (offline
 *   persistence). A transaction needs the server, so a run logged offline is
 *   kept in a small waiting list on the phone and run (still as a safe
 *   transaction) as soon as the phone is back online.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"));
  else root.FarmFirebaseStore = factory(root.FarmLogic);
})(this, function (L) {
  "use strict";

  // Firebase web SDK, loaded straight from Google's official CDN.
  var SDK_VERSION = "12.19.0";
  var SDK_BASE = "https://www.gstatic.com/firebasejs/" + SDK_VERSION + "/";

  // Name of the Firestore collection that holds the demo data.
  var COLLECTION = "farmingtonDemo";

  // Who may use the live app. One document, farmingtonAccess/people, with two
  // lists of email addresses: "drivers" (can log runs) and "viewers" (can
  // follow the count). Luigi edits it in the Firebase console; the app only
  // reads it. The Firestore rules check the same lists, so the app can't be
  // talked past them.
  var ACCESS_COLLECTION = "farmingtonAccess";
  var ACCESS_DOC = "people";

  // While the page is open and on screen, the app also asks the server for
  // the latest count this often, in case a live update was missed.
  var CHECK_MS = 20000;

  // Where runs logged while offline wait to be sent.
  var QUEUE_KEY = "farmingtonApp.waitingRuns.v3";

  // True when firebase-config.js has been filled in.
  function isConfigured(cfg) {
    if (!cfg || typeof cfg !== "object") return false;
    var keys = ["apiKey", "authDomain", "projectId", "appId"];
    return keys.every(function (k) {
      return typeof cfg[k] === "string" && cfg[k] && cfg[k].indexOf("PASTE_") !== 0;
    });
  }

  // Opens Firebase: the app, Firestore and sign-in.
  // - The data is kept in memory, not in the browser's database (IndexedDB).
  //   On iPhones the browser can quietly close that database while the phone
  //   is locked or the page is in the background, and live updates then stop
  //   until a reload. Runs logged without signal still wait safely on the
  //   phone in our own small list (see QUEUE_KEY).
  // - Long polling instead of a streaming connection: mobile networks and
  //   phone browsers sometimes hold a stream back, so changes only showed
  //   after a refresh. Long polling is a little slower to start but delivers
  //   every change.
  function connect(config, sdk) {
    var app = sdk.app.initializeApp(config);
    var db = sdk.fs.initializeFirestore(app, {
      localCache: sdk.fs.memoryLocalCache(),
      experimentalForceLongPolling: true
    });
    return { app: app, db: db, auth: sdk.auth.getAuth(app) };
  }

  // Loads the three parts of the Firebase SDK the app uses.
  function loadSdk() {
    return Promise.all([
      import(SDK_BASE + "firebase-app.js"),
      import(SDK_BASE + "firebase-firestore.js"),
      import(SDK_BASE + "firebase-auth.js")
    ]).then(function (m) { return { app: m[0], fs: m[1], auth: m[2] }; });
  }

  // "driver", "viewer" or null, from the farmingtonAccess/people lists.
  function roleFor(access, email) {
    email = String(email || "").trim().toLowerCase();
    if (!email || !access) return null;
    var has = function (list) {
      return Array.isArray(list) && list.some(function (x) { return String(x).trim().toLowerCase() === email; });
    };
    if (has(access.drivers)) return "driver";
    if (has(access.viewers)) return "viewer";
    return null;
  }

  // Reads the access lists and returns this person's role.
  function readRole(fs, db, email) {
    return fs.getDoc(fs.doc(db, ACCESS_COLLECTION, ACCESS_DOC)).then(function (snap) {
      return roleFor(snap.exists() ? snap.data() : null, email);
    });
  }

  // Firestore error codes that mean "no connection" rather than a real problem.
  function isConnectionError(e) {
    return !!e && (e.code === "unavailable" || e.code === "deadline-exceeded");
  }

  // fs:   the Firestore functions (from the CDN, or a fake one in tests)
  // db:   the database from connect()
  // opts: { storage, isOnline(), onOnline(fn), onOffline(fn), onVisible(fn),
  //         isVisible(), live, readOnly }
  //   onVisible: called when the page comes back on screen (phone unlocked,
  //   tab or app switched back). The store then listens afresh and asks the
  //   server for the latest count.
  //   live: true for the real test run. A new database then starts with an
  //   empty count instead of the invented sample data, and reset clears it.
  //   readOnly: true for viewers. They never write, not even the first record.
  function createFirebaseStore(fs, db, opts) {
    var col = fs.collection(db, COLLECTION);
    var h = null;
    var fromCache = false;
    var seeded = false;
    var flushing = false;
    var queue = loadQueue();
    var unsubscribe = null;
    var checkTimer = null;
    var shown = [];      // the list last given to the screen
    var known = null;    // the newest stadium record this phone has seen

    function rev(d) { return (d && d.rev) || 0; }
    function newId() { return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10); }

    function loadQueue() {
      try {
        var q = JSON.parse(opts.storage.getItem(QUEUE_KEY));
        if (Array.isArray(q)) return q;
      } catch (e) { /* nothing waiting */ }
      return [];
    }

    function saveQueue() {
      try { opts.storage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch (e) { /* ignore */ }
    }

    function sendStatus() {
      if (!h) return;
      h.onStatus({ mode: "sync", offline: !opts.isOnline() || fromCache, pending: queue.length });
    }

    // Writes the starting data with its fixed id ("stadium"): an empty count
    // for the live test, or the invented sample data for the demo.
    function seedBatch(batch) {
      (opts.live ? L.emptyStadium() : L.seedRequests(Date.now())).forEach(function (r) {
        var data = Object.assign({}, r);
        delete data.id;
        batch.set(fs.doc(db, COLLECTION, r.id), data);
      });
    }

    // The safe "stadium run" step. Also a transaction, on the one "stadium" record.
    function runRun(dir, n, at, id) {
      var ref = fs.doc(db, COLLECTION, L.STADIUM_ID);
      return fs.runTransaction(db, function (tx) {
        return tx.get(ref).then(function (snap) {
          var result = L.applyRun(snap.exists() ? snap.data() : null, dir, n, at, id);
          if (!result.duplicate) tx.set(ref, result.doc);
          return result;
        });
      }).then(function (result) { showOwn(result.doc); return result; });
    }

    // A change this phone just saved: show it straight away. Firestore's live
    // update for it can come late on a phone, and the screen used to stay one
    // run behind until the next change.
    function showOwn(doc) {
      if (!doc || !h) return;
      var d = Object.assign({ id: L.STADIUM_ID }, doc);
      if (known && rev(known) > rev(d)) return;
      known = d;
      h.onData(merge(shown), { fromServer: true, at: Date.now() });
    }

    // Puts the newest stadium record into the list: a late update that is
    // older than what this phone already saw is not allowed to undo it.
    function merge(list) {
      var incoming = list.filter(function (r) { return r.id === L.STADIUM_ID; })[0] || null;
      if (incoming && (!known || rev(incoming) >= rev(known))) known = incoming;
      var others = list.filter(function (r) { return r.id !== L.STADIUM_ID; });
      shown = known ? others.concat([known]) : others;
      return shown;
    }

    function deliver(list, cached) {
      if (!h) return;
      fromCache = cached;
      // Very first visit to an empty database: add the starting data.
      if (!cached && !list.length && !seeded && !opts.readOnly) {
        seeded = true;
        var b = fs.writeBatch(db);
        seedBatch(b);
        b.commit().catch(function (e) { if (h) h.onError(e); });
      }
      h.onData(merge(list), { fromServer: !cached, at: Date.now() });
      sendStatus();
      if (!cached) flush();
    }

    function toList(snap) {
      return snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
    }

    // Live updates: Firestore calls us each time anything in the collection
    // changes, on any phone.
    function listen() {
      if (unsubscribe) unsubscribe();
      unsubscribe = fs.onSnapshot(col, { includeMetadataChanges: true }, function (snap) {
        deliver(toList(snap), snap.metadata.fromCache);
      }, function (e) { if (h) h.onError(e); });
    }

    // Start listening afresh, for example after the phone was locked.
    function refresh() {
      if (h) listen();
    }

    // Ask the server directly for the latest data, in case a live update was
    // missed. A failed check (no signal) is not an error: the next one retries.
    function checkServer() {
      if (!h || !fs.getDocsFromServer) return Promise.resolve();
      return fs.getDocsFromServer(col).then(function (snap) {
        deliver(toList(snap), false);
      }, function (e) {
        if (!isConnectionError(e) && h) h.onError(e);
      });
    }

    function runItem(item) {
      return runRun(item.dir, item.n, item.at, item.id);
    }

    function enqueue(item) {
      item.at = item.at || Date.now();
      queue.push(item);
      saveQueue();
      sendStatus();
      return { queued: true, n: item.n };
    }

    // Sends the runs that waited while offline, one at a time, oldest first.
    function flush() {
      if (flushing || !queue.length || !opts.isOnline()) return Promise.resolve();
      flushing = true;
      var item = queue[0];
      return runItem(item).then(function (result) {
        queue.shift();
        if (h) {
          h.onNotice(result.n < item.n
            ? "Synced: only " + result.n + " of " + item.n + " were still left, so " + result.n + " logged."
            : "Synced: " + result.n + " logged.");
        }
      }, function (e) {
        if (isConnectionError(e)) return "stop"; // still no connection: try again later
        queue.shift();
        if (h) h.onNotice("Could not log " + item.n + ": " + e.message);
      }).then(function (stop) {
        saveQueue();
        flushing = false;
        sendStatus();
        if (stop !== "stop") return flush();
      });
    }

    return {
      mode: "sync",

      start: function (handlers) {
        h = handlers;
        listen();
        opts.onOnline(function () { if (h) { sendStatus(); refresh(); flush(); } });
        opts.onOffline(function () { if (h) sendStatus(); });
        if (opts.onVisible) opts.onVisible(function () { if (h) refresh(); });
        checkTimer = setInterval(function () {
          if (h && opts.isOnline() && (!opts.isVisible || opts.isVisible())) checkServer();
        }, CHECK_MS);
        if (checkTimer.unref) checkTimer.unref(); // tests: don't keep Node running
        sendStatus();
      },

      // Listens again and reads the latest count from the server. Used when
      // the page comes back on screen; the tests call it too.
      refresh: function () { refresh(); return checkServer(); },

      run: function (dir, n) {
        // The id goes with the run everywhere, also into the waiting list, so
        // a run that was saved but whose answer was lost is not counted twice.
        var item = { kind: "run", dir: dir, n: n, id: newId(), at: Date.now() };
        if (!opts.isOnline()) return Promise.resolve(enqueue(item));
        return runRun(dir, n, item.at, item.id).catch(function (e) {
          if (isConnectionError(e)) return enqueue(item);
          throw e;
        });
      },

      undoRun: function () {
        if (!opts.isOnline()) {
          return Promise.reject(L.fail("offline", "Undo needs a connection. Try again when online."));
        }
        var ref = fs.doc(db, COLLECTION, L.STADIUM_ID);
        return fs.runTransaction(db, function (tx) {
          return tx.get(ref).then(function (snap) {
            var result = L.applyUndoRun(snap.exists() ? snap.data() : null);
            tx.set(ref, result.doc);
            return result;
          });
        }).then(function (result) { showOwn(result.doc); return result; });
      },

      // Stops listening, for example when someone signs out.
      stop: function () {
        if (unsubscribe) unsubscribe();
        unsubscribe = null;
        clearInterval(checkTimer);
        checkTimer = null;
        h = null;
      },

      // Deletes every document in the collection and writes the starting data.
      // One batch holds up to 500 changes, plenty for a demo.
      reset: function () {
        if (!opts.isOnline()) {
          return Promise.reject(L.fail("offline", "Reset needs a connection. Try again when online."));
        }
        var ref = fs.doc(db, COLLECTION, L.STADIUM_ID);
        var fresh = null;
        return fs.getDocs(col).then(function (snap) {
          // One transaction: clear the other records and write the starting
          // data with a higher rev, so a late update can't bring the old count back.
          return fs.runTransaction(db, function (tx) {
            return tx.get(ref).then(function (cur) {
              snap.docs.forEach(function (d) { if (d.id !== L.STADIUM_ID) tx.delete(d.ref); });
              var start = (opts.live ? L.emptyStadium() : L.seedRequests(Date.now()))[0];
              fresh = { type: "stadium", log: start.log, rev: L.nextRev(cur.exists() ? cur.data() : null) };
              tx.set(ref, fresh);
            });
          });
        }).then(function () {
          showOwn(fresh);
          queue = []; // waiting runs belonged to the old data
          saveQueue();
          sendStatus();
        });
      },

      // Only for the tests: lets them wait until waiting runs are sent.
      _flush: flush
    };
  }

  return {
    SDK_BASE: SDK_BASE,
    COLLECTION: COLLECTION,
    ACCESS_COLLECTION: ACCESS_COLLECTION,
    ACCESS_DOC: ACCESS_DOC,
    loadSdk: loadSdk,
    roleFor: roleFor,
    readRole: readRole,
    isConfigured: isConfigured,
    connect: connect,
    createFirebaseStore: createFirebaseStore
  };
});

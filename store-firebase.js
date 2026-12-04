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
 *   Firestore re-runs it with the fresh numbers. So two drivers tapping at the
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

  // Opens Firebase: the app, Firestore with offline persistence switched on,
  // and sign-in. If a browser can't keep an offline copy (some private modes),
  // Firestore quietly falls back to memory and the app still works online.
  function connect(config, sdk) {
    var app = sdk.app.initializeApp(config);
    var db = sdk.fs.initializeFirestore(app, {
      localCache: sdk.fs.persistentLocalCache({ tabManager: sdk.fs.persistentMultipleTabManager() })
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
  // opts: { storage, isOnline(), onOnline(fn), onOffline(fn), live }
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
    function runRun(dir, n, driver, at) {
      var ref = fs.doc(db, COLLECTION, L.STADIUM_ID);
      return fs.runTransaction(db, function (tx) {
        return tx.get(ref).then(function (snap) {
          var result = L.applyRun(snap.exists() ? snap.data() : null, dir, n, driver, at);
          tx.set(ref, result.doc);
          return result;
        });
      });
    }

    function runItem(item) {
      return runRun(item.dir, item.n, item.driver, item.at);
    }

    function enqueue(item) {
      item.at = Date.now();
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
        unsubscribe = fs.onSnapshot(col, { includeMetadataChanges: true }, function (snap) {
          if (!h) return;
          fromCache = snap.metadata.fromCache;
          var list = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });

          // Very first visit to an empty database: add the starting data.
          if (!fromCache && !list.length && !seeded && !opts.readOnly) {
            seeded = true;
            var b = fs.writeBatch(db);
            seedBatch(b);
            b.commit().catch(function (e) { if (h) h.onError(e); });
          }

          h.onData(list);
          sendStatus();
          if (!fromCache) flush();
        }, function (e) { if (h) h.onError(e); });

        opts.onOnline(function () { if (h) { sendStatus(); flush(); } });
        opts.onOffline(sendStatus);
        sendStatus();
      },

      run: function (dir, n, driver) {
        var item = { kind: "run", dir: dir, n: n, driver: driver };
        if (!opts.isOnline()) return Promise.resolve(enqueue(item));
        return runRun(dir, n, driver, Date.now()).catch(function (e) {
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
        });
      },

      // Stops listening, for example when someone signs out.
      stop: function () {
        if (unsubscribe) unsubscribe();
        unsubscribe = null;
        h = null;
      },

      // Deletes every document in the collection and writes the starting data.
      // One batch holds up to 500 changes, plenty for a demo.
      reset: function () {
        if (!opts.isOnline()) {
          return Promise.reject(L.fail("offline", "Reset needs a connection. Try again when online."));
        }
        return fs.getDocs(col).then(function (snap) {
          var b = fs.writeBatch(db);
          snap.docs.forEach(function (d) { b.delete(d.ref); });
          seedBatch(b); // a set after a delete in the same batch wins, so seeds come back fresh
          return b.commit();
        }).then(function () {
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

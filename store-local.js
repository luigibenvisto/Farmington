/*
 * Farmington App - local mode.
 *
 * Used when firebase-config.js still has its placeholder values.
 * Runs are saved in this browser only (localStorage), so two phones do
 * NOT see each other's changes. Two tabs on the same computer do stay in step.
 *
 * Every store (local or synced) offers the same functions:
 *   start(handlers)          begin sending the data list to the screen
 *   run(dir, n, driver)      log a stadium run: dir "to" or "back"
 *   undoRun()                remove the most recent stadium run
 *   reset()                  wipe everything and restore the sample data
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./logic.js"));
  else root.FarmLocalStore = factory(root.FarmLogic);
})(this, function (L) {
  "use strict";

  var KEY = "farmingtonApp.stadium.v5";

  // opts.storage: where to save (window.localStorage in the browser)
  // opts.window:  the browser window, to hear changes made in other tabs
  function createLocalStore(opts) {
    var storage = opts.storage;
    var h = null;

    function read() {
      try {
        var list = JSON.parse(storage.getItem(KEY));
        if (Array.isArray(list)) return list;
      } catch (e) { /* missing or broken: start again from the sample data */ }
      var seed = L.seedRequests(Date.now());
      write(seed);
      return seed;
    }

    function write(list) {
      try { storage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* storage blocked: keep going in memory */ }
    }

    function emit() { if (h) h.onData(read()); }

    // Replaces one document with the result of fn(current document).
    function change(id, fn) {
      try {
        var list = read();
        var i = list.map(function (x) { return x.id; }).indexOf(id);
        var result = fn(i >= 0 ? list[i] : null);
        var doc = Object.assign({ id: id }, result.doc);
        if (i >= 0) list[i] = doc; else list.push(doc);
        write(list);
        emit();
        return Promise.resolve(result);
      } catch (e) {
        return Promise.reject(e);
      }
    }

    return {
      mode: "local",

      start: function (handlers) {
        h = handlers;
        h.onStatus({ mode: "local", offline: false, pending: 0 });
        emit();
        if (opts.window) {
          opts.window.addEventListener("storage", function (e) { if (e.key === KEY) emit(); });
        }
      },

      run: function (dir, n, driver) {
        return change(L.STADIUM_ID, function (doc) { return L.applyRun(doc, dir, n, driver, Date.now()); });
      },

      undoRun: function () {
        return change(L.STADIUM_ID, L.applyUndoRun);
      },

      reset: function () {
        write(L.seedRequests(Date.now()));
        emit();
        return Promise.resolve();
      }
    };
  }

  return { createLocalStore: createLocalStore };
});

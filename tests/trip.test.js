// Trip timer rules: node --test tests/trip.test.js
"use strict";
var test = require("node:test");
var assert = require("assert/strict");
var L = require("../logic.js");

test("formatDuration shows m:ss, and h:mm:ss past an hour", function () {
  assert.equal(L.formatDuration(0), "0:00");
  assert.equal(L.formatDuration(9000), "0:09");
  assert.equal(L.formatDuration(754000), "12:34");
  assert.equal(L.formatDuration(3723000), "1:02:03");
  assert.equal(L.formatDuration(-5000), "0:00");
});

test("tripsToday keeps only this driver's trips that ended today", function () {
  var now = new Date(2026, 10, 29, 15, 0).getTime();
  var yesterday = new Date(2026, 10, 28, 15, 0).getTime();
  var trips = [
    { driver: "Driver A", list: "h2b", start: now - 600000, end: now - 300000 },
    { driver: "Driver B", list: "h2b", start: now - 600000, end: now - 300000 },
    { driver: "Driver A", list: "game", start: yesterday - 600000, end: yesterday }
  ];
  var t = L.tripsToday(trips, "Driver A", now);
  assert.equal(t.length, 1);
  assert.equal(t[0].list, "h2b");
});

test("tripStats counts trips and averages their time", function () {
  assert.deepEqual(L.tripStats([]), { count: 0, avgMs: 0 });
  var s = L.tripStats([{ start: 0, end: 600000 }, { start: 0, end: 1200000 }]);
  assert.deepEqual(s, { count: 2, avgMs: 900000 });
});

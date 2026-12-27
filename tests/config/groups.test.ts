import assert from "node:assert/strict";
import { test } from "node:test";
import { applyFile, ConfigError, defaultConfig, prefixLiteral } from "../../src/config/schema.js";

const HOME = "/home/test";

function refusal(file: unknown): string {
  try {
    applyFile(defaultConfig(HOME, "UTC"), file, HOME);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.message;
  }
  assert.fail("the config was accepted");
}

test("groups: no groups key gives {}", () => {
  assert.deepEqual(applyFile(defaultConfig(HOME, "UTC"), {}, HOME).groups, {});
});

test("groups: a prefix starting with ~ is expanded and the * kept", () => {
  const config = applyFile(defaultConfig(HOME, "UTC"), { groups: { Meter: ["~/x*", "/abs/Map/"] } }, HOME);
  assert.deepEqual(config.groups, { Meter: ["/home/test/x*", "/abs/Map/"] });
});

test("groups: the same prefix twice in one group loads", () => {
  const config = applyFile(defaultConfig(HOME, "UTC"), { groups: { Map: ["/x/Map", "/x/Map/"] } }, HOME);
  assert.deepEqual(config.groups, { Map: ["/x/Map", "/x/Map/"] });
});

test("groups: groups not an object is refused naming groups", () => {
  assert.match(refusal({ groups: ["/x"] }), /^groups: /);
});

test("groups: a value that is not an array is refused naming the group", () => {
  assert.match(refusal({ groups: { Map: "/x/Map" } }), /^groups\.Map: /);
});

test("groups: an empty array is refused naming the group", () => {
  assert.match(refusal({ groups: { Map: [] } }), /^groups\.Map: /);
});

test("groups: an empty prefix is refused naming the group", () => {
  assert.match(refusal({ groups: { Map: [""] } }), /^groups\.Map: /);
});

test("groups: a prefix that is not a string is refused naming the group", () => {
  assert.match(refusal({ groups: { Map: [3] } }), /^groups\.Map: /);
});

test("groups: a * anywhere but last is refused naming the group", () => {
  assert.match(refusal({ groups: { Map: ["/x/*/app"] } }), /^groups\.Map: /);
});

test("groups: a relative prefix is refused naming the group", () => {
  assert.match(refusal({ groups: { Map: ["x/Map"] } }), /^groups\.Map: /);
});

test("groups: the name other is refused", () => {
  assert.match(refusal({ groups: { other: ["/x"] } }), /^groups\.other: /);
});

test("groups: the name unknown is refused", () => {
  assert.match(refusal({ groups: { unknown: ["/x"] } }), /^groups\.unknown: /);
});

test("groups: the name home is refused", () => {
  assert.match(refusal({ groups: { home: ["/x"] } }), /^groups\.home: /);
});

test("groups: a name with a slash is refused", () => {
  assert.match(refusal({ groups: { "a/b": ["/x"] } }), /^groups\.a\/b: /);
});

test("groups: an empty name is refused", () => {
  assert.match(refusal({ groups: { "": ["/x"] } }), /^groups\.: /);
});

test("groups: /x/Map in two groups is refused naming both", () => {
  const message = refusal({ groups: { A: ["/x/Map"], B: ["/x/Map"] } });
  assert.match(message, /^groups\.B: /);
  assert.match(message, /"A"/);
  assert.match(message, /"B"/);
});

test("groups: /x/Map and /x/Map/ in two groups are refused as one prefix", () => {
  const message = refusal({ groups: { A: ["/x/Map"], B: ["/x/Map/"] } });
  assert.match(message, /^groups\.B: /);
  assert.match(message, /"A"/);
});

test("groups: /x/Map and /x/Map* in two groups are refused as one prefix", () => {
  const message = refusal({ groups: { A: ["/x/Map"], B: ["/x/Map*"] } });
  assert.match(message, /^groups\.B: /);
  assert.match(message, /"A"/);
});

test("groups: /x/Map and /x/Map/* in two groups are refused as one prefix", () => {
  const message = refusal({ groups: { A: ["/x/Map"], B: ["/x/Map/*"] } });
  assert.match(message, /^groups\.B: /);
  assert.match(message, /"A"/);
});

test("groups: prefixLiteral splits a trailing * off and trims a folder prefix's trailing /", () => {
  assert.deepEqual(prefixLiteral("/x/Meter*"), { literal: "/x/Meter", star: true });
  assert.deepEqual(prefixLiteral("/x/Map/*"), { literal: "/x/Map/", star: true });
  assert.deepEqual(prefixLiteral("/x/Map/"), { literal: "/x/Map", star: false });
  assert.deepEqual(prefixLiteral("/x/Map"), { literal: "/x/Map", star: false });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { addElement, removePart, setAt, setKey } from "../../src/service/json-key.js";

// One key or one element of a JSON text is set, added or removed; every other byte stays, whatever the file's own formatting.

test("a new key goes last, in the file's own indent, and every other byte stays", () => {
  const raw =
    '{\n\t"model": "opus",\n\t"permissions": {"allow": ["Bash(ls:*)"],   "deny": []},\n\t"n": 1e3\n}\n\n';
  assert.equal(
    setKey(raw, "cleanupPeriodDays", 90),
    '{\n\t"model": "opus",\n\t"permissions": {"allow": ["Bash(ls:*)"],   "deny": []},\n\t"n": 1e3,\n\t"cleanupPeriodDays": 90\n}\n\n',
  );
});

test("a key that is there keeps its place: only its value changes", () => {
  assert.equal(
    setKey('{\n  "cleanupPeriodDays" : 30 ,\n  "model": "opus"\n}', "cleanupPeriodDays", 365),
    '{\n  "cleanupPeriodDays" : 365 ,\n  "model": "opus"\n}',
  );
});

test("an object value is written in the file's indent, one level down", () => {
  assert.equal(
    setKey('{\n    "model": "opus"\n}\n', "statusLine", { type: "command", command: "echo" }),
    '{\n    "model": "opus",\n    "statusLine": {\n        "type": "command",\n        "command": "echo"\n    }\n}\n',
  );
});

test("a file on one line stays on one line", () => {
  assert.equal(
    setKey('{"model":"opus"}', "cleanupPeriodDays", 90),
    '{"model":"opus","cleanupPeriodDays":90}',
  );
});

test("an empty object and an empty file's object get a line of their own", () => {
  assert.equal(setKey("{}", "cleanupPeriodDays", 90), '{\n  "cleanupPeriodDays": 90\n}');
  assert.equal(setKey("{\n}\n", "cleanupPeriodDays", 90), '{\n  "cleanupPeriodDays": 90\n}\n');
});

test("removing a key that was added gives back the file byte for byte", () => {
  for (const raw of [
    '{\n\t"a": "x, \\"y\\" }",\n\t"b": [1, {"c": "]"}]\n}\n',
    '{"a":1}',
    '{\r\n  "a": 1\r\n}\r\n',
  ]) {
    assert.equal(setKey(setKey(raw, "statusLine", { type: "command" }), "statusLine", undefined), raw);
  }
});

test("removing the first, a middle and the only key leaves a valid file", () => {
  assert.equal(setKey('{\n  "a": 1,\n  "b": 2\n}', "a", undefined), '{\n  "b": 2\n}');
  assert.equal(setKey('{"a":1,"b":2,"c":3}', "b", undefined), '{"a":1,"c":3}');
  assert.deepEqual(JSON.parse(setKey('{\n  "a": 1\n}\n', "a", undefined)), {});
});

test("a key of the same name deeper in the file is not the one", () => {
  assert.equal(
    setKey('{"env":{"cleanupPeriodDays":1}}', "cleanupPeriodDays", 90),
    '{"env":{"cleanupPeriodDays":1},"cleanupPeriodDays":90}',
  );
});

test("a file that names the key twice is refused, not guessed at", () => {
  assert.throws(() => setKey('{"a":1,"a":2}', "a", 3), /names "a" twice/);
});

test("an element goes to the end of an array, in the array's own layout", () => {
  assert.equal(
    addElement('{\n\t"hooks": {\n\t\t"Stop": [\n\t\t\t{"a": 1}\n\t\t]\n\t}\n}\n', ["hooks", "Stop"], {
      b: 2,
    }),
    '{\n\t"hooks": {\n\t\t"Stop": [\n\t\t\t{"a": 1},\n\t\t\t{\n\t\t\t\t"b": 2\n\t\t\t}\n\t\t]\n\t}\n}\n',
  );
});

test("what is missing on the way to the array is made", () => {
  assert.equal(addElement('{"a":1}', ["hooks", "Stop"], 2), '{"a":1,"hooks":{"Stop":[2]}}');
  assert.equal(addElement('{"hooks":{}}', ["hooks", "Stop"], 2), '{"hooks":{"Stop":[2]}}');
  assert.equal(
    addElement('{\r\n  "hooks": {\r\n    "Stop": []\r\n  }\r\n}', ["hooks", "Stop"], 2),
    '{\r\n  "hooks": {\r\n    "Stop": [\r\n      2\r\n    ]\r\n  }\r\n}',
  );
});

test("an element is not added through a value of another shape or a key named twice", () => {
  assert.throws(() => addElement('{"hooks":[]}', ["hooks", "Stop"], 2), /"hooks" is not an object/);
  assert.throws(() => addElement('{"hooks":{"Stop":{}}}', ["hooks", "Stop"], 2), /"Stop" is not a list/);
  assert.throws(
    () => addElement('{"hooks":{"Stop":[],"Stop":[]}}', ["hooks", "Stop"], 2),
    /names "Stop" twice/,
  );
});

test("one element or one deeper key is taken out, wherever it is", () => {
  assert.equal(removePart('{"a":[ 1, 2,  3 ]}', ["a", 0]), '{"a":[ 2,  3 ]}');
  assert.equal(removePart('{"a":[ 1, 2,  3 ]}', ["a", 2]), '{"a":[ 1, 2 ]}');
  assert.equal(removePart('{"a":[\n  "]"\n]}', ["a", 0]), '{"a":[]}');
  assert.equal(removePart('{"a":{"b":1,"c":[2]}}', ["a", "c"]), '{"a":{"b":1}}');
});

test("a value deeper in the file is replaced and nothing around it moves", () => {
  assert.equal(setAt('{"a": [ {"c" : "x"} ]}', ["a", 0, "c"], 'y"'), '{"a": [ {"c" : "y\\""} ]}');
});

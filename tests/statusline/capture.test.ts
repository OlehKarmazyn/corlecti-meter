import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runStatusLine } from "../../src/statusline/run.js";

// The capture of the status-line entry: literal stdin, a literal clock, a temp folder for the store's place.

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-statusline-"));
  mkdirSync(join(dir, "spool"));
  return dir;
}

async function run(args: string[], stdin: string, now: string): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await runStatusLine({
    args,
    stdin: Buffer.from(stdin),
    now: Date.parse(now),
    out: (text) => {
      out += text;
    },
  });
  return { code, out };
}

test("two windows on stdin append two lines of exactly {at, window, used_pct, resets_at} and print nothing", async () => {
  const dir = home();
  const stdin =
    '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000},"five_hour":{"used_percentage":10,"resets_at":1765300000}}}';
  const result = await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(result, { code: 0, out: "" });
  assert.equal(
    readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"five_hour","used_pct":10,"resets_at":1765300000}\n' +
      '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765500000}\n',
  );
});

test("last.json holds the newest reading per window", async () => {
  const dir = home();
  const stdin =
    '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000},"five_hour":{"used_percentage":10,"resets_at":1765300000}}}';
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "spool", "last.json"), "utf8")), {
    five_hour: { at: "2026-12-09T10:00:00.000Z", used_pct: 10, resets_at: 1765300000 },
    seven_day: { at: "2026-12-09T10:00:00.000Z", used_pct: 42, resets_at: 1765500000 },
  });
});

test("the file is named by the UTC date of the reading", async () => {
  const dir = home();
  const stdin = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}';
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T23:59:59.000Z");
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-10T00:10:00.000Z");
  assert.deepEqual(readdirSync(join(dir, "spool")).sort(), [
    "last.json",
    "limits-2026-12-09.jsonl",
    "limits-2026-12-10.jsonl",
  ]);
});

test("the same reading again within 10 minutes appends nothing", async () => {
  const dir = home();
  const stdin = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}';
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:09:59.999Z");
  assert.equal(
    readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765500000}\n',
  );
});

test("a changed percentage within 10 minutes appends one line", async () => {
  const dir = home();
  await run(
    ["--db", join(dir, "m.db")],
    '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}',
    "2026-12-09T10:00:00.000Z",
  );
  await run(
    ["--db", join(dir, "m.db")],
    '{"rate_limits":{"seven_day":{"used_percentage":43,"resets_at":1765500000}}}',
    "2026-12-09T10:01:00.000Z",
  );
  assert.equal(
    readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765500000}\n' +
      '{"at":"2026-12-09T10:01:00.000Z","window":"seven_day","used_pct":43,"resets_at":1765500000}\n',
  );
});

test("a changed reset within 10 minutes appends one line", async () => {
  const dir = home();
  await run(
    ["--db", join(dir, "m.db")],
    '{"rate_limits":{"five_hour":{"used_percentage":0,"resets_at":1765300000}}}',
    "2026-12-09T10:00:00.000Z",
  );
  await run(
    ["--db", join(dir, "m.db")],
    '{"rate_limits":{"five_hour":{"used_percentage":0,"resets_at":1765318000}}}',
    "2026-12-09T10:01:00.000Z",
  );
  assert.equal(
    readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"five_hour","used_pct":0,"resets_at":1765300000}\n' +
      '{"at":"2026-12-09T10:01:00.000Z","window":"five_hour","used_pct":0,"resets_at":1765318000}\n',
  );
});

test("the same reading 10 minutes later appends one line", async () => {
  const dir = home();
  const stdin = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}';
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:10:00.000Z");
  assert.equal(
    readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765500000}\n' +
      '{"at":"2026-12-09T10:10:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765500000}\n',
  );
});

test("a clock that went back appends the reading again", async () => {
  const dir = home();
  const stdin = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}';
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T09:59:00.000Z");
  assert.equal(readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8").split("\n").length, 3);
});

test("an unreadable last.json is taken as empty: the reading is appended and last.json written again", async () => {
  const dir = home();
  writeFileSync(join(dir, "spool", "last.json"), "{half");
  const stdin = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}';
  const result = await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  assert.equal(result.code, 0);
  assert.equal(
    readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765500000}\n',
  );
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "spool", "last.json"), "utf8")), {
    seven_day: { at: "2026-12-09T10:00:00.000Z", used_pct: 42, resets_at: 1765500000 },
  });
});

test("cwd, transcript_path, session_id, model and spend_limit on stdin reach neither the spool nor last.json", async () => {
  const dir = home();
  const stdin = JSON.stringify({
    session_id: "sess-7c1e",
    transcript_path: "/Users/you/.claude/projects/secret-project/t.jsonl",
    cwd: "/Users/you/code/secret-project",
    model: { id: "claude-opus-4", display_name: "Opus" },
    workspace: { current_dir: "/Users/you/code/secret-project" },
    rate_limits: {
      seven_day: { used_percentage: 42, resets_at: 1765500000 },
      spend_limit: { used_percentage: 150, resets_at: 1765600000 },
    },
  });
  await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  const spool = readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8");
  const last = readFileSync(join(dir, "spool", "last.json"), "utf8");
  // positive control: the reading itself is there
  assert.ok(spool.includes('"used_pct":42'));
  for (const word of ["secret-project", "sess-7c1e", "Users", "opus", "Opus", "spend", "150", "1765600000"]) {
    assert.ok(!spool.includes(word), `spool holds ${word}`);
    assert.ok(!last.includes(word), `last.json holds ${word}`);
  }
});

test("a window without resets_at is appended with resets_at null", async () => {
  const dir = home();
  await run(
    ["--db", join(dir, "m.db")],
    '{"rate_limits":{"five_hour":{"used_percentage":10}}}',
    "2026-12-09T10:00:00.000Z",
  );
  assert.equal(
    readFileSync(join(dir, "spool", "limits-2026-12-09.jsonl"), "utf8"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"five_hour","used_pct":10,"resets_at":null}\n',
  );
});

test("a percentage of 101 is no reading: no line", async () => {
  const dir = home();
  const result = await run(
    ["--db", join(dir, "m.db")],
    '{"rate_limits":{"seven_day":{"used_percentage":101,"resets_at":1765500000}}}',
    "2026-12-09T10:00:00.000Z",
  );
  assert.deepEqual(result, { code: 0, out: "" });
  assert.deepEqual(readdirSync(join(dir, "spool")), []);
});

test("a percentage that is not a number is no reading: no line", async () => {
  const dir = home();
  await run(
    ["--db", join(dir, "m.db")],
    '{"rate_limits":{"seven_day":{"used_percentage":"42","resets_at":1765500000}}}',
    "2026-12-09T10:00:00.000Z",
  );
  assert.deepEqual(readdirSync(join(dir, "spool")), []);
});

test("without a spool folder nothing is created and the exit code is 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-statusline-"));
  const stdin = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}';
  const result = await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(result, { code: 0, out: "" });
  assert.deepEqual(readdirSync(dir), []);
});

test("without --db nothing is captured", async () => {
  const dir = home();
  const stdin = '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}';
  const result = await run([], stdin, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(result, { code: 0, out: "" });
  assert.deepEqual(readdirSync(join(dir, "spool")), []);
});

test("stdin that is not JSON captures nothing and exits 0", async () => {
  const dir = home();
  const result = await run(["--db", join(dir, "m.db")], "not json {", "2026-12-09T10:00:00.000Z");
  assert.deepEqual(result, { code: 0, out: "" });
  assert.deepEqual(readdirSync(join(dir, "spool")), []);
});

test("stdin over 1 MB captures nothing", async () => {
  const dir = home();
  const stdin = `{"pad":"${"x".repeat(1024 * 1024)}","rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}`;
  const result = await run(["--db", join(dir, "m.db")], stdin, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(result, { code: 0, out: "" });
  assert.equal(existsSync(join(dir, "spool", "limits-2026-12-09.jsonl")), false);
});

test("--text prints 7d then 5h, rounded", async () => {
  const result = await run(
    ["--text"],
    '{"rate_limits":{"five_hour":{"used_percentage":9.6,"resets_at":1765300000},"seven_day":{"used_percentage":42.4,"resets_at":1765500000}}}',
    "2026-12-09T10:00:00.000Z",
  );
  assert.deepEqual(result, { code: 0, out: "7d 42% · 5h 10%\n" });
});

test("--text leaves out an absent window", async () => {
  const result = await run(
    ["--text"],
    '{"rate_limits":{"seven_day":{"used_percentage":42,"resets_at":1765500000}}}',
    "2026-12-09T10:00:00.000Z",
  );
  assert.deepEqual(result, { code: 0, out: "7d 42%\n" });
});

test("--text without any window prints nothing", async () => {
  const result = await run(["--text"], '{"model":{"id":"x"}}', "2026-12-09T10:00:00.000Z");
  assert.deepEqual(result, { code: 0, out: "" });
});

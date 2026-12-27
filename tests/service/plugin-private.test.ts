import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renderPlugin } from "../../src/service/plugin.js";

// Any account of the Mac can list the arguments of a running program. The script runs here with a stand-in for the JavaScript
// runner that writes down its arguments and then becomes the real one, so what the menu shows and what `ps` would show are both
// seen. `/usr/bin/tail` is where a line of the job log comes from.

const onMac = { skip: process.platform !== "darwin" };

function refresh(generatedAt: string): { menu: string; args: string } {
  const dir = mkdtempSync(join(tmpdir(), "meter-plugin-ps-"));
  const seen = join(dir, "seen");
  const runner = join(dir, "osascript");
  writeFileSync(runner, `#!/bin/bash\nprintf '%s\\n' "$@" >> "${seen}"\nexec /usr/bin/osascript "$@"\n`);
  chmodSync(runner, 0o755);
  writeFileSync(
    join(dir, "status.json"),
    JSON.stringify({
      schema: "corlecti-meter/status@1",
      generatedAt,
      timezone: "UTC",
      today: { cost_usd: 8, top_projects: [{ name: "zażółć-client", cost_usd: 5, requests: 3 }] },
      last7: { cost_usd: 14 },
      last30: { cost_usd: 14 },
      lastIngestAt: "2026-12-01T12:00:00.000Z",
      rateLimit: null,
      valueMultiple: null,
      mapUrl: null,
      display: {
        title: { metric: "cost", window: "today", second: null },
        windows: ["today"],
        show: ["topProjects", "limits"],
        tokens: "output",
      },
      limits: { fetchedAt: null, windows: [], problem: null },
      warnings: [],
    }),
  );
  writeFileSync(
    join(dir, "last.json"),
    JSON.stringify({ seven_day: { at: "2026-12-01T12:04:00.000Z", used_pct: 71, resets_at: 1796385900 } }),
  );
  writeFileSync(
    join(dir, "sync.err.log"),
    'aliases./work/secret-place: a name must not contain "/" (it would publish a path)\n',
  );
  const script = join(dir, "plugin.sh");
  writeFileSync(
    script,
    renderPlugin(readFileSync("swiftbar/corlecti-meter.1m.sh", "utf8"), {
      node: "/opt/node",
      cli: "/opt/cli.js",
      status: join(dir, "status.json"),
      label: "com.corlecti.meter",
      staleAfterSeconds: 10800,
      logPath: join(dir, "sync.err.log"),
      spool: join(dir, "last.json"),
      lock: join(dir, "meter.lock"),
    }).replaceAll("/usr/bin/osascript", runner),
  );
  const ran = spawnSync("/bin/bash", [script], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: dir, METER_NOW: "2026-12-01T12:05:00Z" },
  });
  assert.equal(ran.status, 0, ran.stderr);
  return { menu: ran.stdout, args: readFileSync(seen, "utf8") };
}

test("the runner of the menu gets no project name and no figure as an argument", onMac, () => {
  const { menu, args } = refresh("2026-12-01T12:00:00.000Z");
  assert.ok(menu.includes("--zażółć-client · $5.00"), menu);
  assert.ok(menu.includes("Plan limits: 7d 71%"), menu);
  assert.ok(args.includes("com.corlecti.meter"), "the control: the stand-in saw the arguments");
  assert.ok(!args.includes("-client"), args.slice(-600));
  assert.ok(!args.includes("1796385900"), args.slice(-600));
});

test("the line of the job log that a late menu names is no argument either", onMac, () => {
  const { menu, args } = refresh("2026-12-01T06:00:00.000Z");
  assert.ok(menu.includes("Settings file has an error"), menu);
  assert.ok(menu.includes("secret-place"), menu);
  assert.ok(!args.includes("secret-place"), args.slice(-600));
});

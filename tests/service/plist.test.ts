import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { renderPlist } from "../../src/service/plist.js";
import { machine, NVM_NODE, recorder, runMeter, writeConfig } from "./helpers.js";

// The plist is read back by macOS's own `plutil` (darwin only), so a malformed file or a wrong type fails here.
const onMac = { skip: process.platform !== "darwin" };

function plutilJson(xml: string): Record<string, unknown> {
  const converted = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
    input: xml,
    encoding: "utf8",
  });
  assert.equal(converted.status, 0, `plutil: ${converted.stderr}`);
  return JSON.parse(converted.stdout) as Record<string, unknown>;
}

/** The plist `meter install` wrote on a temp HOME whose config file says `config`. */
async function installed(config: Record<string, unknown>): Promise<{ home: string; xml: string }> {
  const m = machine();
  writeConfig(m, config);
  const result = await runMeter(m, ["install"], { exec: recorder().exec });
  assert.equal(result.code, 0, result.err);
  const xml = readFileSync(join(m.home, "Library", "LaunchAgents", "com.corlecti.meter.plist"), "utf8");
  return { home: m.home, xml };
}

test("plist runs the absolute nvm node path with a bare PATH", onMac, async () => {
  const { home, xml } = await installed({});
  const plist = plutilJson(xml);
  assert.equal(plist.Label, "com.corlecti.meter");
  assert.deepEqual(plist.ProgramArguments, [
    NVM_NODE,
    "--disable-warning=ExperimentalWarning",
    `${home}/Library/Application Support/corlecti-meter/app/cli.js`,
    "sync",
    "--scheduled",
  ]);
  assert.deepEqual(plist.EnvironmentVariables, { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" });
});

test(
  "plist ticks every 300 s, runs at load, as a Standard process, with logs under Library/Logs",
  onMac,
  async () => {
    const { home, xml } = await installed({ service: { intervalSeconds: 900 } });
    const plist = plutilJson(xml);
    assert.equal(plist.StartInterval, 300);
    assert.equal(plist.RunAtLoad, true);
    assert.equal(plist.ProcessType, "Standard");
    assert.equal(plist.StandardOutPath, `${home}/Library/Logs/corlecti-meter/sync.out.log`);
    assert.equal(plist.StandardErrorPath, `${home}/Library/Logs/corlecti-meter/sync.err.log`);
  },
);

test(
  "without service.intervalSeconds the job still ticks every 300 s (the full sync is hourly inside it)",
  onMac,
  async () => {
    const { xml } = await installed({});
    assert.equal(plutilJson(xml).StartInterval, 300);
  },
);

test("an interval shorter than the tick is the tick", onMac, async () => {
  const { xml } = await installed({ service: { intervalSeconds: 120 } });
  assert.equal(plutilJson(xml).StartInterval, 120);
});

test("a path with XML characters is escaped and the plist stays valid", onMac, () => {
  const xml = renderPlist({
    label: "com.corlecti.meter",
    nodePath: "/opt/a&b/<node>",
    cliPath: '/opt/it\'s "here"/cli.js',
    tickSeconds: 60,
    stdoutPath: "/tmp/out.log",
    stderrPath: "/tmp/err.log",
  });
  assert.deepEqual((plutilJson(xml).ProgramArguments as string[]).slice(0, 1), ["/opt/a&b/<node>"]);
  assert.equal((plutilJson(xml).ProgramArguments as string[])[2], '/opt/it\'s "here"/cli.js');
});

// `npm test` runs the tests through this: node --test with a temp folder of this run as TMPDIR, removed when the run ends,
// whether it passed, failed or was interrupted. Arguments go to node --test as they are.
// `npm run test:light` is the same without the files of HEAVY, for the steps of a change; before a merge everything runs.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";

if (!existsSync("dist/cli.js")) {
  console.error("npm test runs the built program: run `npm run build` first (`npm run gate` does both)");
  process.exit(1);
}

/** They take over 40% of the time of all tests: they copy the tree, start git, a shell or `osascript` many times over. */
const HEAVY = [
  "docs/check-docs",
  "scripts/clips",
  "scripts/demo-store",
  "scripts/export-public",
  "scripts/privacy-check",
  "service/plugin",
  "service/plugin-click",
  "sources/git-fails",
  "sources/hostile-repo",
];

/** The test files that are left; a name of HEAVY that is no file any more stops the run. */
function light() {
  const root = "build/test/tests";
  const heavy = HEAVY.map((name) => join(root, `${name}.test.js`));
  const gone = heavy.filter((file) => !existsSync(file));
  if (gone.length > 0) {
    console.error(`scripts/run-tests.mjs: HEAVY names what is not there: ${gone.join(", ")}`);
    process.exit(1);
  }
  console.log(`light: without ${HEAVY.join(", ")}`);
  return readdirSync(root, { recursive: true })
    .map((name) => join(root, String(name)))
    .filter((file) => file.endsWith(".test.js") && !heavy.includes(file));
}

const given = process.argv.slice(2);
const files = given[0] === "--light" ? light() : given;
const dir = mkdtempSync(join(tmpdir(), "meter-test-"));
const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--test", ...files], {
  stdio: "inherit",
  env: { ...process.env, TMPDIR: dir },
});
// a signal stops the tests; this process stays to remove the folder
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));

child.on("exit", (code, signal) => {
  const remove = () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  try {
    remove();
  } catch {
    // a test stopped half-way can leave a folder it had closed to reading or writing
    spawnSync("chmod", ["-R", "u+rwX", dir]);
    remove();
  }
  process.exitCode = code ?? 128 + constants.signals[signal];
});

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";
import { changeMenuBar, changeTargetProjects } from "../../src/config/write.js";

const HOME = "/home/test";
const BODY = '{"publish":{"boardId":"brd_1"},"planPriceUsd":200}';

function configFile(body = BODY, mode?: number): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "meter-backup-")));
  const path = join(dir, "config.json");
  writeFileSync(path, body);
  if (mode !== undefined) chmodSync(path, mode);
  return path;
}

const modeOf = (path: string): number => statSync(path).mode & 0o777;

test("backup: changeMenuBar copies the exact previous bytes to config.json.bak", () => {
  const path = configFile();
  changeMenuBar(path, (current) => ({ ...current, tokens: "split" }));
  assert.equal(readFileSync(`${path}.bak`, "utf8"), BODY);
});

test("backup: changeTargetProjects copies the exact previous bytes to config.json.bak", () => {
  const path = configFile();
  changeTargetProjects(path, "default", () => ["app"]);
  assert.equal(readFileSync(`${path}.bak`, "utf8"), BODY);
});

test("backup: the copy has the mode of the original", () => {
  const path = configFile(BODY, 0o640);
  changeMenuBar(path, (current) => ({ ...current, tokens: "split" }));
  assert.equal(modeOf(`${path}.bak`), 0o640);
});

test("backup: one generation, the next write replaces the copy", () => {
  const path = configFile();
  changeMenuBar(path, (current) => ({ ...current, tokens: "split" }));
  const second = readFileSync(path, "utf8");
  changeMenuBar(path, (current) => ({ ...current, tokens: "total" }));
  assert.equal(readFileSync(`${path}.bak`, "utf8"), second);
});

test("backup: a symlinked config puts the copy next to the real file, not the link", () => {
  const real = configFile();
  const linkDir = mkdtempSync(join(tmpdir(), "meter-backup-link-"));
  const link = join(linkDir, "config.json");
  symlinkSync(real, link);
  changeMenuBar(link, (current) => ({ ...current, tokens: "split" }));
  assert.equal(readFileSync(`${real}.bak`, "utf8"), BODY);
  assert.deepEqual(readdirSync(linkDir), ["config.json"]);
  assert.equal(lstatSync(link).isSymbolicLink(), true);
});

test("backup: creating a missing file leaves no copy", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-backup-new-"));
  const path = join(dir, "sub", "config.json");
  changeMenuBar(path, (current) => ({ ...current, tokens: "split" }));
  assert.equal(existsSync(`${path}.bak`), false);
});

test("backup: a change that throws leaves no copy", () => {
  const path = configFile();
  assert.throws(
    () =>
      changeMenuBar(path, () => {
        throw new ConfigError("refused");
      }),
    /refused/,
  );
  assert.equal(existsSync(`${path}.bak`), false);
});

test("backup: a projects change that returns null leaves no copy", () => {
  const path = configFile();
  assert.equal(
    changeTargetProjects(path, "default", () => null),
    null,
  );
  assert.equal(existsSync(`${path}.bak`), false);
});

test("backup: a menuBar change that changes nothing leaves the file and no copy", () => {
  const path = configFile('{"menuBar":{"tokens":"split"}}');
  changeMenuBar(path, (current) => ({ ...current, tokens: "split" }));
  assert.equal(readFileSync(path, "utf8"), '{"menuBar":{"tokens":"split"}}');
  assert.equal(existsSync(`${path}.bak`), false);
});

test("backup: a refused file names the copy when it exists", () => {
  const path = configFile("{ not json");
  writeFileSync(`${path}.bak`, BODY);
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.message ===
        `config: ${path} is not valid JSON. A copy from before meter's last change is at ${path}.bak.`,
  );
});

test("backup: a schema error names the copy when it exists", () => {
  const path = configFile('{"menuBar":{"tokens":"most"}}');
  writeFileSync(`${path}.bak`, BODY);
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.message ===
        `menuBar.tokens: expected one of output, split, inOut, total, got "most". A copy from before meter's last change is at ${path}.bak.`,
  );
});

test("backup: a refused file says nothing of a copy when there is none", () => {
  const path = configFile("{ not json");
  assert.throws(
    () => loadConfig({ path, env: { HOME } }),
    (error: unknown) => error instanceof ConfigError && error.message === `config: ${path} is not valid JSON`,
  );
});

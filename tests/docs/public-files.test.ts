import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { OAUTH_USAGE_WORDING } from "../../src/sources/limits/index.js";

// The files a stranger meets first on the public repository: the README, the licence, the package, the agent entry points and
// the GitHub workflows. The literals are the owner's decisions; a change here is a change of what the project promises.

const readme = (): string => readFileSync("README.md", "utf8");
/** The README as a reader sees it: the claim tags of `scripts/check-docs.sh` are HTML comments and render as nothing. */
const rendered = (): string => readme().replace(/ ?<!-- claim: [a-z0-9-]+ -->/g, "");

test("public files: the README opens with what it is for, and says before its first heading that nothing leaves the Mac", () => {
  // the header is centred by a <div> around it and has the mark above the name: lines of HTML are not its words
  const lines = rendered()
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("<"));
  assert.match(lines[0] ?? "", /^# /);
  assert.equal(lines[1], "**See which session emptied your Claude limit.**");
  assert.equal(
    lines[2],
    "A free macOS tool for Claude Code. It also warns you early when the week may not last.",
  );
  assert.ok(lines[3]?.startsWith("🔒 **Stays on your Mac.**"), lines[3]);
  const top = readme().split("\n## ")[0] ?? "";
  assert.ok(top.includes("Nothing leaves your Mac unless you switch it on."));
});

test("public files: the README carries the endpoint wording verbatim", () => {
  assert.ok(rendered().includes(OAUTH_USAGE_WORDING), "the README holds OAUTH_USAGE_WORDING byte for byte");
});

test("public files: README ends with the non-affiliation line", () => {
  assert.ok(
    rendered().endsWith(
      "\nCorlecti Meter is an independent project, not affiliated with or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic, PBC.\n",
    ),
  );
});

const PICTURES = "https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main/docs/img/";

// npm shows the README too and knows no file of the repository; an <img> alone has to work where <picture> does not
test("public files: every picture of the README has its public address, an alt text and, in a <picture>, a dark twin", () => {
  const text = readme();
  const images = [...text.matchAll(/<img\b[^>]*>/g)].map((image) => image[0]);
  assert.ok(images.length >= 4);
  for (const image of images) {
    assert.ok(image.includes(`src="${PICTURES}`), image);
    assert.match(image, / alt="[^"]{40,}"/);
  }
  for (const [picture] of text.matchAll(/<picture>[\s\S]*?<\/picture>/g)) {
    const name = picture.match(/<img\b[^>]*img\/([a-z]+)-light\.(png|webp|svg)"/);
    assert.ok(name, picture);
    assert.ok(
      picture.includes(
        `<source media="(prefers-color-scheme: dark)" srcset="${PICTURES}${name[1]}-dark.${name[2]}">`,
      ),
      picture,
    );
  }
});

test("public files: no picture or clip of docs/img is larger than 2.5 MB, and each is shown by the README", () => {
  const text = readme();
  for (const file of readdirSync("docs/img")) {
    assert.ok(statSync(`docs/img/${file}`).size < 2.5 * 1024 * 1024, file);
    assert.ok(text.includes(`${PICTURES}${file}`), `${file} is not in the README`);
  }
});

// their figures are made up, while the page they draw is real
test("public files: the README says that the figures of its moving pictures are an example", () => {
  assert.match(readme(), /week-light\.svg[\s\S]{0,500}<sub>Example figures of a Max 5x plan\./);
});

test("public files: the README names the session, the command and the fast notice", () => {
  const text = rendered();
  assert.match(text, /^## Which session was it\?$/m);
  assert.ok(text.includes("`corlecti-meter window`"));
  assert.ok(text.includes("when the 5-hour limit burns fast (“+24% in 12 min”)"));
  assert.ok(text.includes("estimates"));
});

test("public files: the README opens with the picture of the window, and calls its figures an example", () => {
  const top = readme().split("\n## ")[0] ?? "";
  assert.match(top, /window-light\.svg[^#]{0,600}<sub>Example figures\. The parts are estimates\.<\/sub>/);
});

test("public files: the README promises of the week what the page can say, and no day or hour", () => {
  const text = rendered();
  assert.match(text, /^## Will the week last\?\n[^#]*week-light\.svg/m);
  assert.ok(text.includes("the limit should last, it will be close, or it may not last"));
  assert.ok(text.includes("[how often it is right](docs/forecast.md)"));
  assert.doesNotMatch(text, /know on sunday|runs? out around|run out \w{3} \d\d:00/i);
});

test("public files: the package and the plugin are described by the same promise", () => {
  const plugin = JSON.parse(readFileSync("skills/.claude-plugin/plugin.json", "utf8"));
  const market = JSON.parse(readFileSync(".claude-plugin/marketplace.json", "utf8"));
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(market.plugins[0].description, plugin.description);
  for (const text of [pkg.description, plugin.description]) {
    assert.match(text, /which session emptied your Claude limit/);
    assert.match(text, /early when the week may not last/);
  }
});

test("public files: CONTRIBUTING says how the pictures are made, build included", () => {
  assert.ok(readFileSync("CONTRIBUTING.md", "utf8").includes("npm run build && node scripts/clips.mjs"));
});

test("public files: the README links the real repository, not a placeholder", () => {
  assert.ok(readme().includes("https://github.com/OlehKarmazyn/corlecti-meter"));
  assert.ok(!readme().includes("<REPO_URL>"));
});

test("public files: LICENSE is MIT with the owner's holder line", () => {
  const license = readFileSync("LICENSE", "utf8");
  assert.match(license, /^MIT License\n/);
  assert.ok(license.includes("\nCopyright (c) 2026 Oleh Karmazyn and contributors\n"));
});

test("public files: package.json names the npm package, both commands and what it ships", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.name, "corlecti-meter");
  assert.deepEqual(pkg.bin, { "corlecti-meter": "dist/cli.js", meter: "dist/cli.js" });
  assert.deepEqual(pkg.files, ["dist", "pricing", "skills", "swiftbar", "THIRD_PARTY_NOTICES"]);
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.repository.url, "git+https://github.com/OlehKarmazyn/corlecti-meter.git");
  assert.equal(pkg.publishConfig.access, "public");
  assert.equal(pkg.scripts.prepublishOnly, "npm run gate");
});

test("public files: the version of package.json is the newest version heading of the changelog", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const headings = [
    ...readFileSync("CHANGELOG.md", "utf8").matchAll(
      /^## \[(\d+\.\d+\.\d+)\] - (?:\d{4}-\d{2}-\d{2}|Unreleased)$/gm,
    ),
  ].map((heading) => heading[1]);
  assert.equal(pkg.version, headings[0]);
});

test("public files: the package installs on macOS only", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.deepEqual(pkg.os, ["darwin"]);
});

test("public files: AGENTS.md is one line that points to CLAUDE.md", () => {
  assert.equal(readFileSync("AGENTS.md", "utf8"), "See [CLAUDE.md](CLAUDE.md).\n");
});

test("public files: CLAUDE.md names no private folder", () => {
  const law = readFileSync("CLAUDE.md", "utf8");
  assert.ok(!law.includes("tasks/"), "tasks/");
  assert.ok(!law.includes("design/"), "design/");
  assert.ok(!law.includes("plans/"), "plans/");
});

/** The jobs of a workflow: each `  name:` line under `jobs:` and the lines up to the next job, as [name, text]. */
function jobs(yaml: string): [string, string][] {
  const lines = yaml.split("\n");
  const start = lines.indexOf("jobs:");
  assert.notEqual(start, -1, "the workflow has a jobs: section");
  const out: [string, string][] = [];
  for (const line of lines.slice(start + 1)) {
    const job = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (job) out.push([job[1] as string, ""]);
    else if (/^\S/.test(line)) break;
    else if (out.length > 0) (out[out.length - 1] as [string, string])[1] += `${line}\n`;
  }
  assert.ok(out.length > 0, "the workflow has at least one job");
  return out;
}

const WORKFLOWS = [".github/workflows/ci.yml", ".github/workflows/release.yml"];

test("public files: the two workflows exist and are the only ones", () => {
  assert.deepEqual(readdirSync(".github/workflows").sort(), ["ci.yml", "release.yml"]);
});

test("public files: every action of a workflow is pinned to a full commit sha with its tag", () => {
  for (const file of WORKFLOWS) {
    const uses = readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => /^\s*-?\s*uses:/.test(line));
    assert.ok(uses.length > 0, file);
    for (const line of uses) {
      assert.match(
        line,
        /uses: (actions\/(?:checkout|setup-node|upload-artifact|download-artifact))@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
        `${file}: ${line}`,
      );
    }
  }
});

test("public files: every workflow sets top-level permissions and guards every job to the public repository", () => {
  for (const file of WORKFLOWS) {
    const yaml = readFileSync(file, "utf8");
    assert.match(yaml, /^permissions:/m, file);
    for (const [name, text] of jobs(yaml)) {
      assert.match(
        text,
        /^ {4}if: github\.repository == 'OlehKarmazyn\/corlecti-meter' && !github\.event\.repository\.private$/m,
        `${file}: job ${name}`,
      );
    }
  }
});

test("public files: id-token: write is in release.yml only", () => {
  assert.ok(readFileSync(".github/workflows/release.yml", "utf8").includes("id-token: write"));
  assert.ok(!readFileSync(".github/workflows/ci.yml", "utf8").includes("id-token"));
});

test("public files: the job that may publish waits for the gate and runs no code of the repository", () => {
  const byName = new Map(jobs(readFileSync(".github/workflows/release.yml", "utf8")));
  const publish = byName.get("publish") ?? "";
  assert.match(publish, /^ {4}needs: gate$/m);
  assert.match(publish, /^ {4}environment: npm$/m);
  assert.doesNotMatch(publish, /actions\/checkout|npm ci|npm run|scripts\//);
  const gate = byName.get("gate") ?? "";
  assert.doesNotMatch(gate, /id-token/);
  assert.ok(gate.includes('git merge-base --is-ancestor "$GITHUB_SHA" origin/main'));
});

test("public files: the release only stages a version on npm, and never publishes it by itself", () => {
  const release = readFileSync(".github/workflows/release.yml", "utf8");
  assert.ok(release.includes('npm stage publish "./corlecti-meter-$version.tgz"'));
  assert.doesNotMatch(release, /npm publish/);
});

test("public files: a tag makes a GitHub release from the changelog, a draft until npm has the version", () => {
  const byName = new Map(jobs(readFileSync(".github/workflows/release.yml", "utf8")));
  const notes = byName.get("release-notes") ?? "";
  assert.match(notes, /^ {4}needs: publish$/m);
  assert.match(notes, /^ {6}contents: write$/m);
  assert.ok(notes.includes("--notes-file release-notes.md --draft"));
  assert.doesNotMatch(notes, /actions\/checkout|id-token|npm ci|npm run|scripts\//);
  // the only job that may write to the repository
  for (const [name, text] of byName) {
    if (name !== "release-notes") assert.doesNotMatch(text, /contents: write/, name);
  }
});

test("public files: ci.yml runs the oldest Node that is allowed, both long-term lines and the newest", () => {
  const oldest = JSON.parse(readFileSync("package.json", "utf8")).engines.node.replace(">=", "");
  assert.ok(
    readFileSync(".github/workflows/ci.yml", "utf8").includes(`node: ["${oldest}.0", "22", "24", "26"]`),
  );
});

test("public files: ci.yml runs the gate, the docs check and the pack smoke on macos-latest", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(ci, /runs-on: macos-latest/);
  assert.ok(ci.includes("npm run gate"));
  assert.ok(ci.includes("scripts/check-docs.sh"));
  assert.ok(ci.includes("scripts/pack-smoke.sh"));
});

/** Every `.json` file under `dir`, walked on disk (the public gate runs in a copy of the tree with no git). */
function jsonFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...jsonFiles(path));
    else if (entry.name.endsWith(".json")) out.push(path);
  }
  return out;
}

/** The string values of a JSON document, keys left out. */
function stringValues(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringValues);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(stringValues);
  return [];
}

// tests/fixtures/ is out of this check: `map-datasets/v1/` holds Corlecti Map's conformance vectors verbatim, ids in their notes included.
test("public files: no string of a JSON file under src/ or docs/ names an internal decision or ticket id", () => {
  const hits: string[] = [];
  for (const file of [...jsonFiles("src"), ...jsonFiles("docs")]) {
    for (const text of stringValues(JSON.parse(readFileSync(file, "utf8")))) {
      if (/\b[RDMO]\d{1,2}\b|METER-\d+/.test(text)) hits.push(`${file}: ${text.slice(0, 80)}`);
    }
  }
  assert.deepEqual(hits, []);
});

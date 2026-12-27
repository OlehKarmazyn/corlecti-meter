import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { projectNames } from "../../src/rollup/names.js";

test("an absolute project root is named by its last path segment", () => {
  const names = projectNames(["/Users/you/Documents/corlecti-map"], [], { aliases: {}, groups: {} });
  assert.equal(names.get("/Users/you/Documents/corlecti-map"), "corlecti-map");
});

test("an alias beats the path and the slug", () => {
  const names = projectNames(
    ["/Users/you/Documents/corlecti-map", "-Users-you-Documents-app"],
    [{ root: "-Users-you-Documents-app", cwd: "/Users/you/Documents/app", count: 5 }],
    {
      aliases: { "/Users/you/Documents/corlecti-map": "Map", "-Users-you-Documents-app": "App" },
      groups: {},
    },
  );
  assert.equal(names.get("/Users/you/Documents/corlecti-map"), "Map");
  assert.equal(names.get("-Users-you-Documents-app"), "App");
});

test("a slug root is named by the most frequent cwd basename of its requests", () => {
  const names = projectNames(
    ["-Users-you-Documents-app"],
    [
      { root: "-Users-you-Documents-app", cwd: "/Users/you/Documents/app", count: 3 },
      { root: "-Users-you-Documents-app", cwd: "/Users/you/Documents/app/web", count: 1 },
      { root: "-Users-you-Documents-app", cwd: "/tmp/other/app", count: 2 },
      { root: "-Volumes-other-Documents-zzz", cwd: "/x/zzz", count: 99 },
    ],
    { aliases: {}, groups: {} },
  );
  assert.equal(names.get("-Users-you-Documents-app"), "app");
});

test("a tie between cwd basenames is broken alphabetically", () => {
  const names = projectNames(
    ["-slug"],
    [
      { root: "-slug", cwd: "/a/zeta", count: 2 },
      { root: "-slug", cwd: "/a/alpha", count: 2 },
    ],
    { aliases: {}, groups: {} },
  );
  assert.equal(names.get("-slug"), "alpha");
});

test("a slug root with no cwd gets project- and 6 hex characters of its sha256", () => {
  const names = projectNames(["-Users-you-Documents-gone"], [], { aliases: {}, groups: {} });
  assert.match(names.get("-Users-you-Documents-gone") as string, /^project-[0-9a-f]{6}$/);
});

test("a null root is named unknown", () => {
  assert.equal(projectNames([null], [], { aliases: {}, groups: {} }).get(null), "unknown");
});

test("no display name contains a slash or the -Users- slug prefix", () => {
  const names = projectNames(
    ["/Users/you/b/c", "-Users-you-b-c", "-Users-you-b-d", null],
    [{ root: "-Users-you-b-d", cwd: "/Users/you/b/d", count: 1 }],
    { aliases: {}, groups: {} },
  );
  for (const name of names.values()) {
    assert.ok(!name.includes("/"), name);
    assert.ok(!name.includes("-Users-"), name);
  }
});

test("the home directory is named home, with or without a trailing slash: no user name on the wire", () => {
  const names = projectNames(["/Users/you", "/Users/you/"], [], { aliases: {}, groups: {} }, "/Users/you");
  assert.equal(names.get("/Users/you"), "home");
  assert.equal(names.get("/Users/you/"), "home");
});

test("a slug root whose cwd is the home directory is named home", () => {
  const names = projectNames(
    ["-Users-you"],
    [{ root: "-Users-you", cwd: "/Users/you", count: 4 }],
    { aliases: {}, groups: {} },
    "/Users/you",
  );
  assert.equal(names.get("-Users-you"), "home");
});

test("an alias still beats home, and a directory under home keeps its own name", () => {
  const names = projectNames(
    ["/Users/you", "/Users/you/app"],
    [],
    { aliases: { "/Users/you": "Personal" }, groups: {} },
    "/Users/you",
  );
  assert.equal(names.get("/Users/you"), "Personal");
  assert.equal(names.get("/Users/you/app"), "app");
});

test("the home folder of another machine's user is named home too: no user name on the wire", () => {
  const names = projectNames(
    ["/home/you", "/Users/you/", "/home/you/app"],
    [],
    { aliases: {}, groups: {} },
    "/var/this-computer",
  );
  assert.equal(names.get("/home/you"), "home");
  assert.equal(names.get("/Users/you/"), "home");
  assert.equal(names.get("/home/you/app"), "app");
});

test("a slug root whose cwd is a Windows path is named after its last folder, a Windows home folder is home", () => {
  const names = projectNames(
    ["C--Users-you-secret", "C--Users-you"],
    [
      { root: "C--Users-you-secret", cwd: "C:\\Users\\you\\secret", count: 1 },
      { root: "C--Users-you", cwd: "C:\\Users\\you", count: 1 },
    ],
    { aliases: {}, groups: {} },
  );
  assert.equal(names.get("C--Users-you-secret"), "secret");
  assert.equal(names.get("C--Users-you"), "home");
});

test("the forms a home folder has under WSL, Git Bash, Fedora Silverblue and Windows are all named home", () => {
  const homes = ["/mnt/c/Users/you", "/c/Users/you", "/var/home/you"];
  const names = projectNames(homes, [], { aliases: {}, groups: {} });
  assert.deepEqual([...names.values()], ["home", "home", "home"]);
  const slugs = projectNames(
    ["a", "b", "c"],
    [
      { root: "c", cwd: "\\\\wsl.localhost\\Ubuntu\\home\\you", count: 1 },
      { root: "a", cwd: "C:/Users/you", count: 1 },
      { root: "b", cwd: "c:\\USERS\\you\\", count: 1 },
    ],
    { aliases: {}, groups: {} },
  );
  assert.deepEqual([...slugs.values()], ["home", "home", "home"]);
});

test("a shared folder beside the homes keeps its name, and a network path is named after its last folder", () => {
  const shared = join("/Users", "Shared");
  assert.equal(projectNames([shared], [], { aliases: {}, groups: {} }).get(shared), "Shared");
  const names = projectNames(["x"], [{ root: "x", cwd: "\\\\srv\\share\\proj", count: 1 }], {
    aliases: {},
    groups: {},
  });
  assert.equal(names.get("x"), "proj");
});

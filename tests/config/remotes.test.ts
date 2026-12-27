import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";

function tempConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-remotes-"));
  const path = join(dir, "config.json");
  writeFileSync(path, content);
  return path;
}

const HOME = "/home/test";

function refusal(content: string): string {
  try {
    loadConfig({ path: tempConfig(content), env: { HOME } });
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.message;
  }
  assert.fail("the config was accepted");
}

test("no remotes key: the list is empty", () => {
  const config = loadConfig({ path: tempConfig("{}"), env: { HOME } });
  assert.deepEqual(config.remotes, []);
});

test("a full remote entry is parsed as written", () => {
  const config = loadConfig({
    path: tempConfig(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [
          {
            label: "workstation",
            ssh: "alice@workstation.lan",
            claudeDir: "/home/you/.claude",
            pathMap: [["/home/you/", "/Users/you/"]],
            enabled: false,
          },
        ],
      }),
    ),
    env: { HOME },
  });
  assert.deepEqual(config.remotes, [
    {
      label: "workstation",
      ssh: "alice@workstation.lan",
      claudeDir: "/home/you/.claude",
      pathMap: [["/home/you/", "/Users/you/"]],
      enabled: false,
    },
  ]);
});

test("a remote with only label and ssh gets ~/.claude, no path map and enabled", () => {
  const config = loadConfig({
    path: tempConfig(
      JSON.stringify({ hostLabel: "laptop", remotes: [{ label: "workstation", ssh: "workstation" }] }),
    ),
    env: { HOME },
  });
  assert.deepEqual(config.remotes, [
    { label: "workstation", ssh: "workstation", claudeDir: "~/.claude", pathMap: [], enabled: true },
  ]);
});

test("remotes that is not an array is refused", () => {
  assert.equal(refusal(JSON.stringify({ remotes: {} })), "remotes: expected an array");
});

test("a remote labelled like this computer is refused", () => {
  assert.equal(
    refusal(JSON.stringify({ hostLabel: "laptop", remotes: [{ label: "laptop", ssh: "workstation" }] })),
    'remotes[0].label: "laptop" is the host label of this computer',
  );
});

test("a remote labelled like a target's host label is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        publish: { hostLabel: "desk" },
        remotes: [{ label: "desk", ssh: "workstation" }],
      }),
    ),
    'remotes[0].label: "desk" is the host label of this computer',
  );
});

test("two remotes with one label are refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [
          { label: "workstation", ssh: "a" },
          { label: "workstation", ssh: "b" },
        ],
      }),
    ),
    'remotes[1].label: "workstation" is used twice',
  );
});

test("a label with a slash is refused", () => {
  assert.equal(
    refusal(JSON.stringify({ hostLabel: "laptop", remotes: [{ label: "a/b", ssh: "workstation" }] })),
    'remotes[0].label: a name must not contain "/" (it would publish a path)',
  );
});

test("a label of two dots is refused", () => {
  assert.equal(
    refusal(JSON.stringify({ hostLabel: "laptop", remotes: [{ label: "..", ssh: "workstation" }] })),
    'remotes[0].label: ".." is not a name',
  );
});

test("an ssh value with a space is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({ hostLabel: "laptop", remotes: [{ label: "workstation", ssh: "host; rm -rf ~" }] }),
    ),
    'remotes[0].ssh: expected a plain ssh host or alias (letters, digits, ".", "_", "@", "-")',
  );
});

test("an ssh value that starts with a dash (an ssh option) is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({ hostLabel: "laptop", remotes: [{ label: "workstation", ssh: "-oProxyCommand=x" }] }),
    ),
    'remotes[0].ssh: expected a plain ssh host or alias (letters, digits, ".", "_", "@", "-")',
  );
});

test("an ssh value whose host part starts with a dash is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({ hostLabel: "laptop", remotes: [{ label: "workstation", ssh: "alice@-Fconfig" }] }),
    ),
    'remotes[0].ssh: expected a plain ssh host or alias (letters, digits, ".", "_", "@", "-")',
  );
});

test("a claudeDir with a shell character is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [{ label: "workstation", ssh: "workstation", claudeDir: "~/.claude;id" }],
      }),
    ),
    'remotes[0].claudeDir: expected an absolute path or one starting with ~/ (letters, digits, ".", "_", "-", "/")',
  );
});

test("a relative claudeDir is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [{ label: "workstation", ssh: "workstation", claudeDir: ".claude" }],
      }),
    ),
    'remotes[0].claudeDir: expected an absolute path or one starting with ~/ (letters, digits, ".", "_", "-", "/")',
  );
});

test("a pathMap entry that is not a pair is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [{ label: "workstation", ssh: "workstation", pathMap: [["/home/you/"]] }],
      }),
    ),
    'remotes[0].pathMap[0]: expected a pair ["<remote prefix>", "<local prefix>"]',
  );
});

test("a relative pathMap prefix is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [{ label: "workstation", ssh: "workstation", pathMap: [["/home/you/", "Users/you/"]] }],
      }),
    ),
    'remotes[0].pathMap[0][1]: expected an absolute path prefix, got "Users/you/"',
  );
});

test("enabled that is not a boolean is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [{ label: "workstation", ssh: "workstation", enabled: "no" }],
      }),
    ),
    "remotes[0].enabled: expected true or false",
  );
});

test("an unknown key of a remote is refused", () => {
  assert.equal(
    refusal(
      JSON.stringify({
        hostLabel: "laptop",
        remotes: [{ label: "workstation", ssh: "workstation", port: 22 }],
      }),
    ),
    "remotes[0].port: unknown key",
  );
});

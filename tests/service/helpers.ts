import { mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { type Command, main } from "../../src/cli/index.js";
import { installCommand } from "../../src/cli/install.js";
import { uninstallCommand } from "../../src/cli/uninstall.js";
import type { Exec } from "../../src/secrets/index.js";

// Resources for the service tests: a machine that is a temp directory, a stub build, and a runner that records every
// `launchctl` / `security` call instead of making it. Values a test asserts on are written in the test.

export interface Call {
  file: string;
  args: string[];
}

export interface Recorder {
  exec: Exec;
  calls: Call[];
  /** the calls that make the app of the notices, kept apart from `calls` */
  built: Call[];
}

const BUILDERS = ["/bin/cp", "/usr/bin/osacompile", "/usr/bin/plutil", "/usr/bin/codesign"];

/**
 * An exec that records and answers `{stdout: ""}`; `failing` says which calls are rejected (a real launchctl would refuse
 * them): `true` rejects like a failure without an exit status, a number like a program that exited with that status.
 */
export function recorder(failing: (call: Call) => boolean | number = () => false): Recorder {
  const calls: Call[] = [];
  const built: Call[] = [];
  const exec: Exec = async (file, args) => {
    const call = { file, args };
    (BUILDERS.includes(file) ? built : calls).push(call);
    const verdict = failing(call);
    if (typeof verdict === "number") {
      throw Object.assign(new Error(`${file} ${args[0]} failed`), { code: verdict });
    }
    if (verdict) throw new Error(`${file} ${args[0]} failed`);
    if (file === "/bin/cp") copiedTemplate(args.at(-1) as string);
    if (file === "/usr/bin/osacompile") writeFileSync(args[1] as string, "");
    return { stdout: "" };
  };
  return { exec, calls, built };
}

/** What the copy of macOS's applet template leaves, as far as meter touches it. */
function copiedTemplate(app: string): void {
  const resources = join(app, "Contents", "Resources");
  for (const folder of ["Scripts", "Base.lproj", "en.lproj", "uk.lproj"]) {
    mkdirSync(join(resources, folder), { recursive: true });
  }
  mkdirSync(join(app, "Contents", "MacOS"));
  writeFileSync(join(app, "Contents", "MacOS", "CocoaApplet"), "");
  writeFileSync(join(resources, "CocoaAppletAppDelegate.scpt"), "of the template");
  writeFileSync(join(resources, "Scripts", "main.scpt"), "of the template");
  writeFileSync(join(resources, "Base.lproj", "MainMenu.nib"), "");
  writeFileSync(join(resources, "Assets.car"), "");
}

/** An exec that fails the test when anything calls it. */
export const forbidden: Exec = async (file, args) => {
  throw new Error(`exec must not be called: ${file} ${args.join(" ")}`);
};

export interface Machine {
  /** the HOME of the machine: a temp directory, never the real one */
  home: string;
  /** a stub build: `cli.js` that imports `lib/greeting.js` */
  dist: string;
  /** a stub plugin template carrying the four placeholders */
  plugin: string;
}

export const NVM_NODE = "/Users/you/.nvm/versions/node/v22.20.0/bin/node";

/** A fresh temp HOME with a stub build and a stub plugin outside it. */
export function machine(): Machine {
  const root = mkdtempSync(join(tmpdir(), "meter-service-"));
  const home = join(root, "home");
  mkdirSync(home);
  const dist = join(root, "dist");
  mkdirSync(join(dist, "lib"), { recursive: true });
  writeFileSync(
    join(dist, "cli.js"),
    [
      'import { greeting } from "./lib/greeting.js";',
      'process.stdout.write(greeting + " " + process.argv.slice(2).join(" ") + "\\n");',
      "",
    ].join("\n"),
  );
  writeFileSync(join(dist, "lib", "greeting.js"), 'export const greeting = "usage: meter";\n');
  const plugin = join(root, "plugin.sh");
  writeFileSync(
    plugin,
    '#!/bin/bash\nNODE="__NODE__"\nCLI="__CLI__"\nSTATUS="__STATUS__"\nLABEL="__LABEL__"\necho "$NODE $CLI $STATUS $LABEL"\n',
  );
  return { home, dist, plugin };
}

/** The config file the job reads, in the machine's HOME. */
export function writeConfig(m: Machine, config: Record<string, unknown>): void {
  const path = join(m.home, ".config", "corlecti-meter", "config.json");
  mkdirSync(join(m.home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(path, JSON.stringify(config));
}

export interface Ran {
  code: number;
  out: string;
  err: string;
}

export interface RunOptions {
  exec?: Exec;
  nodePath?: string;
  uid?: number;
  env?: Record<string, string>;
  /** the pause between two bootstrap attempts; default: none, so a test never sleeps */
  wait?: (ms: number) => Promise<void>;
}

/** Runs `meter <argv>` with the install and uninstall commands built on the given exec (default: one that fails the test). */
export async function runMeter(m: Machine, argv: string[], options: RunOptions = {}): Promise<Ran> {
  const deps = {
    exec: options.exec ?? forbidden,
    nodePath: options.nodePath ?? NVM_NODE,
    distDir: m.dist,
    uid: options.uid ?? 501,
    pluginSource: m.plugin,
    wait: options.wait ?? (async () => {}),
  };
  const registry: Command[] = [installCommand(deps), uninstallCommand(deps)];
  let out = "";
  let err = "";
  const code = await main(
    argv,
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: m.home, USER: "tester", ...options.env },
    },
    registry,
  );
  return { code, out, err };
}

/** Every file below `dir`, relative, sorted. */
export function filesUnder(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else found.push(relative(dir, path));
    }
  };
  walk(dir);
  return found.sort();
}

/** The text after the verb of every plan line (`<verb> <label>: <path> (<note>)`) whose verb is the given one. */
export function planWords(out: string, verb: string): string[] {
  return out
    .split("\n")
    .filter((line) => line.startsWith(`${verb} `) && line.includes(": "))
    .map((line) => line.slice(verb.length + 1));
}

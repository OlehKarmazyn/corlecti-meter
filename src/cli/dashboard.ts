import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolvePath } from "../config/schema.js";
import { nowIso } from "../rollup/clock.js";
import type { Exec } from "../secrets/index.js";
import { ARTIFACT_CAPABILITIES, artifactPage } from "../sinks/dashboard/artifact.js";
import type { Command, CommandContext } from "./index.js";
import { beginRefresh, endRefresh, pagePath, renderLocalPage, writeAtomic, writePage } from "./page.js";

/** Exit 2 with a line on stderr: the usage or the configuration is wrong, nothing was read or written. */
function refuse(io: { err(text: string): void }, text: string): number {
  io.err(`${text}\n`);
  return 2;
}

/** What `deps.read` answers when another run of the meter holds the lock: nothing was read. */
export const READ_BUSY = -1;

export interface DashboardDeps {
  exec: Exec;
  /** reads the new logs and writes the page and status.json, publishing nothing; an exit code, or `READ_BUSY` */
  read(ctx: CommandContext): Promise<number>;
}

/** The page of the store as it stands, written to `out`. */
function build({ config, io }: CommandContext, home: string, out: string): number {
  // the page is still written when it is empty: the menu's `Open dashboard` opens it as it is
  const empty = writePage(config, io, home, out, Date.now());
  if (empty !== null) io.err(empty);
  io.out(`wrote ${out}\n`);
  return 0;
}

// `meter dashboard --artifact <dir> [--target <name>]`: the artifact shell for claude.ai, `index.html` and
// `capabilities.json`, from the board id of one publish target alone (no store, no key, no request). The meter writes the page
// and never publishes it.
//
// `meter dashboard [--out <path>] [--open] [--refresh]`: one offline HTML page over the same table rows the Map board gets,
// written next to status.json. `--open` opens the page that is ready first and makes the new one behind it; `--refresh` reads
// the new logs before that (a sync that publishes nothing), which is what the menu's `Open dashboard` runs. --dry-run prints
// the path and size and writes and opens nothing. `deps.exec` is the only way the browser starts.
export function dashboardCommand(deps: DashboardDeps): Command {
  return {
    name: ["dashboard"],
    // what the menu's `Open dashboard` runs
    lenient: (flags) => flags.refresh === true,
    flags: { out: "string", open: "boolean", refresh: "boolean", artifact: "string", target: "string" },
    async run(ctx) {
      const { flags, config, io } = ctx;
      const now = nowIso(io.env);
      const home = io.env.HOME || homedir();
      if (typeof flags.artifact === "string") {
        if (flags.out !== undefined || flags.open !== undefined || flags.refresh !== undefined)
          return refuse(io, "--out, --open and --refresh do not go with --artifact");
        const dir = resolvePath(flags.artifact, home, "--artifact");
        const wanted = typeof flags.target === "string" ? flags.target : null;
        const target =
          wanted === null
            ? config.targets.find((t) => t.boardId !== null && t.projects === "all")
            : config.targets.find((t) => t.name === wanted);
        if (target === undefined)
          return refuse(
            io,
            wanted === null
              ? "no target with a board publishes all projects; name one with --target"
              : `no publish target named ${wanted}`,
          );
        if (target.kind === "file")
          return refuse(io, `${target.name} is a file target: it writes to ${target.dir} and has no board`);
        if (target.boardId === null) return refuse(io, `the publish target ${target.name} has no boardId`);
        const html = artifactPage(target.boardId);
        const files: [string, string][] = [
          [join(dir, "index.html"), html],
          [join(dir, "capabilities.json"), ARTIFACT_CAPABILITIES],
        ];
        const dry = flags["dry-run"] === true;
        for (const [path, text] of files) {
          if (dry) io.out(`would write ${path} (${Buffer.byteLength(text)} bytes)\n`);
          else {
            writeAtomic(path, text);
            io.out(`wrote ${path}\n`);
          }
        }
        io.out(`index.html sha256 ${createHash("sha256").update(html).digest("hex")}\n`);
        return 0;
      }
      if (flags.target !== undefined) return refuse(io, "--target goes with --artifact");
      const out = typeof flags.out === "string" ? resolvePath(flags.out, home, "--out") : pagePath(config);
      const refresh = flags.refresh === true;
      const dry = flags["dry-run"] === true;
      if (refresh && typeof flags.out === "string") return refuse(io, "--refresh does not go with --out");
      if (dry) {
        const { page, empty } = renderLocalPage(config, io, home);
        if (empty !== null) io.err(empty);
        io.out(`would write ${out} (${Buffer.byteLength(page)} bytes)\n`);
        return 0;
      }
      const opening = flags.open === true;
      if (!opening && !refresh) return build(ctx, home, out);
      // the reader sees a page at once; the work comes after, and the page takes the new one by itself
      const mine = beginRefresh(out, now);
      if (!mine) {
        if (opening) await deps.exec("/usr/bin/open", [out]);
        io.out(`${out} is being refreshed already\n`);
        return 0;
      }
      let code = 0;
      try {
        if (opening) await deps.exec("/usr/bin/open", [out]);
        if (refresh) code = await deps.read(ctx);
        // no reading asked for, or another run holds the lock (or could not write the page): the page of the store as it stands
        if (!refresh || code === READ_BUSY) code = build(ctx, home, out);
      } finally {
        if (!endRefresh(out, nowIso(io.env))) code = Math.max(code, 1);
      }
      return code;
    },
  };
}

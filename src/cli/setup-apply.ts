import { rmSync } from "node:fs";
import { join } from "node:path";
import { type Config, configPathOf } from "../config/index.js";
import { applyFile, defaultConfig } from "../config/schema.js";
import { changeConfigFile } from "../config/write.js";
import { WAIT_AFTER_MIN } from "../rollup/waiting.js";
import type { ResolvedDeps } from "../service/deps.js";
import { runHooksInstall } from "../service/hooks.js";
import { runInstall } from "../service/install.js";
import { raiseKeepChats } from "../service/keep-chats.js";
import { notifierMade } from "../service/notifier.js";
import { askedLine, notifyWay, SAMPLE, sendNotice } from "../service/notify.js";
import { PLUGIN_FILE } from "../service/plan.js";
import { runStatusLineInstall } from "../service/statusline.js";
import { noticesOn, short } from "./checks.js";
import { configSet } from "./config.js";
import { addFolder } from "./folder-target.js";
import type { Io } from "./index.js";
import { mapInitCommand } from "./map.js";
import { withInstanceLock } from "./projects.js";
import type { SinkDeps } from "./publish.js";
import type { Answers, Change, ChangeId, SetupPlan } from "./setup-plan.js";

// Makes the changes of the list, and no other. The background job is loaded last: it reads the logs at once and holds the
// lock for that long, and the settings and the config are written under the same lock.

/** A running job may hold the lock when setup is run again: wait up to a minute, as `meter config set` does. */
const LOCK_WAIT_MS = 60_000;

export interface Apply {
  config: Config;
  home: string;
  io: Io;
  plan: SetupPlan;
  answers: Answers;
  /** meter had a hook in Claude Code's settings before the run */
  hooksThere: boolean;
  deps: ResolvedDeps;
  sink: SinkDeps;
}

const systemZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** By hand, for when the board could not be made here (no key): the same commands. */
function handSteps(board: string): string {
  return [
    "To make the board later, in your own terminal:",
    "  read -rs CORLECTI_MAP_KEY && export CORLECTI_MAP_KEY",
    `  meter map init --board-name ${JSON.stringify(board)} --write`,
    '  security add-generic-password -U -s corlecti-meter -a "$USER" -T /usr/bin/security -w',
    "  unset CORLECTI_MAP_KEY",
    "",
  ].join("\n");
}

const LABELS: Record<ChangeId, string> = {
  program: "Program",
  job: "Background job",
  "menu-bar": "Menu bar file",
  "status-line": "Status line",
  notify: "Notifications",
  sessions: "Session hooks",
  "keep-chats": "Chats are kept",
  folder: "Folder",
  board: "Map board",
};

/** Applies the plan and says each change; the exit code is the highest of the parts. */
export async function applySetup(run: Apply): Promise<number> {
  const { io, plan, answers, deps, home } = run;
  const configPath = configPathOf({ env: io.env });
  const config: Config = {
    ...run.config,
    service: { ...run.config.service, swiftbarPluginDir: plan.pluginDir },
  };
  const change = (id: ChangeId): Change | undefined => plan.changes.find((item) => item.id === id);
  const quiet = { out: () => {}, err: io.err };
  const locked = <T>(fn: () => T): Promise<T> => withInstanceLock(config.lockDir, fn, LOCK_WAIT_MS);
  let code = 0;
  /** what a step wrote although it was not made as a whole */
  let written = "";

  /** One line of the list; false when it was not made. A failure is said and does not stop the others. */
  const step = async (id: ChangeId, make: () => Promise<number>): Promise<boolean> => {
    const item = change(id);
    if (item === undefined) return true;
    let made: number;
    try {
      made = await make();
    } catch (error) {
      io.err(`setup: ${error instanceof Error ? error.message : String(error)}\n`);
      made = 1;
    }
    code = Math.max(code, made);
    const path = short(item.paths[0] as string, home);
    io.out(
      `  ${made === 0 ? "✓" : "!"} ${LABELS[id].padEnd(14)}  ${made === 0 ? path : `not done: ${path}${written}`}\n`,
    );
    written = "";
    return made === 0;
  };
  // the first part that installs makes the app of the notices; once a run is enough, and a failure is said once
  let appTried = false;
  const install = (parts: { job: boolean; menuBar: boolean }): Promise<number> => {
    const notifier = !appTried;
    appTried = true;
    return runInstall({ config, env: io.env, say: quiet, dryRun: false, parts, notifier }, deps);
  };

  const hadNotifier = notifierMade(config.appDir);

  // without the program nothing else can work: the status line and the job run it
  if (!(await step("program", () => install({ job: false, menuBar: false })))) return code;

  await step("menu-bar", async () => {
    const ours = run.config.service.swiftbarPluginDir;
    if (plan.pluginDir !== ours) {
      await locked(() =>
        changeConfigFile(configPath, (file) => {
          file.service = { ...(file.service as object | undefined), swiftbarPluginDir: plan.pluginDir };
          applyFile(defaultConfig(home, systemZone()), structuredClone(file), home);
          return true;
        }),
      );
    }
    const made = await install({ job: false, menuBar: true });
    if (made === 0 && plan.pluginDir !== ours) rmSync(join(ours, PLUGIN_FILE), { force: true });
    return made;
  });

  let settingsBackedUp = false;
  await step("status-line", async () => {
    await locked(() => {});
    const { nodePath } = deps;
    const made = await runStatusLineInstall({
      config,
      env: io.env,
      say: quiet,
      dryRun: false,
      nodePath,
      configPath,
    });
    settingsBackedUp = made === 0;
    return made;
  });

  const notifyMade = await step("notify", async () => {
    await locked(() =>
      changeConfigFile(configPath, (file) => {
        // merged into what is there: points a person typed stay
        if (plan.notices.limits) {
          const limits = file.limits as { notify?: object } | undefined;
          file.limits = { ...limits, notify: { ...limits?.notify, fiveHour: true, week: true, speed: true } };
        }
        if (plan.notices.asleep) {
          file.notify = { ...(file.notify as object | undefined), asleepMinutes: WAIT_AFTER_MIN };
        }
        applyFile(defaultConfig(home, systemZone()), structuredClone(file), home);
        return true;
      }),
    );
    return 0;
  });

  const sessionsMade = await step("sessions", async () => {
    if (plan.sessions.hooks) {
      await locked(() => {});
      const { nodePath } = deps;
      // the copy from before the status line stays the one of this run
      const made = await runHooksInstall({
        config,
        env: io.env,
        say: quiet,
        dryRun: false,
        nodePath,
        configPath,
        keepCopy: settingsBackedUp,
      });
      if (made !== 0) return made;
      settingsBackedUp ||= !run.hooksThere;
    }
    if (plan.sessions.switches) {
      await locked(() =>
        changeConfigFile(configPath, (file) => {
          file.notify = { ...(file.notify as object | undefined), sessionDone: true, sessionAsks: true };
          applyFile(defaultConfig(home, systemZone()), structuredClone(file), home);
          return true;
        }),
      );
    }
    return 0;
  });

  await step("keep-chats", async () => {
    // one backup a run: the copy from before the status line is the one worth keeping
    await locked(() => raiseKeepChats(io.env, answers.keepChats as number, { backup: !settingsBackedUp }));
    return 0;
  });

  await step("folder", async () => {
    await locked(() => changeConfigFile(configPath, (file) => addFolder(file, answers.dir as string, home)));
    return 0;
  });

  await step("board", async () => {
    const { name, limits } = answers.board;
    if (!limits) {
      // said in the file before there is a board, so no run in between sends them: the file may say `limits.publish: true`
      await locked(() =>
        changeConfigFile(configPath, (file) => {
          file.limits = { ...(file.limits as object | undefined), publish: false };
          applyFile(defaultConfig(home, systemZone()), structuredClone(file), home);
          return true;
        }),
      );
      written = " (only limits.publish: false was written, so plan limits stay on this Mac)";
    }
    const flags = { "board-name": name, write: true };
    const made = (await mapInitCommand(run.sink).run({ flags, args: [], config, io })) ?? 0;
    if (made !== 0) {
      io.out(handSteps(name));
      return made;
    }
    if (!limits) return 0;
    const set = { configPath, key: "limits.publish", word: "true", dryRun: false, yes: false, home };
    return configSet({ ...set, lockDir: config.lockDir }, quiet);
  });

  await step("job", () => install({ job: true, menuBar: change("menu-bar") !== undefined }));

  // last: SwiftBar knows the menu bar file by then
  // and a new app of the notices asks for its permission now, not with the first warning
  const newApp = !hadNotifier && notifierMade(config.appDir) && noticesOn(config).show;
  const turnedOn =
    (notifyMade && change("notify") !== undefined) || (sessionsMade && change("sessions") !== undefined);
  if (newApp || turnedOn) {
    const notify = { config, env: io.env, exec: deps.exec };
    try {
      const way = await notifyWay(notify);
      await sendNotice(notify, way, SAMPLE);
      io.out(`\n${askedLine(way)}\n`);
    } catch {
      io.out("\nNo test notification could be shown. Try it later: meter notify test\n");
    }
  }
  return code;
}

import { homedir } from "node:os";
import { ConfigError, configPathOf, loadConfig } from "../config/index.js";
import { readKey } from "../secrets/index.js";
import { settingsPathOf } from "../service/claude-settings.js";
import { resolveDeps, type ServiceDeps } from "../service/deps.js";
import { canonicalPath } from "../service/guard.js";
import { hooksState, previewHooks } from "../service/hooks.js";
import { runInstall } from "../service/install.js";
import { previewStatusLine } from "../service/statusline.js";
import { type Ask, InputEnded, linesAsker } from "./ask.js";
import { type CheckId, checksOf, checkText, SHUT, verdictText } from "./checks.js";
import { type FactPlaces, gatherFacts } from "./facts.js";
import type { Command } from "./index.js";
import { refuseStrayFlags } from "./install.js";
import { initTargetCount } from "./map.js";
import type { SinkDeps } from "./publish.js";
import {
  ANSWER_FLAGS,
  askAnswers,
  type Given,
  givenAnswers,
  missingFlags,
  suggestedAnswers,
} from "./setup-answers.js";
import { applySetup } from "./setup-apply.js";
import {
  type Answers,
  type Change,
  type ChangeId,
  changeText,
  noteText,
  planSetup,
  questionsOf,
  type SetupPlan,
  type SetupView,
} from "./setup-plan.js";

// `meter setup`: look (the checks), ask (three questions at most), show every change, and make them after one yes. Until that yes
// nothing is written, no key is read and nothing is sent; the end of the input is never a yes. An agent gives every answer as a
// flag and `--yes`; `--dry-run` shows the changes and starts no program. It never asks about the usage endpoint
// (`limits.oauthUsage` stays a `config set --yes` of its own).

export type SetupDeps = ServiceDeps &
  FactPlaces & {
    /** default: lines of stdin */
    ask?: Ask;
    fetch?: SinkDeps["fetch"];
    readKey?: SinkDeps["readKey"];
  };

/** Before the first install the other checks have nothing to say. */
const BEFORE_INSTALL: readonly CheckId[] = [
  "logs",
  "command",
  "git",
  "menu-bar",
  "status-line",
  "chats-kept",
  "leaves-this-mac",
];

const BY_FLAGS =
  "meter setup --where mac --limits yes --notify yes --keep-chats leave --job yes --menu-bar yes --yes" as const;

const UNDO =
  "Undo at any time: meter uninstall. Your history, the config and how long chats are kept stay as they are then.\n";

const HOW_TO_ANSWER = `To answer without a prompt, give every answer as a flag, for example:
  ${BY_FLAGS}
With --dry-run in place of --yes it only shows the changes.
`;

const without = (plan: SetupPlan, left: ReadonlySet<ChangeId>): SetupPlan => ({
  ...plan,
  changes: plan.changes.filter((change) => !left.has(change.id)),
});

/** The one yes: `y`, `n`, or the number of a line to leave out (again: to take it back). Null means no. */
async function confirm(
  ask: Ask,
  say: (text: string) => void,
  changes: Change[],
  home: string,
): Promise<Set<ChangeId> | null> {
  const left = new Set<ChangeId>();
  for (;;) {
    const typed = (await ask("Make these changes? y, n, or a number to leave that line out:")).toLowerCase();
    if (typed === "y" || typed === "yes") return left;
    if (typed === "n" || typed === "no") return null;
    const change = /^\d+$/.test(typed) ? changes[Number(typed) - 1] : undefined;
    if (change === undefined) {
      say(`Type y, n, or a number from 1 to ${changes.length}.\n`);
    } else if (!change.canLeaveOut) {
      say("That one stays: everything else runs the program. Type n to change nothing at all.\n");
    } else {
      if (!left.delete(change.id)) left.add(change.id);
      say(`\n${changeText(changes, left, home)}\n`);
    }
  }
}

export function setupCommand(deps: SetupDeps): Command {
  const resolved = resolveDeps(deps);
  return {
    name: ["setup"],
    flags: { ...ANSWER_FLAGS, yes: "boolean" },
    zone: false,
    async run({ flags, config, io }) {
      const dryRun = flags["dry-run"] === true;
      const json = flags.json === true;
      if (json && !dryRun) throw new ConfigError("setup: --json goes with --dry-run");
      if (!dryRun) refuseStrayFlags("setup", flags, io.env);
      const home = io.env.HOME || homedir();
      const given = givenAnswers(flags, home);
      const missing = missingFlags(given);
      if (flags.yes === true && missing.length > 0) {
        io.err(`setup: --yes needs every answer as a flag. Missing: ${missing.join(", ")}\n`);
        return 2;
      }
      if (json && given.where === "folder" && given.dir === undefined) {
        throw new ConfigError("setup: --where folder needs --dir <path>");
      }

      settingsPathOf(io.env); // refuses before the first question when nobody can say which settings file counts
      const facts = await gatherFacts({ config, env: io.env, dryRun }, resolved, deps);
      const configPath = configPathOf({ path: flags.config as string | undefined, env: io.env });
      const run = { config, env: io.env, nodePath: resolved.nodePath };
      const view: SetupView = {
        facts,
        config,
        configPath,
        statusLine: previewStatusLine(run),
        hooks: { ...previewHooks({ ...run, configPath }), state: hooksState(config, io.env) },
        fromCopy: canonicalPath(resolved.distDir) === canonicalPath(config.appDir),
        dryRun,
      };
      const all = checksOf({ ...facts, asking: true });
      // the job could not write into it: nothing is asked and nothing is changed
      const shut = SHUT.includes(facts.reads.trouble)
        ? `${all.find((check) => check.id === "reading")?.line}. Nothing is changed.`
        : null;
      const checks = all.filter(
        (check) =>
          facts.program.installed !== null ||
          BEFORE_INSTALL.includes(check.id) ||
          (shut !== null && check.id === "reading"),
      );
      const questions = questionsOf(view);
      const planOf = async (answers: Answers): Promise<SetupPlan> => {
        const plan = planSetup(view, answers);
        // what install would refuse is said now, before the list is shown
        const has = (id: ChangeId): boolean => plan.changes.some((change) => change.id === id);
        if (has("program")) {
          const service = { ...config.service, swiftbarPluginDir: plan.pluginDir };
          const parts = { job: has("job"), menuBar: has("menu-bar") };
          const say = { out: () => {}, err: io.err };
          await runInstall(
            { config: { ...config, service }, env: io.env, say, dryRun: true, parts },
            resolved,
          );
        }
        return plan;
      };

      if (json) {
        const answers = suggestedAnswers(given);
        const { changes, notes } =
          shut === null
            ? await planOf(answers)
            : { changes: [], notes: [{ id: "program", line: shut, paste: null }] };
        io.out(`${JSON.stringify({ checks, questions, answers, missing, changes, notes })}\n`);
        return shut === null ? 0 : 2;
      }

      io.out(`Looking at this Mac. Nothing is changed yet.\n\n${checkText(checks)}`);
      if (shut !== null) {
        io.err(`setup: ${shut}\n`);
        return 2;
      }
      const session = { deps, io, view, questions, given, home, dryRun, yes: flags.yes === true };
      const agreed = await agree(session, planOf);
      if (typeof agreed === "number") return agreed;

      io.out("\n");
      const code = await applySetup({
        ...agreed,
        hooksThere: view.hooks.state !== "not installed",
        config,
        home,
        io,
        deps: resolved,
        sink: {
          fetch: deps.fetch,
          readKey:
            deps.readKey ??
            ((env, account) =>
              readKey({ env, account, targetCount: initTargetCount(config, null), exec: deps.exec })),
        },
      });

      const starting = code === 0 && agreed.plan.changes.some((change) => change.id === "job");
      const after = await gatherFacts(
        {
          config: loadConfig({ env: io.env }),
          env: io.env,
          dryRun,
          starting: starting && facts.reads.at === null,
        },
        resolved,
        deps,
      );
      const now = checksOf(after);
      // the word `meter` is not known to this window yet, so the next line would answer "command not found"
      const first =
        after.offPath === null ? "" : "run the line under Command, open a new terminal window, then ";
      io.out(`\nHow it stands now:\n\n${checkText(now)}\n${verdictText(now)}\n\n`);
      io.out(
        after.job.file || after.reads.at !== null
          ? `Next: ${first}meter dashboard --open${after.reads.at === null ? "  (in about a minute, when the logs are read)" : ""}\n`
          : `Next: ${first}meter sync, then meter dashboard --open\n`,
      );
      io.out(UNDO);
      return code;
    },
  };
}

interface Session {
  deps: SetupDeps;
  io: Parameters<Command["run"]>[0]["io"];
  view: SetupView;
  questions: ReturnType<typeof questionsOf>;
  given: Given;
  home: string;
  dryRun: boolean;
  yes: boolean;
}

/** From the questions to the yes: what to apply, or the exit code of a run that changes nothing. */
async function agree(
  session: Session,
  planOf: (answers: Answers) => Promise<SetupPlan>,
): Promise<{ plan: SetupPlan; answers: Answers } | number> {
  const { deps, io, view, questions, given, home, dryRun, yes } = session;
  let lines: ReturnType<typeof linesAsker> | null = null;
  // stdin is opened at the first question: a run that asks nothing never touches it
  const ask: Ask = (prompt) => {
    if (deps.ask !== undefined) return deps.ask(prompt);
    lines ??= linesAsker(process.stdin, io.out);
    return lines(prompt);
  };
  try {
    const answers = yes
      ? suggestedAnswers(given)
      : await askAnswers(ask, io.out, questions, given, view.facts.keepChats.days, home);
    const plan = await planOf(answers);
    if (plan.changes.length === 0) {
      io.out(`\nNothing to change.\n${noteText(plan.notes)}`);
      return 0;
    }
    io.out(`\n${dryRun ? "This would change" : "This will change"}:\n\n`);
    io.out(changeText(plan.changes, new Set(), home));
    if (plan.notes.length > 0) io.out(`\nNot changed:\n\n${noteText(plan.notes)}`);
    io.out(`\nA settings or config file is copied beside itself first.\n${UNDO}`);
    if (dryRun) {
      io.out("\nThis was a dry run: nothing is changed.\n");
      return 0;
    }
    if (yes) return { plan, answers };
    io.out("\n");
    const left = await confirm(ask, io.out, plan.changes, home);
    if (left === null) {
      io.out("Nothing is changed.\n");
      return 0;
    }
    return { plan: without(plan, left), answers };
  } catch (error) {
    if (!(error instanceof InputEnded)) throw error;
    io.err(`setup: the input ended before an answer. Nothing is changed.\n${HOW_TO_ANSWER}`);
    return 2;
  } finally {
    (lines as ReturnType<typeof linesAsker> | null)?.close();
  }
}

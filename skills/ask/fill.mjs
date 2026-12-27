#!/usr/bin/env node
// Puts one window or one session of Corlecti Meter into a copy of page.html, for the skill `ask`:
//
//   corlecti-meter window --at 13:00 --json | node fill.mjs page-of-the-window.html
//   corlecti-meter session 1a2b3c4d --json | node fill.mjs page-of-the-session.html [--keep-names]
//
// The page may leave this Mac, so it gets only what it draws, field by field from the lists below: a field that a later version of
// the program adds is not copied. As it comes, the names of projects, computers and sub-agents, the types of sub-agents, the tools of
// connectors and models of other makers are replaced by labels, and titles are left out; --keep-names leaves them as they are.
// Ids are cut to 8 characters. Times become the clock of the person, and the time zone, which names a place, stays out either way.
// It prints the file, every name that is still in it and what each label stands for. Exit 2 and one sentence: nothing was written.
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), "page.html");
const SLOT = '<script type="application/json" id="meter-data"></script>';
const MARK = 'id="meter-data"';
const SHOWN = 8;

function refuse(sentence) {
  process.stderr.write(`fill: ${sentence}\n`);
  process.exit(2);
}

// ---- values: each is of the kind the page expects, or null ---------------------------------------------------------------

const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const id = (value) => (typeof value === "string" ? value.slice(0, 8) : null);
/** One of these words, else the last of them. */
const word = (value, words) => (words.includes(value) ? value : words.at(-1));

function list(value) {
  if (!Array.isArray(value)) throw new TypeError("a list is missing");
  return value;
}

/** What `make` gives, or null where the program says that it does not know. */
const known = (value, make) => (value === null ? null : make(value));

/** The sum of a figure over some parts; null when none of them has it. */
function sum(parts, figure, unit) {
  const values = parts.map(figure).filter((value) => value !== null);
  return values.length === 0 ? null : values.reduce((a, b) => a + Math.round(b * unit), 0) / unit;
}

/** `2026-12-01 14:05` on the clock of the person. */
function clockOf(timeZone) {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (value) => {
    const at = typeof value === "number" ? value : Date.parse(typeof value === "string" ? value : "");
    if (!Number.isFinite(at)) return null;
    const parts = Object.fromEntries(
      format.formatToParts(new Date(at)).map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  };
}

// ---- names -------------------------------------------------------------------------------------------------------------

const LABELS = {
  project: "Project",
  computer: "Computer",
  "type of sub-agent": "Agent type",
  "tool of a connector": "Connector tool",
  "name of a sub-agent": "Sub-agent",
};
/** The words of Claude Code and of the API for an error; any other one may come from a company's own server. */
const ERRORS = [
  "api_error",
  "authentication_error",
  "authentication_failed",
  "billing_error",
  "invalid_request",
  "invalid_request_error",
  "max_output_tokens",
  "model_not_found",
  "not_found_error",
  "overloaded",
  "overloaded_error",
  "permission_error",
  "rate_limit",
  "rate_limit_error",
  "request_too_large",
  "server_error",
  "timeout_error",
  "unknown",
];

/** Gives names or labels, one label for one name, and remembers every name it let through. */
function namesOf(keep) {
  const labels = new Map();
  const kept = new Map();
  const through = (kind, value) => {
    if (!kept.has(kind)) kept.set(kind, new Set());
    kept.get(kind).add(value);
    return value;
  };
  const labelled = (kind) => (value) => {
    if (typeof value !== "string") return null;
    if (keep) return through(kind, value);
    const key = JSON.stringify([kind, value]);
    if (!labels.has(key)) {
      const before = [...labels.keys()].filter((other) => JSON.parse(other)[0] === kind).length;
      labels.set(key, `${LABELS[kind]} ${before + 1}`);
    }
    return labels.get(key);
  };
  const agent = labelled("name of a sub-agent");
  const connector = labelled("tool of a connector");
  const only = (kind, is, label) => (value) =>
    typeof value !== "string" ? null : keep || is(value) ? through(kind, value) : label;
  const tool = only("tool", () => true, "");
  return {
    kept,
    labels,
    project: labelled("project"),
    computer: labelled("computer"),
    agentType: labelled("type of sub-agent"),
    // an id of Claude Code's own is hexadecimal; any other one is a name somebody gave
    agentId: (value) =>
      typeof value === "string" && !/^[0-9a-f-]+$/i.test(value) ? agent(value) : id(value),
    // only the name of a connector's tool holds a server that the person chose
    tool: (value) =>
      typeof value === "string" && value.startsWith("mcp__") ? connector(value) : tool(value),
    model: only("model", (value) => value.startsWith("claude-"), "another model"),
    error: only("error", (value) => ERRORS.includes(value), "another error"),
    title: (value) => (keep && typeof value === "string" ? through("title", value) : null),
  };
}

// ---- what the page draws of a window -------------------------------------------------------------------------------------

function windowOf(o, names, clock) {
  const start = Date.parse(o.window.starts_at);
  const minute = (time) => (Date.parse(time) - start) / 60_000;
  const length = minute(o.window.resets_at);
  const families = list(o.families);
  const drawn = families.slice(0, SHOWN);
  const rest = families.slice(SHOWN);
  const notReadFrom = known(o.window.not_read_from ?? null, Date.parse);
  const rows = drawn.map((family) => ({
    session_id: id(family.session_id),
    project: names.project(family.project),
    host: names.computer(family.host),
    title: names.title(family.title),
    began: clock(family.started_at ?? family.first_at),
    points: num(family.points),
    cost_usd: num(family.cost_usd),
    subagent_cost_usd: num(family.subagent_cost_usd),
    runs: list(family.sessions).filter((session) => session.session_id !== family.session_id).length,
  }));
  return {
    schema: o.schema,
    generated_at: clock(o.generated_at),
    window: {
      starts_at: clock(o.window.starts_at),
      resets_at: clock(o.window.resets_at),
      length_min: length,
      // the hours under the curve, on the clock of the person
      hours: [0, 1, 2, 3, 4, 5].map((n) => clock(start + (n * length * 60_000) / 5)),
      running: o.window.running === true,
      used_points: num(o.window.used_points),
      given_back_points: num(o.window.given_back_points),
      unseen_points: num(o.window.unseen_points),
      not_read_points: num(o.window.not_read_points),
      logs_read_at: clock(o.window.logs_read_at),
      read_at: clock(o.window.read_at),
      full_at: clock(o.window.full_at),
    },
    totals: {
      cost_usd: num(o.totals.cost_usd),
      cost_without_points_usd: num(o.totals.cost_without_points_usd),
      requests: num(o.totals.requests),
      sessions: num(o.totals.sessions),
      unpriced_tokens: num(o.totals.unpriced_tokens),
    },
    steps: list(o.steps).map((step) => {
      const top = families.find((family) => family.session_id === step.top_session_id);
      return {
        from: clock(step.from),
        to: clock(step.to),
        from_min: minute(step.from),
        to_min: minute(step.to),
        points: num(step.points),
        cost_usd: num(step.cost_usd),
        read: notReadFrom === null || Date.parse(step.from) < notReadFrom,
        top:
          top === undefined ? null : { project: names.project(top.project), session_id: id(top.session_id) },
      };
    }),
    families: rows,
    rest: {
      count: rest.length,
      points: sum(rest, (family) => num(family.points), 10),
      cost_usd: sum(rest, (family) => num(family.cost_usd), 100),
    },
  };
}

// ---- what the page draws of a session ------------------------------------------------------------------------------------

const cacheOf = (cache) => ({
  write_5m: num(cache.write_5m),
  write_1h: num(cache.write_1h),
  rewrites: num(cache.rewrites),
  rewritten: num(cache.rewritten_5m + cache.rewritten_1h),
  rewritten_usd: num(cache.rewritten_usd),
  rewarm_extra_usd: num(cache.rewarm_extra_usd),
});

const partOf = (part) => ({
  cost_usd: num(part.cost_usd),
  points: num(part.points),
  requests: num(part.requests),
  cache: cacheOf(part.cache),
});

const splitOf = (step) => ({
  cost_usd: num(step.cost_usd),
  main_usd: num(step.main_usd),
  subagents_usd: num(step.subagents_usd),
  runs_usd: num(step.runs_usd),
});

function restOf(all) {
  const rest = all.slice(SHOWN);
  return { count: rest.length, cost_usd: sum(rest, (one) => num(one.cost_usd), 100) };
}

const TIMES = ["span_ms", "main_ms", "subagents_ms", "runs_ms", "asked_ms", "asleep_ms", "between_ms"];
const CALLS = [
  "count",
  "failed",
  "repeated",
  "repeated_after_failure",
  "refused",
  "stopped",
  "no_result",
  "over_minute",
];

const figuresOf = (from, fields) => Object.fromEntries(fields.map((field) => [field, num(from[field])]));

function sessionOf(o, names, clock) {
  return {
    schema: o.schema,
    generated_at: clock(o.generated_at),
    logs_read_at: clock(o.logs_read_at),
    session: {
      session_id: id(o.session.session_id),
      project: names.project(o.session.project),
      host: names.computer(o.session.host),
      title: names.title(o.session.title),
      first_at: clock(o.session.first_at),
      last_at: clock(o.session.last_at),
    },
    transcripts: figuresOf(o.transcripts, ["read", "missing"]),
    windows: list(o.windows).length,
    use: figuresOf(o.use, ["cost_usd", "points", "requests", "sessions", "sub_agents", "unpriced_tokens"]),
    parts: { main: partOf(o.parts.main), subagents: partOf(o.parts.subagents), runs: partOf(o.parts.runs) },
    models: list(o.models).map((one) => ({ model: names.model(one.model), cost_usd: num(one.cost_usd) })),
    step_minutes: num(o.step_minutes),
    steps: list(o.steps).map((step) => ({
      from: clock(step.from),
      ...splitOf(step),
      heaviest: step.from === o.heaviest?.from,
    })),
    heaviest: known(o.heaviest, (step) => ({
      from: clock(step.from),
      to: clock(step.to),
      ...splitOf(step),
      requests: num(step.requests),
      agents_at_once: num(step.agents_at_once),
      model: names.model(step.model),
    })),
    time: known(o.time, (time) => figuresOf(time, TIMES)),
    calls: known(o.calls, (calls) => figuresOf(calls, CALLS)),
    waits: known(o.waits, (waits) =>
      list(waits).map((call) => ({
        run: call.session_id === o.session.session_id ? null : id(call.session_id),
        agent_id: names.agentId(call.agent_id),
        tool: names.tool(call.tool),
        started_at: clock(call.started_at),
        ms: num(call.ms),
        asked: word(call.asked, ["told", "untold", null]),
        outcome: word(call.outcome, ["ok", "failed", "refused", "stopped", "no_result"]),
        over_own_limit: call.over_own_limit === true,
      })),
    ),
    sleeps: known(o.sleeps, (sleeps) =>
      list(sleeps).map((sleep) => ({
        from: clock(sleep.from),
        to: clock(sleep.to),
        ms: num(sleep.ms),
        on: list(sleep.on).map((kind) => word(kind, ["command", "monitor", "wakeup", "other"])),
      })),
    ),
    background_without_end: num(o.background_without_end),
    errors: {
      ...figuresOf(o.errors, ["count", "limit_hits", "retry_ms"]),
      by: list(o.errors.by).map((one) => ({
        error: names.error(one.error),
        status: num(one.status),
        count: num(one.count),
      })),
      only_errors: figuresOf(o.errors.only_errors, ["turns", "ms"]),
    },
    agents: list(o.agents)
      .slice(0, SHOWN)
      .map((agent) => ({
        agent_id: names.agentId(agent.agent_id),
        run: agent.session_id === o.session.session_id ? null : id(agent.session_id),
        type: names.agentType(agent.type),
        began: clock(agent.started_at),
        model: names.model(agent.model),
        ...figuresOf(agent, ["cost_usd", "active_ms", "calls", "failed"]),
      })),
    agents_rest: restOf(o.agents),
    runs: list(o.runs)
      .slice(0, SHOWN)
      .map((run) => ({
        session_id: id(run.session_id),
        project: names.project(run.project),
        host: names.computer(run.host),
        title: names.title(run.title),
        began: clock(run.first_at),
        ...figuresOf(run, ["cost_usd", "active_ms"]),
      })),
    runs_rest: restOf(o.runs),
  };
}

const DRAWN = { "corlecti-meter/window@1": windowOf, "corlecti-meter/session@1": sessionOf };

// ---- the run -------------------------------------------------------------------------------------------------------------

async function read() {
  if (process.stdin.isTTY)
    refuse("nothing came in: pipe corlecti-meter window --json or session <id> --json into this");
  // as a stream: the command before it may still be at work, and a plain read of an empty pipe fails with EAGAIN
  process.stdin.setEncoding("utf8");
  let text = "";
  for await (const part of process.stdin) text += part;
  if (text.trim() === "")
    refuse("nothing came in: the command before it printed no object, look at what it said");
  try {
    return JSON.parse(text);
  } catch {
    return refuse("what came in is not JSON: the command before it needs --json");
  }
}

/** The page may replace an earlier page, and no other file. */
function targetOf(path) {
  const file = resolve(path);
  if (!existsSync(file)) return file;
  if (realpathSync(file) === realpathSync(TEMPLATE))
    refuse("page.html is the template: give the page another name");
  let held = "";
  try {
    held = readFileSync(file, "utf8");
  } catch {
    // a folder, or a file that cannot be read
  }
  return held.includes(MARK) ? file : refuse(`${path} is there already and is no page of this kind`);
}

/** A name on one line of a terminal: quoted, with nothing in it that moves the cursor or turns the direction of the text. */
const quoted = (name) =>
  JSON.stringify(name).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );

const args = process.argv.slice(2);
const keep = args.includes("--keep-names");
const [path, ...more] = args.filter((arg) => arg !== "--keep-names");
if (path === undefined || more.length > 0 || path.startsWith("-")) {
  refuse(
    "say one file to write, and --keep-names if the names may stay: node fill.mjs page.html [--keep-names]",
  );
}
const object = await read();
const schema = typeof object?.schema === "string" ? object.schema : null;
if (schema === null) refuse("what came in has no schema: it is no window and no session of corlecti-meter");
if (!Object.hasOwn(DRAWN, schema)) {
  refuse(
    `it draws one window (corlecti-meter/window@1) or one session (corlecti-meter/session@1), not ${quoted(schema)}`,
  );
}
const file = targetOf(path);
const names = namesOf(keep);
let data;
try {
  data = DRAWN[schema](object, names, clockOf(object.timezone));
} catch {
  refuse(`the object is not complete: a part of ${schema} is missing`);
}
// `<` cannot end the script it stands in, and a function gives the text as it is: `$&` in a name would be a pattern
const json = JSON.stringify(data).replace(/</g, "\\u003c");
const page = readFileSync(TEMPLATE, "utf8").replace(SLOT, () => SLOT.replace("></", () => `>${json}</`));
try {
  writeFileSync(file, page, { mode: 0o600 });
} catch (error) {
  refuse(`${path} cannot be written (${error.code})`);
}

const lines = [...names.kept].map(([kind, some]) => `  ${kind}: ${[...some].map(quoted).join(", ")}`);
const replaced = [...names.labels].map(
  ([key, label]) => `  ${label} stands for ${quoted(JSON.parse(key)[1])}`,
);
if (replaced.length > 0) replaced.unshift("names replaced in it, told only here:");
process.stdout.write(
  [
    `page: ${file}`,
    lines.length === 0 ? "names in it: none" : "names in it, as they are:",
    ...lines,
    ...replaced,
    keep
      ? "Every name was kept. Without --keep-names projects, computers, names and types of sub-agents and tools of connectors are labels."
      : "Projects, computers, names and types of sub-agents and tools of connectors are labels. Times, models, costs and short session ids stay.",
    "",
  ].join("\n"),
);

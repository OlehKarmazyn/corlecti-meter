import { runIngest } from "../../src/sources/ingest.js";
import type { ParsedFile, Source, SourceFile } from "../../src/sources/types.js";
import type { EventInput, RequestInput, SessionInput, Store } from "../../src/store/index.js";
import { remoteHostId } from "../../src/store/remotes.js";

// Stores made from a seed, through `runIngest` and the writers only, so what is in them is what the program itself would keep.
// A test prints the seed it used: the same seed makes the same store again.
//
// Every store holds: streamed copies whose later one has an earlier time or more output, times at :14:59.999 and :15:00.000,
// forks, continued sessions (their files read before or after their source's), sub-agent files of a session, a second computer,
// no folder and no project, a model without a price, a session with a cost and no request, a cost below half of the logged one,
// and a few counts near 2^53 / 1000.

export interface Rng {
  (): number;
  int(from: number, to: number): number;
  pick<T>(list: readonly T[]): T;
  chance(p: number): boolean;
}

export function rngOf(seed: number): Rng {
  let state = seed >>> 0;
  const next = (() => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Rng;
  next.int = (from, to) => from + Math.floor(next() * (to - from + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)] as (typeof list)[number];
  next.chance = (p) => next() < p;
  return next;
}

/** The days the requests fall on: they hold the changes of the clock of October and early November in the zones tested. */
export const FIRST_AT = Date.parse("2026-09-28T00:00:00.000Z");
export const LAST_AT = Date.parse("2026-11-04T00:00:00.000Z");
const QUARTER_MS = 900_000;
const BIG = Math.floor(2 ** 53 / 1000);

const PROJECTS = [null, "/work/alpha", "/work/beta", "-work-gone"] as const;
const MODELS = [
  "claude-opus-5-5",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "mystery-9",
] as const;

/** A time on an edge of a quarter hour, or anywhere in it. */
function timeIn(rng: Rng, from: number, spanMs: number): number {
  const quarter = Math.floor((from + rng() * spanMs) / QUARTER_MS) * QUARTER_MS;
  const inside = rng.pick([0, 1, QUARTER_MS - 1, QUARTER_MS - 1, rng.int(0, QUARTER_MS - 1)]);
  return quarter + inside;
}

const iso = (ms: number): string => new Date(ms).toISOString();

interface Plan {
  sessionId: string;
  host: string | null;
  projectRoot: string | null;
  cwd: string | null;
  start: number;
  requests: RequestInput[];
}

const emptyFile = (): ParsedFile => ({
  requests: [],
  events: [],
  prompts: [],
  sessions: [],
  skippedLines: 0,
});

function requestOf(rng: Rng, plan: Plan, id: string, at: number): RequestInput {
  const big = rng.chance(0.004);
  return {
    tsUtc: iso(at),
    tool: "claude_code",
    sessionId: plan.sessionId,
    model: rng.pick(MODELS),
    messageId: `m-${id}`,
    requestKey: `r-${id}`,
    input: big ? BIG - rng.int(0, 1000) : rng.int(0, 4000),
    output: rng.int(1, 900),
    cacheRead: rng.int(0, 90_000),
    cacheW5m: rng.int(0, 3000),
    cacheW1h: rng.chance(0.3) ? rng.int(0, 3000) : 0,
    thinking: rng.int(0, 200),
    serviceTier: rng.chance(0.8) ? "standard" : null,
    speed: "standard",
    ccVersion: rng.pick(["2.1.0", "2.1.1"]),
    srcFile: `/logs/${plan.sessionId}.jsonl`,
    cwd: rng.chance(0.15) ? null : plan.cwd,
    projectRoot: plan.projectRoot,
    gitRemote: plan.projectRoot === null ? null : "https://example.com/org/repo.git",
    gitBranch: "main",
    effort: "high",
    entrypoint: "cli",
    usageRest: rng.pick([null, '{"server_tool_use":{"web_search_requests":1}}', '{"inference_geo":"eu"}']),
  };
}

/** The copy that was streamed later: more output, sometimes an earlier time. */
function streamed(rng: Rng, request: RequestInput): RequestInput {
  const earlier = rng.chance(0.5);
  return {
    ...request,
    tsUtc: earlier
      ? iso(Date.parse(request.tsUtc) - rng.pick([1, QUARTER_MS, rng.int(1, 7_200_000)]))
      : request.tsUtc,
    output: (request.output ?? 0) + rng.int(1, 500),
    srcFile: rng.chance(0.3) ? `/logs/copy-${request.sessionId}.jsonl` : request.srcFile,
  };
}

interface FileOfHost {
  host: string | null;
  parsed: ParsedFile;
}

/** The files of one seed, in the order they are read. */
export function randomFiles(seed: number): FileOfHost[][] {
  const rng = rngOf(seed);
  const files: FileOfHost[] = [];
  const plans: Plan[] = [];
  let serial = 0;
  const make = (sessionId: string, host: string | null): Plan => {
    const projectRoot = rng.pick(PROJECTS);
    const cwd =
      projectRoot === null ? rng.pick([null, "/tmp/x"]) : rng.pick([projectRoot, `${projectRoot}/sub`]);
    const plan: Plan = {
      sessionId,
      host,
      projectRoot,
      cwd,
      start: timeIn(rng, FIRST_AT, LAST_AT - FIRST_AT - 86_400_000),
      requests: [],
    };
    plans.push(plan);
    return plan;
  };
  const fill = (plan: Plan, count: number, spanMs: number): RequestInput[] => {
    const made = Array.from({ length: count }, () =>
      requestOf(rng, plan, `${seed}-${serial++}`, timeIn(rng, plan.start, spanMs)),
    );
    plan.requests.push(...made);
    return made;
  };
  const sessionRecord = (plan: Plan, cost: number | null): SessionInput => {
    const stamps = plan.requests.map((r) => r.tsUtc).sort();
    return {
      sessionId: plan.sessionId,
      tool: "claude_code",
      projectRoot: plan.projectRoot,
      firstTs: stamps[0] ?? iso(plan.start),
      lastTs: stamps.at(-1) ?? iso(plan.start),
      ccCostUsd: cost,
      ccModelUsage: cost === null ? null : JSON.stringify({ "claude-opus-5-5": { costUSD: cost * 0.7 } }),
    };
  };
  const fileOf = (plan: Plan, parsed: Partial<ParsedFile>): void => {
    files.push({ host: plan.host, parsed: { ...emptyFile(), ...parsed } });
  };

  const sessions = rng.int(6, 10);
  for (let i = 0; i < sessions; i++) {
    const plan = make(`s${seed}-${i}`, i === 1 ? remoteHostId("pc") : null);
    const own = fill(plan, rng.int(1, 30), rng.pick([QUARTER_MS, 3 * 3_600_000, 2 * 86_400_000]));
    const cost = rng.chance(0.5) ? rng.pick([0.000001, rng() * 3, rng() * 40]) : null;
    const prompts = own.slice(0, 2).map((r) => ({
      tsUtc: r.tsUtc,
      tool: "claude_code",
      sessionId: plan.sessionId,
      projectRoot: plan.projectRoot,
      chars: 10,
      isSlashCommand: false,
    }));
    fileOf(plan, { requests: own, sessions: [sessionRecord(plan, cost)], prompts });
    // streamed copies of some of them, in a file read later or earlier
    const copies = own.filter(() => rng.chance(0.3)).map((r) => streamed(rng, r));
    if (copies.length > 0) fileOf(plan, { requests: copies });
    // the file of a sub-agent of the same session
    if (rng.chance(0.4)) {
      const sub = fill(plan, rng.int(1, 8), 3_600_000).map((r) => ({
        ...r,
        agentId: rng.pick(["agent-a", "agent-b"]),
        attributionAgent: "Explore",
      }));
      const again = sub.filter(() => rng.chance(0.4)).map((r) => ({ ...r, agentId: "agent-0" }));
      fileOf(plan, { requests: [...sub, ...again] });
    }
  }

  // forks: the fork's file repeats the first requests of its source under its own id
  for (let i = 0; i < rng.int(1, 2); i++) {
    const source = rng.pick(plans.filter((p) => p.host === null && p.requests.length > 0));
    const fork = make(`fork${seed}-${i}`, null);
    fork.start = source.start;
    const shared = source.requests.slice(0, rng.int(1, source.requests.length)).map((r) => ({
      ...r,
      sessionId: fork.sessionId,
    }));
    const own = fill(fork, rng.int(0, 5), 3_600_000);
    const forked: EventInput = {
      type: "forked_from",
      tsUtc: iso(fork.start),
      sessionId: fork.sessionId,
      payload: { sourceSessionId: source.sessionId },
    };
    fileOf(fork, {
      requests: [...shared, ...own],
      events: rng.chance(0.7) ? [forked] : [],
      sessions: [sessionRecord(fork, rng.chance(0.5) ? rng() * 5 : null)],
    });
  }

  // a session that continues another one: its file repeats the predecessor's requests
  for (let i = 0; i < rng.int(1, 2); i++) {
    const before = rng.pick(plans.filter((p) => p.host === null && p.requests.length > 0));
    const after = make(`next${seed}-${i}`, null);
    after.start = before.start;
    const end = before.requests
      .map((r) => r.tsUtc)
      .sort()
      .at(-1) as string;
    const copies = before.requests.map((r) => ({ ...r, sessionId: after.sessionId }));
    const own = fill(after, rng.int(1, 6), 3 * 3_600_000).map((r) => ({
      ...r,
      tsUtc: iso(Date.parse(end) + 1 + rng.int(0, 3_600_000)),
    }));
    fileOf(after, { requests: [...copies, ...own], sessions: [sessionRecord(after, rng() * 8)] });
    fileOf(before, {
      events: [
        {
          type: "continued_in",
          tsUtc: end,
          sessionId: before.sessionId,
          payload: { successorSessionId: after.sessionId },
        },
      ],
    });
  }

  // a cost and no request
  const bare = make(`bare${seed}`, null);
  fileOf(bare, { sessions: [sessionRecord(bare, 1.25)] });

  // shuffled, then read in two to four runs
  for (let i = files.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [files[i], files[j]] = [files[j] as FileOfHost, files[i] as FileOfHost];
  }
  const runs = rng.int(2, 4);
  return Array.from({ length: runs }, (_, run) => files.filter((_, i) => i % runs === run));
}

/** Reads the files of `seed` into the store, run by run, as the ingest does it. */
export function fillRandomStore(store: Store, seed: number): void {
  let serial = 0;
  for (const run of randomFiles(seed)) {
    for (const host of [null, remoteHostId("pc")]) {
      const own = run.filter((file) => file.host === host);
      const byPath = new Map<string, ParsedFile>();
      const listed: SourceFile[] = own.map((file) => {
        const path = `/random/${seed}/${serial++}`;
        byPath.set(path, file.parsed);
        return { path, size: 1, mtime: 1 };
      });
      const source: Source = {
        name: "random",
        parserVersion: 1,
        discover: () => listed,
        parse: (file) => byPath.get(file.path) as ParsedFile,
      };
      runIngest(source, "/random", {
        reader: store,
        writer: store,
        ...(host === null ? {} : { hostId: host }),
      });
    }
  }
}

/// <reference lib="dom" />
import type { DashboardBoard, DashboardSetting } from "../../../contract/dashboard.js";
import { rhythmText } from "../../../rules/rhythm.js";
import { esc, frame } from "./format.js";

/** A setting's JSON value in words: a boolean as On / Off, null as "not set", a string without its quotes, seconds as a rhythm. */
function settingWords(key: string, json: string): string {
  if (key.endsWith("Seconds") && /^\d+$/.test(json)) return rhythmText(Number(json));
  if (json === "true") return "On";
  if (json === "false") return "Off";
  if (json === "null") return "not set";
  if (json.startsWith('"')) {
    try {
      const text: unknown = JSON.parse(json);
      if (typeof text === "string") return text;
    } catch {
      // not one JSON string: shown as it is
    }
  }
  return json;
}

/** The command and its button. The line that is no command (`edit config.json`) has neither; without the script no button. */
function copyLine(change: string): string {
  if (!change.startsWith("meter ")) return "";
  // a value is still to be typed: what is copied ends where the typing starts
  const copied = change.replace(/<value>$/, "");
  return `<span class="copy-line"><code class="mono">${esc(change)}</code><button type="button" class="btn copy" data-copy="${esc(copied)}" aria-live="polite" data-js hidden>Copy command</button></span>`;
}

const NO_BOARD = `<p class="note">No board is configured: nothing is published and the figures stay on this Mac. To make one, run <code class="mono">meter setup</code>.</p>`;

/** One card: the board's name and kind, which projects, how its rows are signed, whether it publishes, and each item. */
function boardCard(board: DashboardBoard, changes: ReadonlyMap<string, string>): string {
  if (board.board === false) return NO_BOARD;
  const kind = board.kind === "file" ? "Folder" : "Corlecti Map board";
  const projects =
    board.projects === "all"
      ? "All projects"
      : `${board.projects.length} chosen projects: ${board.projects.join(", ")}`;
  const items = board.items
    .map((item) => {
      const mark = item.sent
        ? '<span class="bd-mark bd-sent" role="img" aria-label="Sent">\u2713</span>'
        : '<span class="bd-mark bd-held" role="img" aria-label="Not sent">\u2014</span>';
      const why = item.sent || item.why === null ? "" : `<span class="bd-why">${esc(item.why)}</span>`;
      const change = item.key === null ? "" : copyLine(changes.get(item.key) ?? "");
      return `<li class="bd-item">${mark}<span class="bd-text"><span class="bd-label">${esc(item.label)}</span><span class="bd-what">${esc(item.what)}</span>${why}${change}</span></li>`;
    })
    .join("\n");
  return `<div class="bd-card">
<div class="bd-head"><h3 class="bd-name">${esc(board.name)}</h3><span class="bd-kind">${esc(kind)}</span><span class="bd-state${board.enabled ? " bd-on" : ""}">${board.enabled ? "Publishing" : "Off"}</span></div>
<p class="bd-meta">${esc(projects)} \u00b7 ${esc(`Computer name on its rows: "${board.host}"`)}</p>
<ul class="bd-items">
${items}
</ul>
</div>`;
}

/** The settings of this Mac that no board decides: the plan limits and the general ones, each in words with its help. */
function macRows(settings: readonly DashboardSetting[]): string {
  const rows = settings
    .filter((s) => s.group === "Plan limits" || s.group === "General")
    .map(
      (s) =>
        `<li class="mac-row"><span class="mac-label">${esc(s.label)}</span><span class="mac-value">${esc(settingWords(s.key, s.value))}</span><span class="mac-help">${esc(s.help)}</span>${copyLine(s.change)}</li>`,
    )
    .join("\n");
  return rows === "" ? "" : `<h3>On this Mac</h3>\n<ul class="mac-rows">\n${rows}\n</ul>`;
}

/** The old table, unchanged: key, value and the exact line that changes it, under their group's heading. */
function terminalTable(settings: readonly DashboardSetting[]): string {
  // by group, in the order a group first appears
  const groups: { name: string; rows: DashboardSetting[] }[] = [];
  for (const s of settings) {
    const group = groups.find((g) => g.name === s.group);
    if (group !== undefined) group.rows.push(s);
    else groups.push({ name: s.group, rows: [s] });
  }
  const bodies = groups
    .map((g) => {
      const rows = g.rows
        .map(
          (s) =>
            `<tr><th scope="row"><span class="st-label">${esc(s.label)}</span><span class="st-key mono">${esc(s.key)}</span></th><td class="st-value">${esc(settingWords(s.key, s.value))}</td><td class="st-change mono">${copyLine(s.change) || esc(s.change)}</td></tr>`,
        )
        .join("\n");
      return `<tbody>\n<tr class="st-group"><th scope="colgroup" colspan="3">${esc(g.name)}</th></tr>\n${rows}\n</tbody>`;
    })
    .join("\n");
  return `<div class="tbl st">
<div class="scroll"><table>
<thead><tr><th scope="col">Setting</th><th scope="col">Value</th><th scope="col">To change it</th></tr></thead>
${bodies}
</table></div>
</div>`;
}

/** The settings that say something only about a board: no row of theirs while no board is configured. */
const BOARD_ROWS = ["limits.publish", "service.publishSeconds", "hostLabel"];

/**
 * "Settings": what each board receives (a card per board, from the effective state, not the raw switch), then the settings
 * that stay here, then the table of keys and commands under a closed `<details>`. It only shows: nothing here writes a
 * setting, and a button only copies the command beside it. Only the local page has it (the local shell sets `settings` and
 * `boards`, the board's decoder never does), so the artifact never shows it.
 */
export function settingsPanel(
  settings: readonly DashboardSetting[],
  boards: readonly DashboardBoard[],
): string {
  const noBoard = boards.length > 0 && boards.every((b) => b.board === false);
  const rows = noBoard
    ? settings.filter((s) => !s.key.startsWith("publish.") && !BOARD_ROWS.includes(s.key))
    : settings;
  const changes = new Map(settings.map((s) => [s.key, s.change]));
  const cards =
    boards.length === 0
      ? ""
      : noBoard
        ? NO_BOARD
        : `<h3>What each board receives</h3>\n<div class="bd-cards">\n${boards.map((b) => boardCard(b, changes)).join("\n")}\n</div>`;
  const forAgents = noBoard
    ? ""
    : `<p class="note"><code class="mono">meter config boards --json</code> prints &quot;What each board receives&quot; for an agent.</p>\n`;
  return frame(
    "Settings",
    "",
    `<p class="lead">This page only shows the settings. Change one in the menu bar under Settings, or run its command in a terminal.</p>
${cards}
${macRows(rows)}
<details class="st-more">
<summary>For the terminal and agents</summary>
<p class="note">${esc("After a command, make the page again to see the change: meter dashboard.")}</p>
${forAgents}${terminalTable(rows)}
</details>`,
  );
}

/** How long a button says what it did. */
const SAID_MS = 2000;

/**
 * The "Copy command" buttons: the clipboard where the browser has one (a page opened from a file may not), else the command
 * is selected and copied the old way. It says "Copied" only when it was, else to press the keys.
 */
export function bindCopy(doc: Document): void {
  doc.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement | null)?.closest?.<HTMLElement>("button[data-copy]");
    if (button) void copyCommand(doc, button);
  });
}

async function copyCommand(doc: Document, button: HTMLElement): Promise<void> {
  let copied = false;
  try {
    await doc.defaultView?.navigator.clipboard.writeText(button.getAttribute("data-copy") ?? "");
    copied = doc.defaultView?.navigator.clipboard !== undefined;
  } catch {
    // no clipboard here: the selection below
  }
  const code = button.parentElement?.querySelector("code");
  if (!copied && code) {
    const range = doc.createRange();
    range.selectNodeContents(code);
    const selection = doc.defaultView?.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    copied = doc.execCommand("copy");
  }
  button.textContent = copied ? "Copied" : "Selected: press \u2318C";
  doc.defaultView?.setTimeout(() => {
    button.textContent = "Copy command";
  }, SAID_MS);
}

/**
 * The last line of the local page: what leaves this Mac, by name. The boards are the effective state (a target that publishes
 * and names a board), not a switch.
 */
export function leavesLine(boards: readonly DashboardBoard[]): string {
  const sending = boards.filter((b) => b.enabled && b.board !== false && b.items.some((i) => i.sent));
  if (sending.length === 0) {
    return `<p class="leaves"><span class="ok" aria-hidden="true">●</span> Everything here stays on this Mac. Nothing is published.</p>`;
  }
  const names = sending
    .map((b) => `${esc(b.name)} (${b.kind === "file" ? "a folder" : "a Corlecti Map board"})`)
    .join(", ");
  return `<p class="leaves"><span class="out" aria-hidden="true">▲</span> Published to ${names}: counts, costs, and the names of projects and models, never prompts or file paths. Settings has the full list.</p>`;
}

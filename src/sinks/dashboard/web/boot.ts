import { esc } from "./format.js";
import { interact } from "./interact.js";
import { APPROVAL_TEXT, createLive, type LiveMcp, type LiveState, NO_MCP_TEXT } from "./live.js";
import { model } from "./model.js";
import { renderPage } from "./page.js";
import { NO_VIEWS, type PageViews, pageViews } from "./views.js";

// The artifact's boot: reads the board id from the page, asks the platform for the viewer's connector and renders every state
// of `createLive` into `#meter-root`. Browser code: it touches the document only through the `doc` it is given.

const BOOT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOOT_NO_START = "This page could not start.";
const BOOT_NO_DRAW = "This page could not draw the board's data.";

function bootText(text: string): string {
  return `<main><p class="empty">${esc(text)}</p></main>`;
}

export async function bootLive(doc: Document): Promise<void> {
  const root = doc.getElementById("meter-root");
  if (root === null) return;
  let handle: { refresh(): void } | null = null;
  // the later views of the rows on show, made when the first of them is asked for
  let views: () => PageViews = () => NO_VIEWS;
  try {
    let board: unknown = null;
    try {
      board = JSON.parse(doc.getElementById("meter-board")?.textContent ?? "");
    } catch {
      board = null;
    }
    const boardId = (board as { boardId?: unknown } | null)?.boardId;
    const server = (board as { server?: unknown } | null)?.server;
    if (
      typeof boardId !== "string" ||
      !BOOT_UUID.test(boardId) ||
      typeof server !== "string" ||
      server === ""
    ) {
      root.innerHTML = bootText(BOOT_NO_START);
      return;
    }
    const api = (globalThis as { claude?: { use(name: string): Promise<unknown> } }).claude;
    const mcp = api === undefined ? null : ((await api.use("mcp")) as LiveMcp | null);
    const live = createLive(
      {
        mcp: mcp ?? null,
        server,
        boardId,
        now: () => Date.now(),
        random: () => Math.random(),
        wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      },
      (state: LiveState) => {
        if (state.kind === "loading") return;
        if (state.kind === "ok") {
          let html: string;
          try {
            const input = model(state.data);
            const lines = state.lines.map((line) => `<p class="empty">${esc(line)}</p>`).join("");
            const approve =
              state.approval === true ? `<p><button type="button" data-approve>Approve</button></p>` : "";
            html = `${lines === "" ? "" : `<div class="lines">${lines}${approve}</div>`}${renderPage(input)}`;
            let made: PageViews | null = null;
            views = () => {
              made ??= pageViews(input);
              return made;
            };
          } catch {
            root.innerHTML = bootText(BOOT_NO_DRAW);
            return;
          }
          root.innerHTML = html;
          if (handle === null) handle = interact(doc, { hash: false, views: () => views() });
          else handle.refresh();
          if (state.approval === true)
            doc.querySelector("[data-approve]")?.addEventListener("click", () => live.approve());
        } else if (state.kind === "needs-approval") {
          root.innerHTML = `<main><p class="empty">${esc(APPROVAL_TEXT)}</p><p><button type="button" data-approve>Approve</button></p></main>`;
          doc.querySelector("[data-approve]")?.addEventListener("click", () => live.approve());
        } else root.innerHTML = bootText(state.kind === "no-mcp" ? NO_MCP_TEXT : state.text);
      },
    );
    live.start();
  } catch {
    root.innerHTML = bootText(BOOT_NO_START);
  }
}

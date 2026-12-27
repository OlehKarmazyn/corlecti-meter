import { ARTIFACT_SKIP, bundleSource } from "./bundle.js";
import { FONT_FACES } from "./fonts.js";
import { assertScriptEmbeddable } from "./local.js";
import { STYLE } from "./web/style.js";

// The artifact shell: one HTML document that holds no figure and no key. It carries the board id and the
// bundle, and reads the board with the viewer's connector `Corlecti Map` when it runs. The meter writes it and never
// publishes it. Node-side; the browser never imports it.

export const ARTIFACT_SERVER = "Corlecti Map";

/** The capability the page needs, byte for byte, declared by whoever publishes the page. */
export const ARTIFACT_CAPABILITIES = `${JSON.stringify({ mcp: { servers: [{ server: ARTIFACT_SERVER, tools: ["list_datasets", "query_dataset"] }] } })}\n`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The artifact document for a board. `boardId` must have the shape of a UUID, else this throws. */
export function artifactPage(boardId: string): string {
  if (!UUID.test(boardId)) throw new Error("the board id is not a UUID");
  const script = `${bundleSource(undefined, ARTIFACT_SKIP)}\nMeterDashboard.bootLive(document);`;
  assertScriptEmbeddable(script);
  // `<` as <: nothing in the JSON can end the element or open a tag
  const board = JSON.stringify({ boardId, server: ARTIFACT_SERVER }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Corlecti Meter</title>
<style>
${FONT_FACES}
${STYLE}
</style>
</head>
<body>
<div id="meter-root"><p class="empty">Reading the board…</p></div>
<script type="application/json" id="meter-board">${board}</script>
<script>${script}</script>
</body>
</html>
`;
}

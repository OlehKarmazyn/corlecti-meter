import { esc } from "./format.js";
import type { PageInput } from "./model.js";
import { isShown, PANELS, type Panel, type PanelPlace } from "./panels.js";

// The page's body: the tooltip, `<main>` with one `<section data-panel>` per panel the input has tables for (the blocks in
// `.page`, a project's page and the settings after it), and the footer. No `<html>`, `<head>` or `<script>`: the local shell
// and the artifact shell wrap it. Pure; every string of the input goes through `esc`.

/** The one address the page may link to: the family footer line (workspace footer standard, tool size). */
export const FAMILY_URL = "https://corlecti.com";

export function renderPage(input: PageInput): string {
  const first = input.days[0];
  const today = input.days[input.days.length - 1];
  if (first === undefined || today === undefined) throw new Error("the dashboard needs at least one day");
  const shown = PANELS.filter((panel) => isShown(panel, input));
  const section = (panel: Panel): string =>
    `<section data-panel="${panel.id}"${panel.attrs === undefined ? "" : ` ${panel.attrs}`}>${panel.render(input)}</section>`;
  const at = (place: PanelPlace): string =>
    shown
      .filter((panel) => panel.place === place)
      .map(section)
      .join("\n");
  // two rows hold two panels side by side; everything else has a row of its own, in the panels' order
  const beside = (place: PanelPlace): string => {
    const inside = at(place);
    return inside === "" ? "" : `<div class="${place}">\n${inside}\n</div>`;
  };
  const rows: string[] = [];
  for (const panel of shown) {
    if (panel.place === "row") rows.push(section(panel));
    else if (panel.place === "hero" || panel.place === "two") {
      if (shown.find((p) => p.place === panel.place) === panel) rows.push(beside(panel.place));
    }
  }
  return `<div class="tip" id="tip" role="tooltip" hidden></div>
<main data-today="${esc(today.period.period)}" data-first="${esc(first.period.period)}" data-tz="${esc(input.tz)}">
${at("top")}
<div class="page">
${rows.join("\n")}
</div>
${at("view")}
<footer class="family">Corlecti Meter — a <a href="${FAMILY_URL}" target="_blank" rel="noopener noreferrer">Corlecti</a> tool</footer>
</main>
`;
}

// The Corlecti mark: a rounded square with a C cut out of it, both arms of the C ended by one slanted line. One path
// (viewBox 512, `evenodd`), so it takes one colour and the C shows what is behind it: a dark square on the light page, a
// light one on the dark page. The C is a horseshoe magnet too, and Meter colours its two poles amber, a second path over the
// ends of the arms. Only the mark; the page's title stays text.

const MARK =
  "M114 0H398A114 114 0 0 1 512 114V398A114 114 0 0 1 398 512H114A114 114 0 0 1 0 398V114A114 114 0 0 1 114 0Z" +
  "M416 96H264A160 160 0 0 0 264 416H336L352 352H264A88 96 0 0 1 264 160H400Z";
const POLES = "M356 96H416L400 160H340ZM276 352H352L336 416H260Z";

/** The tab icon's colours, for a tab icon reads no page style: the square and the poles, on a light tab and on a dark one. */
const ICON_LIGHT = { square: "#12110e", poles: "#f0b34a" };
const ICON_DARK = { square: "#fafaf7", poles: "#b87a10" };

const iconFill = (c: { square: string; poles: string }): string =>
  `path{fill:${c.square}}.poles{fill:${c.poles}}`;

/** The mark inline in the page, beside the title. */
export function markInline(size: number): string {
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="${MARK}"/><path class="poles" d="${POLES}"/></svg>`;
}

/**
 * The tab icon: the same mark as a standalone SVG in a `data:` URI. A standalone SVG needs its namespace name
 * (`xmlns`), which is an identifier and is never fetched; base64 keeps it out of the page's text.
 */
export function faviconHref(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 512 512"><style>${iconFill(ICON_LIGHT)}@media(prefers-color-scheme:dark){${iconFill(ICON_DARK)}}</style><path fill-rule="evenodd" d="${MARK}"/><path class="poles" d="${POLES}"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

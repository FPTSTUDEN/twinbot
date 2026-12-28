// Helpers for text typed by users.

/** Flatten user text to one line that is valid in both Discord and XML. */
export function cleanText(value: string): string {
  return value
    // Discord sends mentions and custom emoji as raw IDs, which mean nothing on
    // a printed document.
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<@[!&]?\d+>/g, "@someone")
    .replace(/<#\d+>/g, "#somewhere")
    // Control characters and lone surrogates make the SVG unparseable; bidi
    // overrides could reorder the text around them.
    .replace(/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069\ufffe\uffff]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const MARKDOWN = /[\\*_~`|>#[\]()<@:+-]/g;

export function escapeMarkdown(value: string): string {
  return value.replace(MARKDOWN, "\\$&");
}

export function unescapeMarkdown(value: string): string {
  return value.replace(/\\([\\*_~`|>#[\]()<@:+-])/g, "$1");
}

/** Break text into lines, splitting words that are longer than a line. */
export function wrapText(value: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of value.split(" ")) {
    let rest = Array.from(word);
    const room = width - Array.from(line).length - (line ? 1 : 0);
    if (line && rest.length > room) {
      lines.push(line);
      line = "";
    }
    while (rest.length > width) {
      lines.push(rest.slice(0, width).join(""));
      rest = rest.slice(width);
    }
    line = line ? `${line} ${rest.join("")}` : rest.join("");
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = Array.from(kept[maxLines - 1]).slice(0, width - 1).join("");
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

/** SVG text does not wrap, so return escaped tspans centred on `y`. */
export function svgLines(
  value: string,
  x: number,
  y: number,
  lineHeight: number,
  width: number,
  maxLines: number
): string {
  const lines = wrapText(value, width, maxLines);
  const top = y - ((lines.length - 1) * lineHeight) / 2;
  return lines
    .map(
      (line, index) =>
        `<tspan x="${x}" y="${top + index * lineHeight}">${line
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</tspan>`
    )
    .join("");
}

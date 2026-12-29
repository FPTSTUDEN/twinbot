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

/** Shorten text to a number of UTF-8 bytes without splitting a character. */
export function clipBytes(value: string, max: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= max) return value;
  let size = 3; // The ellipsis.
  let result = "";
  for (const character of value) {
    size += encoder.encode(character).length;
    if (size > max) break;
    result += character;
  }
  return `${result.trimEnd()}…`;
}

// Character widths in ems, rounded up, measured with resvg.
type FontWidths = ReadonlyArray<readonly [number, string]>;
export const ARCHIVO_BOLD: FontWidths = [
  [0.25, " `"], [0.3, "'/\\ijl|’"], [0.35, "!,-.:;I[]ft"], [0.4, "()r{}"],
  [0.5, "*\"“”–"], [0.6, "_vyz#$0123456789Laceksx"], [0.65, "+<=>?FJT^bdghnopqu~ß"],
  [0.75, "EPSVYZÉABCDKRUX"], [0.8, "&HNOQw"], [0.9, "GMm"], [1, "%W…"], [1.05, "@"],
];
export const GARAMOND: FontWidths = [
  [0.2, " '`"], [0.25, "!,.:;ijl’"], [0.35, "-|\"()*IJ[]frst"], [0.4, "/?\\aez{}"],
  [0.45, "$cgvxy“”"], [0.5, "#0123456789S^_ko~"], [0.55, "Fbdhnpquß–"],
  [0.6, "+<=>BELPYÉ"], [0.7, "%ZAKTVw…"], [0.75, "@CGRUX"], [0.85, "&DNOQmH"], [0.95, "MW"],
];
export const GARAMOND_BOLD: FontWidths = [
  [0.25, " ',.;`’"], [0.3, "!:ijl|"], [0.4, "()-\"*?IJ[]st{}"], [0.45, "/\\acefrz“”"],
  [0.55, "#$Svy0123456789<>F^bgkoqux~"], [0.65, "ELZ_dhnpÉß+=BP–"], [0.75, "TY%ACGUV…"],
  [0.85, "&@DKOQRXwHNm"], [0.95, "M"], [1.05, "W"],
];
const UNKNOWN_WIDTH = 1;

function measure(value: string, font: FontWidths): number {
  let width = 0;
  for (const character of value) {
    width += font.find(([, set]) => set.includes(character))?.[0] ?? UNKNOWN_WIDTH;
  }
  return width;
}

/** Like wrapText, but `width` is in ems of a proportional font. */
function wrapMeasured(value: string, font: FontWidths, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of value.split(" ")) {
    const joined = line ? `${line} ${word}` : word;
    if (measure(joined, font) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const character of word) {
      if (line && measure(line + character, font) > width) {
        lines.push(line);
        line = "";
      }
      line += character;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Wrap text at the first of `sizes` that fits the box, or cut it short at the
 * last one. `leading` is the line height as a multiple of the size.
 */
export function fitText(
  value: string,
  font: FontWidths,
  box: { width: number; height: number; sizes: readonly number[]; leading: number }
): { lines: string[]; size: number; cut: boolean } {
  for (const size of box.sizes) {
    const lines = wrapMeasured(value, font, box.width / size);
    if (lines.length * size * box.leading <= box.height) {
      return { lines, size, cut: false };
    }
  }
  const size = box.sizes[box.sizes.length - 1];
  const width = box.width / size;
  const lines = wrapMeasured(value, font, width).slice(
    0,
    Math.max(1, Math.floor(box.height / (size * box.leading)))
  );
  let last = Array.from(lines[lines.length - 1]);
  while (last.length && measure(`${last.join("")}…`, font) > width) last = last.slice(0, -1);
  lines[lines.length - 1] = `${last.join("").trimEnd()}…`;
  return { lines, size, cut: true };
}

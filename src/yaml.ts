import type { Json } from "./types.ts";

/** Words a YAML 1.1 or 1.2 reader may take for a boolean or a null. */
const RESERVED = /^(true|false|yes|no|on|off|null|y|n)$/i;
/** Deliberately narrow: anything else is written as a quoted string, which is always right. */
const PLAIN = /^[A-Za-z_$/][A-Za-z0-9_ ./(){}$+-]*$/;
/** Control characters and line separators: only a quoted string can carry them. */
function unprintable(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x0a) continue;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
    if (code === 0x2028 || code === 0x2029 || code === 0xfeff) return true;
  }
  return false;
}

function text(value: string): string {
  return PLAIN.test(value) && !value.endsWith(" ") && !RESERVED.test(value)
    ? value
    : JSON.stringify(value);
}

/** A multi-line string that can be written as a literal block, line for line. */
function literal(value: string): string[] | null {
  if (!value.includes("\n") || unprintable(value)) return null;
  const keep = value.endsWith("\n");
  const lines = (keep ? value.slice(0, -1) : value).split("\n");
  if (lines.at(-1) === "" || lines.some((line) => line.endsWith(" "))) return null;
  if ((lines[0] as string).startsWith(" ") || lines[0] === "") return null;
  return [keep ? "|" : "|-", ...lines];
}

function scalar(value: null | boolean | number | string): string {
  if (typeof value === "string") return text(value);
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("a number in the document is not finite");
  }
  return String(value);
}

function lines(value: Json, indent: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const [first, ...rest] = inline(item) ?? lines(item, `${indent}  `);
      return [`${indent}- ${(first as string).trimStart()}`, ...rest];
    });
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => {
      const name = `${indent}${text(key)}:`;
      const short = inline(child);
      if (short) return [`${name} ${short[0]}`];
      const block = typeof child === "string" ? literal(child) : null;
      if (block) {
        const [style, ...body] = block;
        return [
          `${name} ${style}`,
          ...body.map((line) => (line === "" ? "" : `${indent}  ${line}`)),
        ];
      }
      return [name, ...lines(child, `${indent}  `)];
    });
  }
  return [indent + scalar(value)];
}

/** The one-line form of a value, when it has one. */
function inline(value: Json): [string] | null {
  if (Array.isArray(value)) return value.length === 0 ? ["[]"] : null;
  if (typeof value === "object" && value !== null) {
    return Object.keys(value).length === 0 ? ["{}"] : null;
  }
  if (typeof value === "string" && literal(value)) return null;
  return [scalar(value)];
}

/** Writes a JSON value as block-style YAML that any YAML 1.1 or 1.2 reader gives back unchanged. */
export function toYaml(value: Json): string {
  const short = inline(value);
  if (short) return `${short[0]}\n`;
  if (typeof value === "string") return `${JSON.stringify(value)}\n`;
  return `${lines(value, "").join("\n")}\n`;
}

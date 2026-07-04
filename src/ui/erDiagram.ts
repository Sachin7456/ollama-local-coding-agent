// erDiagram — render a Mermaid-style `erDiagram` as ASCII entity boxes + a relationship list, so schemas drawn by
// the model actually show up in the terminal (and double as a box-drawing test). We parse a practical subset of
// Mermaid: `ENTITY { type name [PK|FK] ... }` blocks and `A <card>--<card> B : label` relationships. Layout packs
// the rounded entity boxes into rows that fit the width, then lists the relationships beneath with cardinality
// arrows. Pure → unit-testable (no I/O).

import { type Theme, makeTheme } from "./theme.ts";
import { stringWidth } from "./width.ts";

export interface ErField {
  type: string;
  name: string;
  key?: string; // PK / FK / UK
}
export interface ErEntity {
  name: string;
  fields: ErField[];
}
export interface ErRel {
  from: string;
  to: string;
  left: string; // raw left cardinality token, e.g. "||" or "}o"
  right: string;
  label: string;
}
export interface ErModel {
  entities: ErEntity[];
  rels: ErRel[];
}

/** True if `text` (a fenced block's body) looks like a Mermaid erDiagram we can render. */
export function isErDiagram(text: string): boolean {
  return /^\s*erDiagram\b/.test(text);
}

/** Parse the Mermaid erDiagram subset. Unknown lines are skipped (best-effort, never throws). */
export function parseErDiagram(text: string): ErModel {
  const entities: ErEntity[] = [];
  const rels: ErRel[] = [];
  const lines = text.split("\n");
  let cur: ErEntity | null = null;
  const relRe = /^\s*(\w+)\s+([|}o{][|}o{]?)--([|}o{][|}o{]?)\s+(\w+)\s*:\s*(.+?)\s*$/;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^erDiagram\b/.test(line)) continue;
    if (cur) {
      if (line === "}") {
        cur = null;
        continue;
      }
      // a field line: "type name [PK|FK|UK]" (Mermaid order) — tolerate 1-3 tokens
      const toks = line.replace(/[",]/g, "").split(/\s+/).filter(Boolean);
      if (toks.length >= 2) cur.fields.push({ type: toks[0], name: toks[1], key: /^(PK|FK|UK)$/i.test(toks[2] ?? "") ? toks[2].toUpperCase() : undefined });
      else if (toks.length === 1) cur.fields.push({ type: "", name: toks[0] });
      continue;
    }
    const open = /^(\w+)\s*\{$/.exec(line);
    if (open) {
      cur = { name: open[1], fields: [] };
      entities.push(cur);
      continue;
    }
    const r = relRe.exec(line);
    if (r) {
      rels.push({ from: r[1], left: r[2], right: r[3], to: r[4], label: r[5] });
      // a relationship can also introduce entities that have no field block
      for (const name of [r[1], r[4]]) if (!entities.some((e) => e.name === name)) entities.push({ name, fields: [] });
    }
  }
  return { entities, rels };
}

/** One rounded entity box as an array of equal-width lines. */
function entityBox(e: ErEntity, t: Theme): string[] {
  const plain = (f: ErField): string => `${f.type ? f.type + " " : ""}${f.name}${f.key ? " " + f.key : ""}`;
  const bodyW = Math.max(stringWidth(e.name), ...e.fields.map((f) => stringWidth(plain(f))), 3);
  // top rule carries the title: "╭─ NAME ───╮" (interior width = bodyW + 2 to match the field rows/bottom)
  const top = t.dim("╭─ ") + t.accent(e.name) + t.dim(" " + "─".repeat(Math.max(1, bodyW - stringWidth(e.name) - 1)) + "╮");
  const row = (f: ErField): string => {
    const styled = `${f.type ? t.dim(f.type) + " " : ""}${f.name}${f.key ? " " + t.accent(f.key) : ""}`;
    return t.dim("│ ") + styled + " ".repeat(bodyW - stringWidth(plain(f))) + t.dim(" │");
  };
  const bot = t.dim("╰" + "─".repeat(bodyW + 2) + "╯");
  // an empty entity still shows a titled box (a blank body row)
  return e.fields.length ? [top, ...e.fields.map(row), bot] : [top, t.dim("│ ") + " ".repeat(bodyW) + t.dim(" │"), bot];
}

/** Join several boxes side by side (padded to equal height), with a gap between them. */
function joinSideBySide(boxes: string[][], gap = 2): string[] {
  const height = Math.max(...boxes.map((b) => b.length));
  const widths = boxes.map((b) => Math.max(...b.map((l) => stringWidth(l))));
  const out: string[] = [];
  for (let i = 0; i < height; i++) {
    let row = "";
    for (let b = 0; b < boxes.length; b++) {
      const line = boxes[b][i] ?? "";
      row += line + " ".repeat(widths[b] - stringWidth(line) + (b < boxes.length - 1 ? gap : 0));
    }
    out.push(row);
  }
  return out;
}

/** A one-glyph hint for a Mermaid cardinality token (crow's-foot → ASCII-ish). */
function card(tok: string): string {
  if (/\}o|o\{/.test(tok)) return "o<"; // zero-or-many
  if (/\}\||\|\{/.test(tok)) return "|<"; // one-or-many
  if (/o\||\|o/.test(tok)) return "o|"; // zero-or-one
  return "||"; // exactly one
}

/** Render the whole diagram: entity boxes packed into rows that fit `cols`, then the relationship list. */
export function renderErDiagram(model: ErModel, cols: number, t: Theme = makeTheme(false)): string {
  const out: string[] = [];
  const boxes = model.entities.map((e) => entityBox(e, t));
  // pack boxes greedily into rows within the width
  let rowBoxes: string[][] = [];
  let rowW = 0;
  const flush = (): void => {
    if (rowBoxes.length) out.push(...joinSideBySide(rowBoxes), "");
    rowBoxes = [];
    rowW = 0;
  };
  for (const b of boxes) {
    const bw = Math.max(...b.map((l) => stringWidth(l)));
    if (rowBoxes.length && rowW + bw + 2 > cols) flush();
    rowBoxes.push(b);
    rowW += bw + 2;
  }
  flush();
  if (model.rels.length) {
    out.push(t.dim("relationships:"));
    for (const r of model.rels) {
      out.push("  " + t.accent(r.from) + t.dim(` ${card(r.left)}──`) + r.label + t.dim(`──${card(r.right)} `) + t.accent(r.to));
    }
  }
  return out.join("\n").replace(/\n+$/, "");
}

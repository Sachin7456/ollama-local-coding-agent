// Auto-tests: the Mermaid erDiagram subset parser + ASCII box renderer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { isErDiagram, parseErDiagram, renderErDiagram } from "../src/ui/erDiagram.ts";
import { renderMarkdown } from "../src/ui/markdown.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi, stringWidth } from "../src/ui/width.ts";

const SRC = `erDiagram
  USER {
    int id PK
    string name
    string email
  }
  ORDER {
    int id PK
    date created
  }
  USER ||--o{ ORDER : places`;

test("isErDiagram detects the erDiagram header", () => {
  assert.equal(isErDiagram(SRC), true);
  assert.equal(isErDiagram("graph TD\n A-->B"), false);
  assert.equal(isErDiagram("just text"), false);
});

test("parseErDiagram: entities with fields (+ keys) and a relationship", () => {
  const m = parseErDiagram(SRC);
  assert.deepEqual(m.entities.map((e) => e.name), ["USER", "ORDER"]);
  assert.equal(m.entities[0].fields.length, 3);
  assert.deepEqual(m.entities[0].fields[0], { type: "int", name: "id", key: "PK" });
  assert.deepEqual(m.entities[0].fields[1], { type: "string", name: "name", key: undefined });
  assert.equal(m.rels.length, 1);
  assert.deepEqual({ from: m.rels[0].from, to: m.rels[0].to, label: m.rels[0].label }, { from: "USER", to: "ORDER", label: "places" });
});

test("a relationship introduces entities that have no field block", () => {
  const m = parseErDiagram("erDiagram\n A ||--|| B : links");
  assert.deepEqual(m.entities.map((e) => e.name), ["A", "B"]);
  assert.equal(m.rels[0].label, "links");
});

test("renderErDiagram: boxed entities (titles + fields) + a relationships list, rows fit the width", () => {
  const out = stripAnsi(renderErDiagram(parseErDiagram(SRC), 80, makeTheme(true)));
  assert.ok(out.includes("╭─ USER") && out.includes("╭─ ORDER"), "both entity boxes");
  assert.ok(out.includes("int id PK"), "a typed+keyed field");
  assert.match(out, /relationships:/);
  assert.match(out, /USER .*places.* ORDER/);
  for (const line of out.split("\n")) assert.ok(stringWidth(line) <= 80, `line fits: ${line}`);
});

test("narrow width stacks the entity boxes onto separate rows instead of side by side", () => {
  const wide = stripAnsi(renderErDiagram(parseErDiagram(SRC), 80, makeTheme(false)));
  const narrow = stripAnsi(renderErDiagram(parseErDiagram(SRC), 30, makeTheme(false)));
  // side-by-side (wide) puts both titles on one line; stacked (narrow) does not
  const wideTitleLine = wide.split("\n").find((l) => l.includes("USER") && l.includes("ORDER"));
  const narrowTitleLine = narrow.split("\n").find((l) => l.includes("USER") && l.includes("╭"));
  assert.ok(wideTitleLine, "wide: both boxes share a row");
  assert.ok(narrowTitleLine && !narrowTitleLine.includes("ORDER"), "narrow: USER box is on its own row");
  for (const line of narrow.split("\n")) assert.ok(stringWidth(line) <= 30, `box line fits 30: "${line}"`);
});

test("renderMarkdown wires a ```mermaid erDiagram fence to the box renderer", () => {
  const md = "Here is the schema:\n\n\`\`\`mermaid\n" + SRC + "\n\`\`\`\n\ndone.";
  const out = stripAnsi(renderMarkdown(md, makeTheme(false), 80));
  assert.ok(out.includes("╭─ USER"), "the fence rendered as boxes, not raw code");
  assert.ok(!out.includes("erDiagram"), "the mermaid source is not shown verbatim");
  assert.ok(out.includes("done."), "surrounding prose still renders");
});

// Auto-tests: Wave 3C pure cores — markdown tables, secret masking, checkpoints/rewind.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseMdTable, columnWidths, renderMdTable } from "../src/ui/mdTable.ts";
import { renderMarkdown } from "../src/ui/markdown.ts";
import { looksLikeSecret, shannonEntropy, maskSecretPreview, maskSecrets } from "../src/ui/secretMask.ts";
import { rememberTool } from "../src/state/memory.ts";
import { snapshotBeforeWrite, listCheckpoints, rewindPoints, rewindTo } from "../src/state/checkpoints.ts";
import { makeTheme } from "../src/ui/theme.ts";
import { stripAnsi, stringWidth } from "../src/ui/width.ts";

const MD = "| Name | Role |\n|---|---:|\n| alice | dev |\n| bob | ops |";

test("parseMdTable: header/align/rows; rejects non-tables", () => {
  const t = parseMdTable(MD.split("\n"), 0);
  assert.ok(t);
  assert.deepEqual(t!.table.header, ["Name", "Role"]);
  assert.deepEqual(t!.table.align, ["left", "right"]);
  assert.equal(t!.table.rows.length, 2);
  assert.equal(t!.end, 4);
  assert.equal(parseMdTable(["| a |", "not a separator"], 0), null);
  // escaped pipes stay INSIDE a cell (split on unescaped pipes first, then unescape)
  const esc = parseMdTable(["| a\\|b | or |", "|---|---|", "| x\\|y | z |"], 0)!;
  assert.deepEqual(esc.table.header, ["a|b", "or"]);
  assert.deepEqual(esc.table.rows[0], ["x|y", "z"]);
});

test("columnWidths: natural fit kept; shrinks widest column to fit narrow terminals", () => {
  const t = parseMdTable(MD.split("\n"), 0)!.table;
  const wide = columnWidths(t, 80);
  assert.ok(wide[0] >= 5 && wide[1] >= 4); // natural widths
  const narrow = columnWidths({ header: ["a", "b"], align: ["left", "left"], rows: [["x".repeat(50), "y"]] }, 30);
  assert.ok(narrow[0] < 50, "wide column shrunk");
});

test("renderMdTable + renderMarkdown wire-up: box drawing, rows within width", () => {
  const out = renderMarkdown(MD, makeTheme(false), 40);
  assert.ok(out.includes("╭") && out.includes("┴") && out.includes("alice")); // rounded outer corners, square junctions
  for (const line of out.split("\n")) assert.ok(stringWidth(line) <= 40, `line fits: ${line}`);
  const themed = renderMarkdown(MD, makeTheme(true), 60);
  assert.ok(stripAnsi(themed).includes("alice"));
});

test("looksLikeSecret: known shapes, entropy+context; prose passes", () => {
  // Fixtures are built by CONCATENATION so the repo's own static secret scan never sees a token-shaped literal.
  assert.ok(looksLikeSecret("AKIA" + "IOSFODNN7" + "EXAMPLE"));
  assert.ok(looksLikeSecret("token=" + "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"));
  assert.ok(looksLikeSecret("-----BEGIN RSA " + "PRIVATE KEY-----"));
  assert.ok(looksLikeSecret("api_key: " + "Zx9Qw2Ke8Rt4Yu7Io1" + "Pl5Ah3Sd6Fg0Hj2Kl4"));
  assert.equal(looksLikeSecret("please refactor the parser and add tests"), false);
  assert.equal(looksLikeSecret("the quick brown fox jumps over the lazy dog repeatedly"), false);
});

test("looksLikeSecret: provider-prefixed keys and 'ye ek key h' phrasing (the field case) are caught", () => {
  // concatenated fixtures — the repo's own static secret scan must never see a token-shaped literal
  const groq = "gsk_" + "rNabCIkSXphdYzZn3EM7WGdyb3FY";
  assert.ok(looksLikeSecret(groq));
  assert.ok(looksLikeSecret(groq + " ye ek key h")); // typed-in-chat phrasing, no 'api key' context word needed
  assert.ok(looksLikeSecret("hf_" + "AbCdEfGhIjKlMnOpQrStUvWx"));
  assert.ok(looksLikeSecret("csk-" + "abcdEFGH1234ijkl5678MNOP"));
  assert.ok(looksLikeSecret("nvapi-" + "Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8"));
});

test("maskSecrets: masks only the token, keeps the surrounding words (echo/title/replay surface)", () => {
  const groq = "gsk_" + "rNabCIkSXphdYzZn3EM7WGdyb3FYl7M6vYeh";
  const masked = maskSecrets(groq + " ye ek key h");
  assert.ok(!masked.includes(groq), "the raw token is gone");
  assert.ok(masked.includes("ye ek key h"), "the words around it survive");
  assert.ok(masked.includes("…"), "replaced by the head…****…tail preview");
  assert.equal(maskSecrets("please refactor the parser"), "please refactor the parser"); // prose untouched
});

test("remember tool REFUSES credentials (they must never reach the plaintext memory file)", async () => {
  const groq = "gsk_" + "rNabCIkSXphdYzZn3EM7WGdyb3FYl7M6vYeh";
  const res = await rememberTool.execute({ fact: `User shared an API key: ${groq}` }, { cwd: os.tmpdir() } as never);
  assert.match(String(res), /^Refused:/);
  assert.ok(!String(res).includes(groq.slice(4)), "the refusal itself does not repeat the token");
});

test("shannonEntropy + maskSecretPreview basics", () => {
  assert.ok(shannonEntropy("aaaa") < 1);
  assert.ok(shannonEntropy("aB3xQ9mL2pZv8Rt5Yw1Ko7") > 3.5);
  const m = maskSecretPreview("sk-abc" + "def1234567890xyz");
  assert.ok(m.startsWith("sk-abc") && m.includes("****") && !m.includes("1234567890"));
});

test("checkpoints: snapshot → rewindPoints → rewindTo restores pre-write bytes and removes created files", () => {
  const prev = process.env.QWEN_HARNESS_DIR;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qh-ck-"));
  process.env.QWEN_HARNESS_DIR = path.join(tmp, "state");
  try {
    const cwd = path.join(tmp, "proj");
    fs.mkdirSync(cwd, { recursive: true });
    const f1 = path.join(cwd, "a.txt");
    fs.writeFileSync(f1, "v1");
    snapshotBeforeWrite(cwd, "sess1", "t1", "ask one", f1); // pre-state v1
    fs.writeFileSync(f1, "v2"); // the "edit"
    const f2 = path.join(cwd, "new.txt");
    snapshotBeforeWrite(cwd, "sess1", "t2", "ask two", f2); // pre-state: absent
    fs.writeFileSync(f2, "created");
    assert.equal(listCheckpoints(cwd, "sess1").length, 2);
    const pts = rewindPoints(cwd, "sess1");
    assert.equal(pts.length, 2);
    assert.equal(pts[0].label, "ask two"); // newest first
    const restored = rewindTo(cwd, "sess1", pts[1].seq); // back to BEFORE "ask one"
    assert.equal(fs.readFileSync(f1, "utf8"), "v1", "a.txt restored to pre-write bytes");
    assert.equal(fs.existsSync(f2), false, "created file removed");
    assert.equal(restored.length, 2);
    const after = listCheckpoints(cwd, "sess1");
    assert.ok(after.some((e) => e.label === "(before /rewind)"), "a rewind snapshots its targets — rewindable itself");
  } finally {
    if (prev === undefined) delete process.env.QWEN_HARNESS_DIR;
    else process.env.QWEN_HARNESS_DIR = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

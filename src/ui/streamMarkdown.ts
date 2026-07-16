// Streaming block splitter for the live markdown renderer. The answer streams in token by token; markdown can only be
// rendered once a block is WHOLE (a table needs every row, a fence needs its body), and committed scrollback can't be
// un-drawn — so we buffer, and whenever the accumulated text contains COMPLETE top-level blocks we hand those back to be
// rendered + committed, keeping the still-open remainder buffered. Two things are NOT split by a blank line:
//   - a ``` fenced block (a blank inside code is content), and
//   - a TABLE region: LLMs often leave blank lines BETWEEN table rows, so a naive blank-line split would break one table
//     into an empty box + orphan raw rows — instead we gather the whole header→last-row region (dropping the in-between
//     blanks) into ONE clean block, ending it only at a real non-table line or the stream end.
// Pure → unit-testable; no I/O. Input is normalized (CRLF/CR → LF) so a trailing \r never defeats the line checks.

export interface TakenBlocks {
  blocks: string[]; // complete top-level blocks, in order, stripped of their surrounding blank-line delimiters
  rest: string; //     the still-incomplete trailing block (no terminator yet / an open fence/table) — keep buffering it
}

const FENCE_RE = /^\s*```/;
const isRow = (l: string): boolean => /^\s*\|/.test(l); // a table row / separator line starts with a pipe
// a `|---|---:|`-style separator: only pipes/dashes/colons/spaces, with a run of 2+ dashes (matches renderMdTable's rule)
const isSep = (l: string): boolean => {
  const s = l.trim();
  return s.includes("|") && /^[\s|:-]*-{2,}[\s|:-]*$/.test(s);
};

/** Split `buf` into the blocks that are already complete and the incomplete remainder. Append the next streamed chunk
 *  straight onto `rest` (bare concatenation — the last line continues) and re-run. */
export function takeCompleteBlocks(buf: string): TakenBlocks {
  const lines = buf.split(/\r\n|\r|\n/);
  const blocks: string[] = [];
  let cur: string[] = [];
  let inFence = false;
  const endBlock = (): void => {
    if (cur.length) {
      blocks.push(cur.join("\n"));
      cur = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_RE.test(line)) {
      inFence = !inFence; // a ``` line opens or closes a fenced block
      cur.push(line);
      continue;
    }
    if (inFence) {
      cur.push(line);
      continue;
    }

    // A markdown table starts at a row IMMEDIATELY followed by a separator. Gather the whole region so blank lines the
    // model may have sprinkled between rows don't shatter it. The prose before the table (if any) is its own block.
    if (isRow(line) && !isSep(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
      endBlock();
      const table = [line, lines[i + 1]];
      let j = i + 2;
      for (; j < lines.length; j++) {
        if (lines[j].trim() === "") continue; // tolerate a blank between rows — drop it, keep the rows contiguous
        if (isRow(lines[j]) && !isSep(lines[j])) {
          table.push(lines[j]);
          continue;
        }
        break; // a real non-table line ends the table
      }
      if (j >= lines.length) return { blocks, rest: lines.slice(i).join("\n") }; // still open → wait for more input
      blocks.push(table.join("\n"));
      i = j - 1; // resume at the terminating line
      continue;
    }

    if (line.trim() === "") {
      // a blank line at depth 0 ends the current block (consecutive blanks collapse; the delimiter itself is dropped)
      endBlock();
      continue;
    }
    cur.push(line);
  }
  return { blocks, rest: cur.join("\n") };
}

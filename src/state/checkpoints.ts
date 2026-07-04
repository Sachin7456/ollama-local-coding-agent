// File checkpoints for /rewind: BEFORE the harness mutates a file, its current bytes (or its absence) are snapshotted
// under the per-project state dir, keyed to the session and a monotonically-increasing sequence. Rewinding to a
// point restores, for every file touched after it, the EARLIEST post-point snapshot (= the file's state at that
// point). Append-only JSONL manifest + one blob per snapshot; crash-safe (a torn last line is ignored).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { projectDir } from "./session.ts";

export interface CheckpointEntry {
  seq: number;
  task: string; // per-ask id — two asks with IDENTICAL text stay separate rewind points
  label: string; // human anchor — e.g. the user message that caused the edits
  file: string; // absolute path of the mutated file
  blob: string | null; // snapshot blob name, or null when the file did not exist yet
  at: string; // ISO timestamp
}

function ckDir(cwd: string, sessionId: string): string {
  const dir = path.join(projectDir(cwd), "checkpoints", sessionId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function manifestPath(cwd: string, sessionId: string): string {
  return path.join(ckDir(cwd, sessionId), "manifest.jsonl");
}

/** Read the manifest (ignoring a torn trailing line). */
export function listCheckpoints(cwd: string, sessionId: string): CheckpointEntry[] {
  try {
    const out: CheckpointEntry[] = [];
    for (const line of fs.readFileSync(manifestPath(cwd, sessionId), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as CheckpointEntry);
      } catch {
        /* torn tail — ignore */
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Snapshot `absPath`'s CURRENT state before a mutation. Best-effort: failures never block the edit itself.
 *  (No pruning yet — blobs accrue per session; ledger'd as a deferred item.) */
export function snapshotBeforeWrite(cwd: string, sessionId: string, task: string, label: string, absPath: string): void {
  try {
    const dir = ckDir(cwd, sessionId);
    const entries = listCheckpoints(cwd, sessionId);
    const seq = entries.length > 0 ? entries[entries.length - 1].seq + 1 : 1;
    let blob: string | null = null;
    if (fs.existsSync(absPath)) {
      blob = `${seq}-${crypto.createHash("sha1").update(absPath).digest("hex").slice(0, 12)}`;
      fs.copyFileSync(absPath, path.join(dir, blob));
    }
    const entry: CheckpointEntry = { seq, task, label, file: absPath, blob, at: new Date().toISOString() };
    fs.appendFileSync(manifestPath(cwd, sessionId), JSON.stringify(entry) + "\n");
  } catch {
    /* checkpointing is a safety net, never a gate */
  }
}

export interface SessionFileState {
  file: string; // absolute path
  before: string | null; // original content before this session first touched it (null = created this session)
  after: string | null; // current content on disk (null = deleted)
}

/**
 * Every file this session touched, with its ORIGINAL content (the earliest snapshot's blob — pre-session state) and
 * its CURRENT on-disk content. Powers `/diff`: computeLineDiff(before, after) per file shows the whole session's
 * net change. A null `before` means the file was created this session; a null `after` means it was deleted.
 */
export function sessionFileStates(cwd: string, sessionId: string): SessionFileState[] {
  const firstByFile = new Map<string, CheckpointEntry>();
  for (const e of listCheckpoints(cwd, sessionId)) if (!firstByFile.has(e.file)) firstByFile.set(e.file, e);
  let dir: string;
  try {
    dir = ckDir(cwd, sessionId);
  } catch {
    return [];
  }
  const out: SessionFileState[] = [];
  for (const [file, e] of firstByFile) {
    let before: string | null = null;
    if (e.blob) {
      try {
        before = fs.readFileSync(path.join(dir, e.blob), "utf8");
      } catch {
        before = null; // blob missing → treat as created
      }
    }
    let after: string | null = null;
    try {
      after = fs.readFileSync(file, "utf8");
    } catch {
      after = null; // gone → deleted
    }
    out.push({ file, before, after });
  }
  return out;
}

/** Distinct rewind points (one per TASK, anchored at its first seq), newest first — the picker rows. */
export function rewindPoints(cwd: string, sessionId: string): { seq: number; label: string; at: string }[] {
  const seen = new Map<string, { seq: number; label: string; at: string }>();
  for (const e of listCheckpoints(cwd, sessionId)) {
    const key = e.task ?? e.label; // task id keeps repeated identical asks separate
    if (!seen.has(key)) seen.set(key, { seq: e.seq, label: e.label, at: e.at });
  }
  return [...seen.values()].reverse();
}

/**
 * Restore every file touched at/after `fromSeq` to its state just BEFORE that point (earliest snapshot wins per
 * file; a null blob means the file didn't exist — it is removed). The current state of each target is snapshotted
 * FIRST under "(before /rewind)", so a rewind is itself rewindable. Returns the restored file list.
 */
export function rewindTo(cwd: string, sessionId: string, fromSeq: number): string[] {
  let dir: string;
  try {
    dir = ckDir(cwd, sessionId);
  } catch {
    return []; // state dir unavailable — fail safe, restore nothing
  }
  const perFile = new Map<string, CheckpointEntry>();
  for (const e of listCheckpoints(cwd, sessionId)) {
    if (e.seq >= fromSeq && !perFile.has(e.file)) perFile.set(e.file, e); // earliest post-point snapshot
  }
  const undoTask = `rewind-${Date.now().toString(36)}`;
  for (const e of perFile.values()) snapshotBeforeWrite(cwd, sessionId, undoTask, "(before /rewind)", e.file);
  const restored: string[] = [];
  for (const e of perFile.values()) {
    try {
      if (e.blob === null) {
        if (fs.existsSync(e.file)) fs.rmSync(e.file);
      } else {
        fs.copyFileSync(path.join(dir, e.blob), e.file);
      }
      restored.push(e.file);
    } catch {
      /* keep restoring the rest */
    }
  }
  return restored;
}

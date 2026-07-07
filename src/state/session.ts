// Session persistence + resume.
//
// Append-only JSONL transcripts.
// Each session is one file: a `meta` line, then one `message` line per turn-message.
// Append-only => crash-safe and trivially resumable (replay the lines).
//
// Zero deps: node:fs/path/os/crypto only. Writes are synchronous appendFile so
// ordering is guaranteed and there are no interleaving races.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID, createHash } from "node:crypto";
import type { ChatMessage } from "../model/ollamaClient.ts";

export interface SessionMeta {
  id: string;
  createdAt: string;
  model?: string;
  cwd?: string;
  title?: string; // user-given name (via /rename), for search/resume
  resume?: { note: string; stop: string }; // set when the run tapped out (max_turns/loop/…); a short "where was I" note to inject on the next resume, then cleared
}

export interface SessionSummary {
  id: string;
  createdAt: string;
  messages: number;
  firstUser: string;
  title?: string;
}

/** Display label for a session: its title, else the first user message, else "(untitled)". Pure. */
export function sessionTitle(s: { title?: string; firstUser?: string }): string {
  const t = s.title?.trim();
  if (t) return t;
  const f = s.firstUser?.trim();
  return f ? f : "(untitled)";
}

/** Base dir for harness state. Override with QWEN_HARNESS_DIR (used by tests). */
export function harnessDir(): string {
  return process.env.QWEN_HARNESS_DIR ?? path.join(os.homedir(), ".qwen-harness");
}

/** Nearest ancestor containing a `.git` entry (the project/repo root), or null. */
function gitRootOf(cwd: string): string | null {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 64; i++) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}


export function projectKey(cwd: string): string {
  const root = gitRootOf(cwd) ?? path.resolve(cwd);
  const base = (path.basename(root).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40)) || "project";
  const hash = createHash("sha1").update(root).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

/** Per-project state dir under the harness dir (created on demand): <harnessDir>/projects/<projectKey>. */
export function projectDir(cwd: string): string {
  const dir = path.join(harnessDir(), "projects", projectKey(cwd));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Confirm a working dir still exists (e.g. a resumed session's original project may have been moved/deleted).
 * Returns the attempted dir if it's a real directory, else the fallback with `recovered: true` — so the caller
 * can warn cleanly instead of failing later with cryptic ENOENT/EACCES. Pure-ish (fs only) + unit-testable.
 */
export function validateAndRecoverCwd(attempted: string, fallback: string): { cwd: string; recovered: boolean } {
  try {
    if (fs.existsSync(attempted) && fs.statSync(attempted).isDirectory()) return { cwd: attempted, recovered: false };
  } catch {
    /* unreadable → treat as gone */
  }
  return { cwd: fallback, recovered: true };
}

export function sessionsDir(): string {
  const dir = path.join(harnessDir(), "sessions");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sessionFile(id: string): string {
  return path.join(sessionsDir(), `${id}.jsonl`);
}

export class Session {
  readonly id: string;
  readonly file: string;
  readonly meta: SessionMeta;

  constructor(meta: SessionMeta) {
    this.id = meta.id;
    this.meta = meta;
    this.file = sessionFile(meta.id);
  }

  /** Start a brand-new session (writes the meta line). */
  static create(opts: { model?: string; cwd?: string; id?: string; title?: string } = {}): Session {
    const meta: SessionMeta = {
      id: opts.id ?? randomUUID().slice(0, 8),
      createdAt: new Date().toISOString(),
      model: opts.model,
      cwd: opts.cwd,
      title: opts.title,
    };
    const s = new Session(meta);
    fs.writeFileSync(s.file, JSON.stringify({ type: "meta", ...meta }) + "\n");
    return s;
  }

  /** Load a session's meta + reconstructed messages from disk. */
  static load(id: string): { meta: SessionMeta; messages: ChatMessage[] } {
    const file = sessionFile(id);
    if (!fs.existsSync(file)) throw new Error(`Session not found: ${id}`);
    const lines = fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim());
    let meta: SessionMeta | null = null;
    let latestTitle: string | undefined; // a later `/rename` appends a title line; last one wins
    let latestResume: { note: string; stop: string } | undefined; // a later empty-note `resume` line CLEARS it
    const messages: ChatMessage[] = [];
    for (const line of lines) {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue; // skip a corrupt/partial trailing line
      }
      if (e.type === "meta") {
        meta = { id: String(e.id), createdAt: String(e.createdAt), model: e.model as string | undefined, cwd: e.cwd as string | undefined, title: e.title as string | undefined };
      } else if (e.type === "title" && typeof e.title === "string") {
        latestTitle = e.title;
      } else if (e.type === "resume" && typeof e.note === "string") {
        latestResume = e.note ? { note: e.note, stop: String(e.stop ?? "") } : undefined; // empty note = cleared
      } else if (e.type === "message" && e.message) {
        messages.push(e.message as ChatMessage);
      }
    }
    const m = meta ?? { id, createdAt: "unknown" };
    if (latestTitle !== undefined) m.title = latestTitle;
    if (latestResume !== undefined) m.resume = latestResume;
    return { meta: m, messages };
  }

  /** Reopen an existing session for appending. */
  static open(id: string): { session: Session; messages: ChatMessage[] } {
    const { meta, messages } = Session.load(id);
    return { session: new Session(meta), messages };
  }

  /** Append one message (synchronous => ordered + crash-safe). */
  appendMessage(message: ChatMessage): void {
    fs.appendFileSync(this.file, JSON.stringify({ type: "message", ts: new Date().toISOString(), message }) + "\n");
  }
}

/**
 * List saved sessions, newest first. Pass `filterByCwd` to show ONLY the sessions that belong to that project
 * (same `projectKey`), so the list isn't a global mix across every folder. Backward-compatible: no arg = all.
 */
/** Name (or rename) a session — appends a title line (append-only → crash-safe; latest wins on load). */
export function setSessionTitle(id: string, title: string): void {
  const file = sessionFile(id);
  if (!fs.existsSync(file)) throw new Error(`Session not found: ${id}`);
  fs.appendFileSync(file, JSON.stringify({ type: "title", ts: new Date().toISOString(), title }) + "\n");
}

/** Record (or CLEAR, with an empty note) a tap-out resume note — append-only, latest wins, like the title line. */
export function setSessionResume(id: string, note: string, stop = ""): void {
  const file = sessionFile(id);
  if (!fs.existsSync(file)) return; // best-effort — a missing session file just means nothing to annotate
  fs.appendFileSync(file, JSON.stringify({ type: "resume", ts: new Date().toISOString(), note, stop }) + "\n");
}

/** Delete a session's transcript file (best-effort — a missing file is not an error). */
export function deleteSession(id: string): void {
  try {
    fs.rmSync(sessionFile(id), { force: true });
  } catch {
    /* already gone / unwritable — nothing to do */
  }
}

/**
 * Remove sessions that have NO messages (an opened-but-never-used chat leaves a bare meta line on disk and clutters
 * the resume list). Age-gated: only files whose mtime is older than `olderThanMs` are touched, so a concurrently
 * running instance's freshly-created empty session is never deleted out from under it. `keepId` is always spared.
 * Returns the number removed.
 */
export function pruneEmptySessions(now: number, olderThanMs = 60_000, keepId?: string): number {
  const dir = sessionsDir();
  let removed = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".jsonl")) continue;
    const id = f.replace(/\.jsonl$/, "");
    if (id === keepId) continue;
    const file = path.join(dir, f);
    try {
      if (now - fs.statSync(file).mtimeMs < olderThanMs) continue; // too fresh — could be a live instance
      if (Session.load(id).messages.length === 0) {
        fs.rmSync(file, { force: true });
        removed++;
      }
    } catch {
      /* unreadable → leave it alone */
    }
  }
  return removed;
}

export function listSessions(filterByCwd?: string): SessionSummary[] {
  const dir = sessionsDir();
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  const wantKey = filterByCwd !== undefined ? projectKey(filterByCwd) : undefined;
  const out: SessionSummary[] = [];
  for (const f of files) {
    const id = f.replace(/\.jsonl$/, "");
    try {
      const { meta, messages } = Session.load(id);
      if (wantKey !== undefined && (!meta.cwd || projectKey(meta.cwd) !== wantKey)) continue; // other project → skip
      const firstUser = messages.find((m) => m.role === "user")?.content ?? "";
      out.push({ id, createdAt: meta.createdAt, messages: messages.length, firstUser: firstUser.slice(0, 60), title: meta.title });
    } catch {
      if (wantKey === undefined) out.push({ id, createdAt: "?", messages: 0, firstUser: "" }); // unparseable: only when unfiltered
    }
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return out;
}

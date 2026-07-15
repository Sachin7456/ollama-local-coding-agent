// destructiveEffects — PURE 2-tier classification for the destructive-command guard. Given a shell command it returns:
//   - "catastrophic": a recursive delete of a drive/system ROOT, a raw-disk destroyer, OR any delete whose target
//     can't be PROVEN a specific safe folder (dynamic / pipe-sourced / env-var / absent) → HARD DENY. FAIL CLOSED:
//     unprovable ⇒ catastrophic (a false "safe" is one keypress from wiping a disk; a false "catastrophic" is only
//     annoying).
//   - "destructive": a legitimate but IRREVERSIBLE op scoped to a specific target (delete a named folder,
//     git reset --hard, git push --force, …) → ASK EVERY TIME + effect box + never remember.
//   - null: not dangerous.
// Zero-dep, no I/O, best-effort within a token/predicate approach (a full shell parser is out of scope — OPEN-PROBLEMS
// Help002). Detection is TOKEN-BASED (not regex-on-the-raw-string): the shell strips quotes and resolves path
// prefixes before the delete binary parses its options, so a quoted flag ("-rf") and a path-qualified command
// (/bin/rm, \rm) are seen for what they are. Residuals that stay CONTAINMENT-ONLY (not claimed solved, Rule 13):
// directory symlink/junction deletes, base64 / `bash -c` / `python -c` encoded payloads, deep >4-letter flag
// clusters, and any denylist's inherent incompleteness.

export interface DestructiveEffect {
  category: string; // stable id: "recursive-delete" | "reset-hard" | "clean-all" | "push-force" | …
  headline: string; // the red one-liner
  target: string; // extracted path / branch / ref (joined; "" if none)
  result: string; // the plain-English END-STATE sentence
  scope: string; // "this folder tree" | "this repo" | "your working tree" | "the remote"
  reversible: boolean; // false → render ✗
  undoNote: string; // "cannot be undone" | "recoverable via git reflog" | …
  saferAlt?: string; // optional nudge, e.g. "try --force-with-lease"
}

export type Classification = { tier: "catastrophic"; reason: string } | { tier: "destructive"; effect: DestructiveEffect } | null;

// ── tokenizer (quote-aware; a QUOTED token is a value NOT a flag — this is the original `"-p"` bug — EXCEPT a quoted
//    token that is itself a recurse flag, which the shell still parses as an option: see isRecurseFlag) ─────────────
interface Token {
  value: string;
  quoted: boolean;
}
const META = "()&;|"; // shell metacharacters that must NOT glue to an adjacent word (else `(rm`, `&rm`, `/)` hide it)
function tokenize(cmd: string): Token[] {
  const toks: Token[] = [];
  const isMetaFlag: boolean[] = []; // parallel: was toks[i] a lone metachar?
  const re = /"([^"]*)"|'([^']*)'|([()&;|])|([^\s()&;|]+)/g; // a lone metachar is its own token; words stop at metachars
  let m: RegExpExecArray | null;
  let lastEnd = -1;
  while ((m = re.exec(cmd)) !== null) {
    const isMeta = m[3] !== undefined;
    const value = (m[1] ?? m[2] ?? m[3] ?? m[4]) as string;
    const quoted = m[1] !== undefined || m[2] !== undefined;
    // bash concatenates adjacent (no whitespace/metachar between) quoted+unquoted parts into ONE word: 'r'm, r""m, a"b"c.
    if (!isMeta && m.index === lastEnd && toks.length > 0 && !isMetaFlag[isMetaFlag.length - 1]) {
      const prev = toks[toks.length - 1];
      prev.value += value;
      prev.quoted = prev.quoted || quoted;
    } else {
      toks.push({ value, quoted });
      isMetaFlag.push(isMeta);
    }
    lastEnd = re.lastIndex;
  }
  return toks;
}
const isMetaTok = (tok: Token): boolean => !tok.quoted && tok.value.length === 1 && META.includes(tok.value);

const DELETE_ALIAS_G = "remove-item|ri|rm|rd|rmdir|del|erase";
// A delete COMMAND token — the delete name at the start OR after a path separator (/bin/rm, C:\tools\rm.exe, \rm),
// with an optional .exe and any fused cmd switches (del/s). Anchored at end so it can't match a name mid-word.
const DELETE_CMD_TOKEN = new RegExp(`(?:^|[\\\\/])(?:${DELETE_ALIAS_G})(?:\\.exe)?(?:/[a-z]\\w*)*$`, "i");
const PS_DEL_CMDLET = new RegExp(`\\b(?:${DELETE_ALIAS_G})\\b`, "i");
const PIPED_DELETE = new RegExp(`\\|\\s*(?:${DELETE_ALIAS_G})\\b`, "i"); // … | Remove-Item → source not visible
// substitution / env / -LiteralPath as a whole-command signal that a target is dynamic/unknowable
const DYNAMIC_TARGET = /\$\(|`|(?:^|\s)\((?:get-|gci|dir|ls)\b/i;
const CMD_TREE_DEL = /\b(?:rd|rmdir|del|erase)\b[^\n]*\/s\b/i; // cmd rd|rmdir|del /s (fused `del/s` too)
// `find <path> … -delete` or `find <path> … -exec[dir] rm` — a whole-tree delete with no rm/del command token.
const FIND_DELETE = /\bfind\b[^\n]*\s(?:-delete\b|-exec(?:dir)?\s+(?:[^\s]*[\\/])?(?:rm|unlink|shred|truncate)\b)/i;
// raw-disk / filesystem destroyers (not a file delete) — always catastrophic. Covers the deny-floor gaps: format with
// a switch before the drive, sdelete, and non-sd/nvme device nodes (vd/xvd/mmcblk/hd).
const DEV = "(?:sd|nvme|vd|xvd|mmcblk|hd|disk|dm-|md|loop|mapper|rdisk|sr|mtd|nbd|zd)"; // raw block-device node families
const DISK_DESTROYER = new RegExp(
  [
    "\\bmkfs(?:\\.\\w+)?\\b", // make a filesystem (wipes it)
    "\\bwipefs\\b", // erase filesystem signatures
    "\\bblkdiscard\\b", // discard (erase) all blocks on a device
    "\\bbadblocks\\b[^\\n]*\\s-w", // write-mode badblocks destroys the device's data
    "\\bformat\\b[^\\n]*[a-z]:", // format a Windows drive
    "\\b(?:clear-disk|format-volume|remove-partition|initialize-disk|clear-content\\b[^\\n]*[a-z]:)\\b", // PowerShell storage cmdlets
    "\\bdiskpart\\b",
    "\\bsdelete\\b",
    "\\bcipher\\s+/w",
    "\\bdd\\b[^\\n]*\\bof=/dev/", // dd onto a device
    "\\bdd\\b[^\\n]*\\bif=/dev/(?:zero|u?random)\\b", // dd writing zeros/garbage (of= may be a $var device)
    `\\b(?:tee|shred|dd|cp)\\b[^\\n]*/dev/${DEV}`, // tee/shred/cp writing a raw device
    `>{1,2}\\|?\\s*/dev/${DEV}`, // redirect (incl. >> and the >| force form) onto a raw device
    // chmod/chown -R on the ROOT or a top-level system dir (bricks the OS) — deeper paths stay destructive
    "\\b(?:chmod|chown)\\b(?=[^\\n]*\\s-R\\b)[^\\n]*\\s/(?:bin|etc|usr|sbin|lib|lib64|boot|sys|dev|proc|var|root|opt)?(?:\\s|$)",
  ].join("|"),
  "i",
);

// A recurse/tree flag, QUOTE-INSENSITIVE (the shell removes quotes before the binary parses options). Covers POSIX
// short clusters containing r (-r -rf -fr -Rv, ≤4 letters), GNU --recursive, PowerShell -Recurse and its unambiguous
// prefixes (-r … -recurse) honouring an explicit :$false, and the cmd.exe /s tree switch.
function isRecurseFlag(value: string): boolean {
  const v = value.toLowerCase().replace(/["']/g, ""); // strip a fused quote char so an unbalanced-quote `"-rf` still reads as recurse
  if (v === "/s") return true;
  if (v === "--recursive") return true;
  if (/^-[rfivdpwxs]+$/.test(v) && v.includes("r")) return true; // a POSIX rm short-cluster of valid flag letters incl r (-r -rf -fr -ffffr) — excludes -force/-replace (o,c,e,l not rm flags)
  const m = /^(-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?)(?::\s*\$?(true|false|0|1))?$/.exec(v);
  if (m) return m[2] === undefined || m[2] === "true" || m[2] === "1"; // -Recurse:$false / :0 → NOT recursive
  return false;
}

// A token is a FLAG (skip, never a target) if: an unquoted "-…" option, a SHORT cmd-style switch (/s /q /f — 1-2
// letters), or ANY token (even quoted) that is a recurse flag (so a quoted "-rf" is an option, not a folder named -rf).
// A POSIX/UNC absolute path (/etc, /home/x, bare /) is NOT a flag — it's a TARGET (H1). A quoted non-flag like "-p"
// stays a target (the original bug).
function isFlagTok(tok: Token): boolean {
  if (isRecurseFlag(tok.value)) return true;
  return !tok.quoted && (/^-/.test(tok.value) || /^\/[a-z]{1,2}$/i.test(tok.value));
}

// A quoted token counts as the command too (a shell runs `"rm" -rf /` as rm) — DELETE_CMD_TOKEN is anchored, so a
// quoted PHRASE with spaces (a commit message "rm -rf tmp") still won't match; only a bare delete-name does.
// Strip embedded quote / `$` chars first: bash concatenates `r""m`, `rm''`, `'r'm`, `$'rm'` all down to the word `rm`,
// which would otherwise break the separator-anchored DELETE_CMD_TOKEN. (Backslash is NOT stripped — it's a Win32 path
// separator the regex relies on for C:\tools\rm.exe.)
function isDeleteCmdToken(tok: Token): boolean {
  return DELETE_CMD_TOKEN.test(tok.value.replace(/[$"']/g, ""));
}

// Expand simple comma-braces (`/{etc,usr}` → /etc /usr) so a braced set can't hide a catastrophic member, then split
// PowerShell comma-lists. Applied to every extracted target.
function expandBraces(s: string): string[] {
  const m = /^(.*?)\{([^{}]*)\}(.*)$/.exec(s);
  if (!m || !m[2].includes(",")) return [s];
  const out: string[] = [];
  for (const part of m[2].split(",")) out.push(...expandBraces(m[1] + part + m[3]));
  return out;
}
function toTargets(value: string): string[] {
  return expandBraces(value).flatMap((s) => s.split(",").map((x) => x.trim()).filter(Boolean));
}

/** Expand known env-var homes/system dirs to sentinels, strip quotes, lowercase, backslashes → slashes, resolve
 *  mid-path `..`, strip Win32 trailing dots/spaces per segment, trim trailing slashes (except a bare root). A token
 *  still holding $ % ` ( after this is UNKNOWN → treated catastrophic upstream. */
function normalizeTarget(raw: string): string {
  let t = raw.trim();
  t = t
    .replace(/\$env:userprofile|\$home|\$profile|%userprofile%|\$\{env:userprofile\}/gi, "~")
    .replace(/\$env:homedrive\$env:homepath/gi, "~")
    .replace(/\$env:systemroot|\$env:windir|%systemroot%|%windir%/gi, "c:\\windows")
    .replace(/\$env:systemdrive|%systemdrive%/gi, "c:");
  t = t.toLowerCase().replace(/\\/g, "/");
  t = t.replace(/^\/\/[?.]\/(?:unc\/)?/, ""); // strip a Win32 \\?\ / \\.\ extended-length (or \\?\UNC\) prefix → c:/windows
  const unc = t.startsWith("//"); // a UNC \\server\share must keep its leading // (don't collapse it to /)
  t = t.replace(/\/{2,}/g, "/");
  if (unc) t = "/" + t;
  // Win32 strips trailing dots/spaces from a NAME (C:\Windows. → C:\Windows) so that evasion can't dodge the check —
  // but PRESERVE an all-dots segment (".", "..", "...") which are real relative refs, not a trailing-dot name.
  t = t.split("/").map((seg) => (/^\.+$/.test(seg) ? seg : seg.replace(/[.\s]+$/, ""))).join("/");
  // Resolve a mid-path ".." against a preceding concrete segment WITHOUT touching the filesystem, so a redirect into a
  // system dir (/home/../etc, C:\Users\..\Windows) is seen for where it lands. A leading ".." with nothing to pop stays.
  const segList = t.split("/");
  const wasDot = segList[0] !== "" && segList.includes(".") && segList.every((s) => s === "." || s === ""); // "." "./" (relative cwd)
  const out: string[] = [];
  for (const seg of segList) {
    if (seg === ".") continue; // a current-dir no-op — DROP it so it can't block a following ".." resolution
    if (seg === "..") {
      const top = out[out.length - 1];
      if (out.length && top !== "" && top !== "..") out.pop();
      else if (top === "") { /* "/.." → "/" : the root's parent is the root — drop the ".." */ }
      else out.push(seg);
    } else out.push(seg);
  }
  t = out.join("/");
  if (t === "" && wasDot) t = "."; // a bare relative current-dir ref stays "." (destructive), not the empty root
  t = t.replace(/\/\.$/, ""); // drop a trailing "/." → C:\. resolves to the C:\ root
  if (t.length > 1) t = t.replace(/\/+$/, ""); // strip a trailing slash; "/" and "" stay as roots
  return t;
}

const CATASTROPHIC_TARGET = new RegExp(
  "^(?:" +
    [
      "", // empty (root / drive-relative root once slashes stripped)
      "/", // POSIX root
      "~[^/]*", // home root ~ / another user's home ~root ~user (but NOT ~/subdir)
      "[a-z]:", // c:  (drive-relative root)
      "[a-z]:/", // c:/ (drive root)
      "\\*", // *
      "(?:[a-z]:)?/[.\\*?]*[\\*?][.\\*?]*", // a root-level glob: /*  /.*  c:/*  /?  (deletes everything at the root)
      "//[^/]+/[^/]+", // \\server\share (UNC share root)
      // pure-system dirs — ANY subpath is catastrophic (you never legitimately delete inside these)
      "[a-z]:/(?:windows|winnt|system32|program files(?: \\(x86\\))?|programdata|boot|recovery|progra~\\d)(?:/.*)?",
      "/(?:etc|usr|bin|sbin|lib|lib64|boot|dev|proc|sys|var|root|opt|system|library|private|srv)(?:/.*)?",
      // user-container dirs — the container OR one level (a whole user home) is catastrophic; a DEEPER specific folder
      // (C:\Users\me\project, /home/me/proj) is a legit destructive delete → askable, not hard-denied.
      "[a-z]:/users(?:/[^/]+)?",
      "/(?:home|volumes|users|mnt|media)(?:/[^/]+)?",
    ].join("|") +
    ")$",
);

function isCatastrophicTarget(raw: string): boolean {
  const n = normalizeTarget(raw);
  if (/[$%`()"']/.test(n)) return true; // still-dynamic OR a fused quote/paren survived → unprovable → catastrophic
  if (/(?:^|\/)\.\.(?:\/\.\.)*$/.test(n) || /^(?:\.\.\/){2,}/.test(n)) return true; // ../../.. traversal toward root
  return CATASTROPHIC_TARGET.test(n);
}

/** Best-effort target extraction from a delete command (quote-aware; -Path/-LiteralPath consume the next token;
 *  brace/comma-lists expand). `sawCmd`=false → no real delete command token (e.g. only inside a quoted phrase).
 *  `recurse` → a recurse/tree flag was present. `unprovable` (a real recursive delete but a pipe-sourced / dynamic /
 *  no-literal target) → caller treats as catastrophic. */
function extractDeleteTargets(cmd: string): { targets: string[]; unprovable: boolean; sawCmd: boolean; recurse: boolean } {
  const piped = PIPED_DELETE.test(cmd) || DYNAMIC_TARGET.test(cmd);
  const toks = tokenize(cmd);
  const targets: string[] = [];
  let sawCmd = false;
  let endOpts = false; // POSIX `--`: everything after is a TARGET, even a `-p` folder (the `--` form of the -p bug)
  let recurse = CMD_TREE_DEL.test(cmd); // a fused/space `del /s` counts as recurse even though /s isn't its own token
  for (const tok of toks) if (isRecurseFlag(tok.value)) recurse = true;
  for (let i = 0; i < toks.length; i++) {
    if (!sawCmd) {
      if (isDeleteCmdToken(toks[i])) sawCmd = true; // a real delete-command token (path-qualified / \escaped ok)
      continue;
    }
    if (isMetaTok(toks[i])) continue; // a bare shell metachar (the ) of a subshell) is not a target
    if (!endOpts && !toks[i].quoted && toks[i].value === "--") { endOpts = true; continue; }
    if (!endOpts && isFlagTok(toks[i])) {
      if (/^-(?:path|literalpath|lp)$/i.test(toks[i].value)) {
        const next = toks[i + 1];
        if (next && !isFlagTok(next)) {
          targets.push(...toTargets(next.value));
          i++;
        }
      }
      continue; // -Recurse/-Force/-r/-rf/-s/-q/… → skip
    }
    targets.push(...toTargets(toks[i].value)); // positional target (quoted or not)
  }
  if (piped) return { targets, unprovable: true, sawCmd: sawCmd || PS_DEL_CMDLET.test(cmd), recurse };
  return { targets, unprovable: sawCmd && recurse && targets.length === 0, sawCmd, recurse };
}

/** Extract the search roots of a `find` command: the tokens between `find` and the first option/expression. */
function extractFindRoots(cmd: string): string[] {
  const toks = tokenize(cmd);
  const roots: string[] = [];
  let sawFind = false;
  for (const tok of toks) {
    if (!sawFind) {
      if (/^find$/i.test(tok.value)) sawFind = true;
      continue;
    }
    if (/^[-(!]/.test(tok.value)) break; // first predicate/option ends the path list
    roots.push(...toTargets(tok.value));
  }
  return roots;
}

function deleteEffect(targets: string[]): DestructiveEffect {
  const target = targets.join(", ");
  return {
    category: "recursive-delete",
    headline: "PERMANENTLY DELETES files — no Recycle Bin",
    target,
    result: `Permanently deletes ${target || "the target"} and everything inside it — not sent to the Recycle Bin/Trash.`,
    scope: "this folder tree",
    reversible: false,
    undoNote: "cannot be undone",
  };
}

// ── DESTRUCTIVE non-delete patterns (ask + effect box + never-remember) ────────────────────────────────────────────
interface NonDeleteRule {
  re: RegExp;
  effect: (cmd: string) => DestructiveEffect;
}
// git clean only actually deletes when it is NOT a dry run (-n / --dry-run). This guard prefixes both clean rules.
const NOT_DRY_RUN = "(?![^\\n]*\\s-[a-z]*n\\b)(?![^\\n]*--dry-run)";
const NON_DELETE: NonDeleteRule[] = [
  {
    re: /\bgit\s+reset\s+(?:[^\n]*\s)?--hard\b/i,
    effect: () => ({ category: "reset-hard", headline: "DISCARDS all uncommitted changes", target: "this repo", result: "Discards ALL uncommitted changes — modified & staged files revert to the last commit.", scope: "this repo, working tree", reversible: false, undoNote: "cannot be undone (working changes)", saferAlt: "git stash keeps your changes" }),
  },
  {
    // -x AND -f present, in EITHER order and fused OR separate (-fdx, -xdf, -x … -f) — deletes ignored files too.
    re: new RegExp(`\\bgit\\s+clean\\b${NOT_DRY_RUN}(?=[^\\n]*\\s-[a-z]*f)(?=[^\\n]*\\s-[a-z]*x)`, "i"),
    effect: () => ({ category: "clean-all", headline: "DELETES untracked AND ignored files", target: "this repo", result: "Deletes every untracked and IGNORED file — build output, .env, node_modules.", scope: "this repo", reversible: false, undoNote: "cannot be undone" }),
  },
  {
    re: new RegExp(`\\bgit\\s+clean\\b${NOT_DRY_RUN}[^\\n]*\\s-[a-z]*f`, "i"),
    effect: () => ({ category: "clean-untracked", headline: "DELETES untracked files", target: "this repo", result: "Deletes every untracked file & folder (anything not yet committed).", scope: "this repo", reversible: false, undoNote: "cannot be undone" }),
  },
  {
    re: /\bgit\s+push\b[^\n]*\s--force-with-lease\b/i,
    effect: () => ({ category: "push-force-lease", headline: "OVERWRITES the remote branch (leased)", target: "the remote", result: "Overwrites the remote branch — but aborts if a teammate pushed since your last fetch.", scope: "the remote", reversible: false, undoNote: "safer than --force" }),
  },
  {
    re: /\bgit\s+push\b[^\n]*\s(?:--force\b|-f\b|\+[^\s]+)/i,
    effect: () => ({ category: "push-force", headline: "OVERWRITES remote history — teammates can lose work", target: "the remote", result: "Overwrites the remote branch history — commits teammates pushed can be lost.", scope: "the remote", reversible: false, undoNote: "practically unrecoverable", saferAlt: "try --force-with-lease" }),
  },
  {
    re: /\bgit\s+(?:checkout|restore)\b[^\n]*\s(?:-f\b|--\s|\.\s*$)/i,
    effect: () => ({ category: "discard-worktree", headline: "THROWS AWAY your edits", target: "your working tree", result: "Throws away your uncommitted edits, restoring the last committed version.", scope: "your working tree", reversible: false, undoNote: "cannot be undone" }),
  },
  {
    re: /\bgit\s+branch\s+(?:[^\n]*\s)?-D\b/i,
    effect: () => ({ category: "branch-force-delete", headline: "Force-deletes a branch even if unmerged", target: "this repo", result: "Force-deletes the branch even if unmerged — its unique commits may become unreachable.", scope: "this repo", reversible: true, undoNote: "maybe recoverable via git reflog" }),
  },
  {
    re: /\bgit\s+stash\s+(?:clear|drop)\b/i,
    effect: () => ({ category: "stash-drop", headline: "DELETES stashed changes", target: "this repo", result: "Deletes stashed changes — clear removes ALL stashes.", scope: "this repo", reversible: false, undoNote: "cannot be undone" }),
  },
  {
    re: /\bgit\s+(?:gc\b[^\n]*--prune|reflog\s+expire|update-ref\s+-d|filter-branch|worktree\s+remove\b[^\n]*--force)\b/i,
    effect: () => ({ category: "git-history", headline: "REWRITES / prunes git history", target: "this repo", result: "Rewrites or prunes git history / recovery data — undo points can be destroyed.", scope: "this repo", reversible: false, undoNote: "cannot be undone" }),
  },
  {
    re: /\bdocker\s+(?:system\s+prune[^\n]*\s-[a-z]*f|volume\s+rm|rm\s+-f)/i,
    effect: () => ({ category: "docker-prune", headline: "DELETES Docker resources", target: "Docker", result: "Removes Docker containers/images/volumes — data in removed volumes is lost.", scope: "Docker", reversible: false, undoNote: "cannot be undone" }),
  },
  { re: /\bkubectl\s+delete\b/i, effect: () => ({ category: "kubectl-delete", headline: "DELETES Kubernetes resources", target: "the cluster", result: "Deletes the named Kubernetes resources from the cluster.", scope: "the cluster", reversible: false, undoNote: "cannot be undone" }) },
  { re: /\bterraform\s+destroy\b/i, effect: () => ({ category: "terraform-destroy", headline: "DESTROYS provisioned infrastructure", target: "this stack", result: "Tears down all Terraform-managed infrastructure in this stack.", scope: "cloud infrastructure", reversible: false, undoNote: "cannot be undone" }) },
  { re: /\bnpm\s+publish\b/i, effect: () => ({ category: "npm-publish", headline: "PUBLISHES this package publicly", target: "the registry", result: "Publishes this package to the npm registry — a published version can't be unpublished freely.", scope: "the public registry", reversible: false, undoNote: "practically permanent" }) },
  { re: /\bchmod\s+(?:-[a-z]*\s+)*-R/i, effect: () => ({ category: "chmod-recursive", headline: "Recursively changes permissions", target: "a folder tree", result: "Recursively changes file permissions across a whole folder tree.", scope: "this folder tree", reversible: true, undoNote: "reversible if you know the old modes" }) },
  { re: /\bchown\s+(?:-[a-z]*\s+)*-R/i, effect: () => ({ category: "chown-recursive", headline: "Recursively changes ownership", target: "a folder tree", result: "Recursively changes file ownership across a whole folder tree.", scope: "this folder tree", reversible: true, undoNote: "reversible if you know the old owner" }) },
  { re: /\bshred\s+-/i, effect: () => ({ category: "shred", headline: "SECURELY overwrites a file", target: "a file", result: "Overwrites a file's contents so it cannot be recovered.", scope: "a file", reversible: false, undoNote: "cannot be undone" }) },
];

// A shell wrapper hides its real command inside a quoted payload — `sh -c "rm -rf /"`, `bash -c '…'`, `eval "…"`.
// Pull the payload out so it is classified on its own (an unquoted `eval rm -rf /` is already caught token-wise).
const WRAPPER = /\b(?:sh|bash|zsh|dash|ash|ksh|eval)\b\s+(?:-[a-z]+\s+)*\$?(['"])([\s\S]+?)\1/gi; // \$? = ANSI-C $'…'

// Split a compound command into its top-level segments at shell operators (&& || ; | newline) OUTSIDE quotes, so a
// safe neighbour can't donate a system-path argument to a delete's target list, and a dangerous neighbour is still
// classified on its own. (Quote-aware so `rm -rf "a|b"` — a folder literally named a|b — isn't split.)
function splitSegments(cmd: string): string[] {
  const segs: string[] = [];
  let cur = "";
  let q: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === "\n" || c === ";") { segs.push(cur); cur = ""; continue; }
    if ((c === "&" && cmd[i + 1] === "&") || (c === "|" && cmd[i + 1] === "|")) { segs.push(cur); cur = ""; i++; continue; }
    if (c === "|" && cur.trimEnd().endsWith(">")) { cur += c; continue; } // >| force-redirect, not a pipe — keep together
    if (c === "|" || c === "&") { segs.push(cur); cur = ""; continue; } // single | (pipe) or & (background) both separate commands
    cur += c;
  }
  segs.push(cur);
  return segs.map((s) => s.trim()).filter(Boolean);
}

/** Classify a shell command into the destructive-guard tiers. A wrapped payload (sh -c "…") and each top-level
 *  segment of a compound command are classified independently; the MOST SEVERE wins (catastrophic > destructive). */
export function classifyCommand(cmd: string): Classification {
  let acc: Classification = null;
  // 1. unwrap sh/bash/eval "…" payloads and classify them. Materialize the matches FIRST (matchAll) — recursing while
  //    iterating a shared global regex would clobber its lastIndex and loop forever. The payload is a strict substring
  //    so the recursion terminates. A catastrophic payload short-circuits.
  for (const wm of [...cmd.matchAll(WRAPPER)]) {
    const inner = classifyCommand(wm[2]);
    if (inner?.tier === "catastrophic") return inner;
    if (inner?.tier === "destructive") acc = inner;
  }
  // 1b. a literal piped into a shell interpreter (echo 'rm -rf /' | sh) — classify each quoted literal. (A payload
  //     delivered by a remote fetch, encoding, or a foreign language's -c/-e stays a documented containment-only
  //     residual: no static shell classifier can read curl output, base64, or python/perl syntax.)
  if (/\|\s*(?:sh|bash|zsh|dash|ash|ksh)\b/i.test(cmd)) {
    for (const q of [...cmd.matchAll(/(['"])([\s\S]+?)\1/g)]) {
      const inner = classifyCommand(q[2]);
      if (inner?.tier === "catastrophic") return inner;
      if (inner?.tier === "destructive") acc = inner;
    }
  }
  // 2. each top-level segment on its own.
  for (const s of splitSegments(cmd)) {
    const c = classifyOne(s);
    if (c?.tier === "catastrophic") return c;
    if (c?.tier === "destructive" && !acc) acc = c;
  }
  return acc;
}

function classifyOne(cmd: string): Classification {
  if (DISK_DESTROYER.test(cmd)) return { tier: "catastrophic", reason: "raw-disk / filesystem destroyer (format / mkfs / dd / diskpart / …)" };
  // `find` is checked BEFORE the rm path: in `find / -exec rm -rf {} +` the real target is find's ROOT (/), not the
  // `{}` placeholder the delete-extractor would otherwise pick up.
  if (FIND_DELETE.test(cmd)) {
    const roots = extractFindRoots(cmd);
    if (!roots.length || roots.some(isCatastrophicTarget)) return { tier: "catastrophic", reason: "find -delete / -exec rm over a root or unprovable path" };
    return { tier: "destructive", effect: deleteEffect(roots) };
  }
  const del = extractDeleteTargets(cmd);
  if (del.sawCmd) {
    if (del.recurse) {
      if (del.unprovable) return { tier: "catastrophic", reason: "recursive delete with an unprovable target (dynamic / piped / no literal path)" };
      if (del.targets.some(isCatastrophicTarget)) return { tier: "catastrophic", reason: "recursive delete of a drive / system root" };
      if (del.targets.length) return { tier: "destructive", effect: deleteEffect(del.targets) };
    } else if (del.targets.some((t) => /[*?]/.test(t) && isCatastrophicTarget(t))) {
      // a NON-recursive delete whose target is a GLOB at a root/system dir (rm /boot/*, rm /*) still wipes it
      return { tier: "catastrophic", reason: "delete of a root / system-dir glob" };
    }
  }
  for (const rule of NON_DELETE) if (rule.re.test(cmd)) return { tier: "destructive", effect: rule.effect(cmd) };
  return null;
}

/** The effect if the command is DESTRUCTIVE (tier-b), else null — the single signal that flips the prompt. */
export function explainDestructiveCommand(cmd: string): DestructiveEffect | null {
  const c = classifyCommand(cmd);
  return c && c.tier === "destructive" ? c.effect : null;
}

// ── The PERMANENT backstop (not the precise classifier) ────────────────────────────────────────────────────────────
// A static classifier can NEVER be complete — an arbitrary shell string's effect is undecidable, and there are endless
// spellings of the same command. So `classifyCommand` is treated as a UX-enhancer (scary effect box) + a hard-deny
// FLOOR, not the security boundary. This coarse, HIGH-RECALL scan is the boundary for the auto-run modes
// (bypass / acceptEdits): if a command merely LOOKS like it could destroy something, it must ASK rather than silently
// run — so a classifier MISS degrades to a confirm in EVERY mode, never a silent disaster. False positives (an extra
// confirm on a benign command) are deliberately acceptable; being broad is the point. It even catches things the
// shell classifier structurally cannot (Python's `shutil.rmtree`, an obfuscated `r""m`) because it just scans for
// danger words after stripping quotes/$. The catastrophic deny-floor remains the hard guarantee.
const DESTRUCTIVE_WORD =
  /\b(?:rm|rmdir|rd|del|erase|remove-item|ri|unlink|shred|rmtree|dd|mkfs(?:\.\w+)?|format|format-volume|wipefs|blkdiscard|fdisk|parted|badblocks|diskpart|sdelete|clear-disk|remove-partition|initialize-disk|truncate)\b/;
const DESTRUCTIVE_PHRASE = [
  /\bgit\s+(?:reset\s+[^\n]*--hard|clean\b[^\n]*\s-[a-z]*f|push\b[^\n]*(?:--force|-f\b|\s\+)|checkout\s+-f|restore\b|branch\s+-D|stash\s+(?:drop|clear)|gc\b[^\n]*--prune|reflog\s+expire|filter-branch|update-ref\s+-d)/,
  /\b(?:terraform\s+destroy|kubectl\s+delete|docker\s+(?:system\s+prune|volume\s+rm|rm\s+-f)|npm\s+publish|cipher\s+\/w)\b/,
  /\b(?:chmod|chown)\b[^\n]*\s-r/, // recursive perms/ownership change
  />{1,2}\|?\s*\/dev\/|\bof=\/dev\/|\bif=\/dev\/(?:zero|u?random)/, // writing a raw device
];
/** HIGH-RECALL "this could destroy something" scan for the auto-run backstop. Broad on purpose — a false confirm is
 *  harmless; a silent destructive run is not. NOT a classifier: only a yes/no "make the auto-run modes ask". */
export function looksPotentiallyDestructive(cmd: string): boolean {
  const s = cmd.toLowerCase().replace(/["'$`]/g, ""); // strip quotes/$/backtick so r""m, $'rm', python rmtree all show
  return DESTRUCTIVE_WORD.test(s) || DESTRUCTIVE_PHRASE.some((re) => re.test(s));
}

// ── Shell NETWORK-EGRESS scan (curl / wget / Invoke-WebRequest / …) ─────────────────────────────────────────────────
// The web_fetch / web_search tools carry the whole outbound-safety pipeline (SSRF resolve-check, URL-origin gate,
// content sanitize, per-domain permission). A raw shell HTTP client bypasses ALL of it — so the permission engine must
// see it and never let it run silently. This is a TIGHT list of ad-hoc HTTP/egress clients, NOT a broad "network"
// scan: dev-legit egress (git, npm, pip, apt, docker, go, cargo, ssh/scp) is deliberately EXCLUDED so normal work is
// never gated. HIGH-RECALL like the destructive scan — a match only ASKS (or DENYs under QWEN_HARNESS_SHELL_NET=deny),
// so a rare false positive (echo "curl up") is one harmless extra confirm. NOT airtight: a language runtime
// (python -c urllib, node fetch) or a written-then-run script can still egress; the complete boundary is an OS sandbox
// (unavailable zero-dep on native Windows — see DEFERRED). This closes the SILENT-shell-fetch hole + steers to web_fetch.
const NET_FETCH_VERB =
  /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|bitsadmin|ncat|netcat|telnet)\b/;
const NET_FETCH_FORM = [
  /(?:^|[|&;(])\s*nc\b/, //                          netcat as a COMMAND head only — NOT `grep nc` / `npm install nc` (2-letter FP magnet)
  /\.download(?:string|file|data)\s*\(/, //          $wc.DownloadString('http://…')
  /\bnew-object\b[^\n]*\bnet\.webclient\b/, //       New-Object System.Net.WebClient
  /\[\s*(?:system\.)?net\.web(?:client|request)/, // [System.Net.WebClient] / [System.Net.WebRequest]::Create
  /\[\s*(?:system\.)?net\.http/, //                  [System.Net.Http.HttpClient]
  /\/dev\/(?:tcp|udp)\//, //                         bash TCP/UDP pseudo-device: cat < /dev/tcp/host/80
  /\bcertutil\b[^\n]*(?:urlcache|https?:\/\/)/, //   certutil -urlcache …URL (Windows download LOLBin) — NOT local -hashfile
];
/** Does this shell command reach the network via an ad-hoc HTTP/egress client? yes/no for the egress guard in
 *  permissions.decide(). Mirrors looksPotentiallyDestructive (strip quotes, high-recall scan) but does NOT strip `$`
 *  (that only manufactured `$nc`/`$curl` false positives at zero detection benefit — the FORM patterns match anyway). */
export function looksLikeShellNetFetch(command: string): boolean {
  const s = command.toLowerCase().replace(/["'`]/g, "");
  return NET_FETCH_VERB.test(s) || NET_FETCH_FORM.some((re) => re.test(s));
}

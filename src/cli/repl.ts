// Small, pure REPL helpers — extracted so they're unit-testable without starting the CLI.

/**
 * Decide what a Ctrl+C (SIGINT) should do in the interactive REPL:
 * cancel the in-flight task (and return to the prompt), or exit cleanly when idle.
 * Kept pure so the policy can be tested; the readline wiring lives in main.ts.
 */
export function interruptAction(isTaskRunning: boolean): "cancel" | "exit" {
  return isTaskRunning ? "cancel" : "exit";
}

/**
 * One-line OS/shell hint for the system prompt so the model uses the right shell tool + commands:
 * PowerShell on Windows, bash on macOS/Linux. Pure (takes the platform) so it's unit-testable.
 */
export function shellGuidance(platform: string): string {
  if (platform === "win32") {
    return (
      "You are on Windows. Use the `powershell` tool for shell + system tasks — write PowerShell " +
      "cmdlets (Get-Process, Get-ChildItem, Get-Content, Select-String, Get-Counter). For the top CPU " +
      "processes: `Get-Process | Sort-Object CPU -Descending | Select-Object -First 10`. Do NOT use " +
      "`ps`/`top`/`ls`/`grep` (those are Unix)."
    );
  }
  return "You are on macOS/Linux. Use the `bash` tool for shell + system tasks (ls, find, grep, ps, du).";
}

/**
 * Web-access guidance for the system prompt. Routes all web access through the gated web_fetch/web_search tools (never
 * the shell — curl/wget/Invoke-WebRequest are permission-gated), and teaches HONEST handling of truly-live data:
 * actually search first (secondary/aggregator sites included), refuse only after a genuine attempt, never fabricate.
 * Pure (takes the on/off flag) so it's unit-testable.
 */
export function webGuidance(webOn: boolean): string {
  const live =
    "Truly real-time values (live train/flight position, live prices, right-now weather) may not sit on any fetchable " +
    "page — never fabricate them. But do NOT refuse pre-emptively: search first, and if the OFFICIAL site lacks it, " +
    "secondary/aggregator sites are fine to use. Only when a genuine search/fetch cannot surface it, say what you " +
    "found and where the live value lives (the official app/site).";
  if (webOn) {
    return (
      "Web access: you have `web_search` (find pages) and `web_fetch` (read a URL already shown here). Use THESE for " +
      "anything on the web — NEVER fetch pages with the shell (curl/wget/Invoke-WebRequest are gated and bypass " +
      "safety). To answer a current-info question, actually search: call web_search, then web_fetch the best " +
      "result(s). " + live
    );
  }
  return (
    "Web access is OFF and shell web-fetch (curl/wget/Invoke-WebRequest) is gated — you cannot reach the web right " +
    "now. For anything needing the web or live data, say plainly you can't fetch it and point the user to enable web " +
    "(or to the source). Do NOT scrape via the shell and do NOT fabricate. " + live
  );
}

/** Parse a permission-prompt reply: y/yes → once, a/always → always, anything else → no. */
export function parseAskReply(input: string): "once" | "always" | "no" {
  const s = input.trim().toLowerCase();
  if (s === "y" || s === "yes") return "once";
  if (s === "a" || s === "always") return "always";
  return "no";
}

/** Parse a workspace-trust reply: y/yes → true (trust), anything else → false (fail-safe = don't trust). */
export function parseTrustReply(input: string): boolean {
  const s = input.trim().toLowerCase();
  return s === "y" || s === "yes";
}


export async function runLines(
  lines: AsyncIterable<string>,
  handle: (line: string) => Promise<boolean>,
): Promise<void> {
  for await (const raw of lines) {
    if (!(await handle(raw.trim()))) break;
  }
}

/**
 * Whether a REPL line should be dispatched as a slash-command. ONLY interactive input dispatches commands;
 * piped / pasted / non-interactive input must treat a `/`-line as plain task text (so a pasted `/exit` or
 * any `/word` can't silently control or end the run). Pure → unit-testable.
 */
export function isCommandLine(input: string, isInteractive: boolean): boolean {
  return isInteractive && input.startsWith("/");
}

// vtInput — Windows-only: opt the console into VT INPUT encoding so mouse reports reach stdin.
//
// Background: on Windows, Node's console reader forwards only KEYBOARD input records to the stdin stream — mouse
// records are silently dropped, and raw mode cannot request the VT-input console flag. BUT the console INPUT MODE
// is a property of the console's shared input buffer (CONIN$), not of any one process handle (Windows console
// docs: high-level console modes / SetConsoleMode). So a short-lived child attached to OUR console can OR in
// ENABLE_VIRTUAL_TERMINAL_INPUT (0x0200) on our behalf. With that flag set, a modern terminal (Windows Terminal,
// VS Code) encodes mouse activity as ordinary SGR escape-sequence CHARACTERS — which arrive as keyboard records
// and flow through the existing reader untouched, straight into our platform-neutral SGR parser.
//
// Best-effort by design: resolves false on any failure (helper missing, legacy conhost, timeout) and the caller
// keeps mouse reporting off — native text selection then keeps working, which beats a half-enabled mouse.
// Note: raw-mode toggles REWRITE the console mode (clearing the flag), so callers re-run this after re-enabling
// raw mode. The one-shot PowerShell child costs ~1s once (in-box OS tool — still zero npm dependencies).
import { spawn } from "node:child_process";

const PS_SCRIPT = [
  // P/Invoke straight to kernel32: open CONIN$, read the mode, OR in ENABLE_VIRTUAL_TERMINAL_INPUT (0x0200).
  // CharSet.Unicode is LOAD-BEARING: DllImport marshals strings as ANSI by default, and CreateFileW expects
  // UTF-16 — without it the name arrives as garbage and the open fails with ERROR_FILE_NOT_FOUND (field-proven).
  "$sig='[DllImport(\"kernel32.dll\",SetLastError=true,CharSet=CharSet.Unicode)]public static extern IntPtr CreateFileW(string n,uint a,uint s,IntPtr p,uint c,uint f,IntPtr t);" +
    "[DllImport(\"kernel32.dll\")]public static extern bool GetConsoleMode(IntPtr h,out uint m);" +
    "[DllImport(\"kernel32.dll\")]public static extern bool SetConsoleMode(IntPtr h,uint m);'",
  "Add-Type -Namespace VtIn -Name K -MemberDefinition $sig",
  "$h=[VtIn.K]::CreateFileW('CONIN$',3221225472,3,[IntPtr]::Zero,3,0,[IntPtr]::Zero)", // GENERIC_READ|WRITE, shared, OPEN_EXISTING
  "if($h -eq [IntPtr](-1)){Write-Output 'ERR createfile';exit 1}",
  "$m=0",
  "if(-not [VtIn.K]::GetConsoleMode($h,[ref]$m)){Write-Output 'ERR getmode';exit 1}",
  "if([VtIn.K]::SetConsoleMode($h,$m -bor 0x0200)){Write-Output OK;exit 0}",
  "Write-Output 'ERR setmode'",
  "exit 1",
].join("\n");

export interface VtInputResult {
  ok: boolean;
  detail: string; // for the input-debug log — a failure names its stage (createfile/getmode/setmode/spawn/timeout)
}

/** Flip the console's shared input buffer into VT-input mode. `ok` only on a confirmed flag set. */
export function enableVtInputWin32(timeoutMs = 8000): Promise<VtInputResult> {
  if (process.platform !== "win32") return Promise.resolve({ ok: false, detail: "not win32" });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, detail: string): void => {
      if (settled) return;
      settled = true;
      resolve({ ok, detail });
    };
    try {
      // -EncodedCommand sidesteps every quoting pitfall. NO windowsHide: that flag creates the child WITHOUT a
      // console (CREATE_NO_WINDOW), but the whole point is that the child attaches to OUR console to reach its
      // shared CONIN$ — with a console-owning parent no extra window appears anyway (field-proven failure mode).
      const b64 = Buffer.from(PS_SCRIPT, "utf16le").toString("base64");
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", b64], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout?.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr?.on("data", (d: Buffer) => (out += d.toString()));
      const timer = setTimeout(() => {
        child.kill();
        finish(false, "timeout");
      }, timeoutMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        finish(false, `spawn: ${e.message}`);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        const ok = code === 0 && out.includes("OK");
        finish(ok, ok ? "OK" : `exit=${code} out=${out.trim().slice(0, 200)}`);
      });
    } catch (e) {
      finish(false, `spawn threw: ${(e as Error).message}`);
    }
  });
}

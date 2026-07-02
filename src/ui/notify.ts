// Turn-complete notifications. Two channels, both zero-dep:
//   1. Terminal bell (BEL, \x07) — the classic "I'm done" chime. On by default for an interactive TTY; opt out
//      with QWEN_HARNESS_BELL=0 (or false/off), force on with =1.
//   2. OS desktop notification — a system toast, opt-in via QWEN_HARNESS_NOTIFY=1, spawned via the platform's
//      native notifier (no packages): osascript (macOS), notify-send (Linux), a WinRT ToastNotification (Windows).
// The COMMAND BUILDER is pure/testable; the actual spawn (fire-and-forget) is thin I/O wired by the caller.

export const BEL = "\x07";

const truthy = (v: string): boolean => {
  const s = v.trim().toLowerCase();
  return s !== "" && s !== "0" && s !== "false" && s !== "off" && s !== "no";
};

/** Terminal bell: default-on for an interactive TTY, overridable by QWEN_HARNESS_BELL. Pure → testable. */
export function bellEnabled(env: Record<string, string | undefined>, isTTY: boolean): boolean {
  const v = env.QWEN_HARNESS_BELL;
  if (v !== undefined) return truthy(v);
  return Boolean(isTTY);
}

/** Desktop notification: strictly opt-in (a toast on every turn is noisy). Pure → testable. */
export function desktopNotifyEnabled(env: Record<string, string | undefined>): boolean {
  const v = env.QWEN_HARNESS_NOTIFY;
  return v !== undefined && truthy(v);
}

export interface NotifyCommand {
  cmd: string;
  args: string[];
}

/** Build the platform-native notification command, or null when the platform has no supported notifier. Pure. */
export function notifyCommand(
  platform: NodeJS.Platform | string,
  title: string,
  message: string,
): NotifyCommand | null {
  const t = title.trim() || "qwen-harness";
  const m = message.trim();
  if (platform === "darwin") {
    const esc = (s: string): string => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return { cmd: "osascript", args: ["-e", `display notification "${esc(m)}" with title "${esc(t)}"`] };
  }
  if (platform === "linux") {
    // libnotify's notify-send (present on GNOME/KDE/most desktops). -a sets the app name so the toast is identifiable;
    // if notify-send isn't installed the spawn just no-ops (caller swallows the error) and the bell still fires.
    return { cmd: "notify-send", args: ["-a", "qwen-harness", t, m] };
  }
  if (platform === "win32") {
    // Modern WinRT toast (Windows 10/11) under OUR OWN registered app identity. The documented recipe for
    // unpackaged apps: an HKCU AppUserModelId registration (no admin) + CreateToastNotifier(thatId). The borrowed
    // PowerShell AUMID proved unreliable on Win10 (delivered nothing), while a registered identity lands — and the
    // card shows "qwen-harness" instead of "Windows PowerShell". Registration is idempotent and cheap per fire.
    const q = (s: string): string => s.replace(/'/g, "''");
    const script =
      "$ErrorActionPreference='Stop';" +
      "$k='HKCU:\\Software\\Classes\\AppUserModelId\\qwen.harness';" +
      "if(-not (Test-Path $k)){ New-Item -Path $k -Force > $null };" +
      "Set-ItemProperty -Path $k -Name DisplayName -Value 'qwen-harness';" +
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null;" +
      "$t=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);" +
      "$x=$t.GetElementsByTagName('text');" +
      `$x.Item(0).AppendChild($t.CreateTextNode('${q(t)}')) > $null;` +
      `$x.Item(1).AppendChild($t.CreateTextNode('${q(m)}')) > $null;` +
      "$toast=[Windows.UI.Notifications.ToastNotification]::new($t);" +
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('qwen.harness').Show($toast);" +
      // keep the process alive briefly — a toast can be dropped if its host process exits the same instant
      "Start-Sleep -Milliseconds 800";
    return { cmd: "powershell", args: ["-NoProfile", "-NonInteractive", "-Command", script] };
  }
  return null;
}

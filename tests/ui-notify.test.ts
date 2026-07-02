// Auto-tests: notification policy (bell default-on, desktop opt-in) + the platform command builder (pure).

import { test } from "node:test";
import assert from "node:assert/strict";
import { bellEnabled, desktopNotifyEnabled, notifyCommand } from "../src/ui/notify.ts";

test("bellEnabled: default-on for a TTY, off for non-TTY", () => {
  assert.equal(bellEnabled({}, true), true);
  assert.equal(bellEnabled({}, false), false);
});

test("bellEnabled: env override wins either way", () => {
  assert.equal(bellEnabled({ QWEN_HARNESS_BELL: "0" }, true), false);
  assert.equal(bellEnabled({ QWEN_HARNESS_BELL: "off" }, true), false);
  assert.equal(bellEnabled({ QWEN_HARNESS_BELL: "1" }, false), true);
});

test("desktopNotifyEnabled: strictly opt-in", () => {
  assert.equal(desktopNotifyEnabled({}), false);
  assert.equal(desktopNotifyEnabled({ QWEN_HARNESS_NOTIFY: "0" }), false);
  assert.equal(desktopNotifyEnabled({ QWEN_HARNESS_NOTIFY: "1" }), true);
});

test("notifyCommand: platform-native builders carry title + message", () => {
  const mac = notifyCommand("darwin", "qwen", "done");
  assert.equal(mac?.cmd, "osascript");
  assert.ok(mac?.args.join(" ").includes("done") && mac?.args.join(" ").includes("qwen"));

  const linux = notifyCommand("linux", "qwen", "done");
  assert.deepEqual(linux, { cmd: "notify-send", args: ["-a", "qwen-harness", "qwen", "done"] });

  const win = notifyCommand("win32", "qwen", "done");
  assert.equal(win?.cmd, "powershell");
  assert.ok(win?.args.join(" ").includes("done"));
  assert.ok(win?.args.join(" ").includes("ToastNotification"), "win32 uses the reliable WinRT toast API");
  assert.ok(win?.args.join(" ").includes("AppUserModelId\\qwen.harness"), "toasts fire under OUR registered identity");

  assert.equal(notifyCommand("sunos", "t", "m"), null);
});

test("notifyCommand: escapes quotes for the shell-embedded strings", () => {
  const mac = notifyCommand("darwin", 'a"b', "m");
  assert.ok(mac?.args.some((a) => a.includes('a\\"b')));
  const win = notifyCommand("win32", "it's", "m");
  assert.ok(win?.args.some((a) => a.includes("it''s")));
});

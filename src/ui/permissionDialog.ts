// permissionDialog — the choices for an interactive allow/deny/always approval, as data (OCP) so the same
// selectList widget can render it in rich mode. Pure. (The default readline path keeps its y/a/N text prompt;
// this backs the raw-mode dialog.)

import type { ListItem } from "./selectList.ts";

export type PermChoice = "allow" | "always" | "deny";

export function permissionChoices(toolName: string, opts: { allowAlways?: boolean; alwaysLabel?: string } = {}): ListItem<PermChoice>[] {
  // DESTRUCTIVE commands: no "Always allow" (never remembered), and Deny is index 0 so approval is a deliberate move.
  if (opts.allowAlways === false) {
    return [
      { label: "Deny", value: "deny" },
      { label: "Allow once", value: "allow" },
    ];
  }
  // `alwaysLabel` overrides the default per-tool wording (e.g. "Always allow example.com" for a web tool).
  return [
    { label: "Allow once", value: "allow" },
    { label: opts.alwaysLabel ?? `Always allow ${toolName}`, value: "always" },
    { label: "Deny", value: "deny" },
  ];
}

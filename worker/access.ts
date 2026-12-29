import type { DiscordInteraction, Env } from "./types";

const ADMINISTRATOR = 1n << 3n;
const MANAGE_GUILD = 1n << 5n;

// Need Manage Server unless COMMAND_ACCESS says otherwise. Registration hides
// them from other members too, but server settings can override that.
const ADMIN_COMMANDS = new Set(["set-status", "corrupt"]);

/**
 * Parse the users_list.csv format shared with access_control.py:
 * `command,everyone` or `command,<user ID>;<user ID>`. On the Worker, `managers`
 * can be used like a user ID and means anyone with Manage Server.
 */
function parseAccess(csv: string): Map<string, "everyone" | Set<string>> {
  const access = new Map<string, "everyone" | Set<string>>();
  for (const line of csv.replace(/^\ufeff/, "").split(/\r?\n/)) {
    const match = line.match(/^\s*"?([^#",\s][^",]*?)"?\s*,\s*(?:"([^"]*)"|([^,]*))/);
    if (!match) continue;
    const value = (match[2] ?? match[3] ?? "").trim();
    access.set(
      match[1].toLowerCase(),
      value.toLowerCase() === "everyone"
        ? "everyone"
        : new Set(value.split(/[;,]/).map((id) => id.trim().toLowerCase()).filter(Boolean))
    );
  }
  return access;
}

export function managesServer(interaction: DiscordInteraction): boolean {
  try {
    const permissions = BigInt(interaction.member?.permissions ?? "0");
    return (permissions & (ADMINISTRATOR | MANAGE_GUILD)) !== 0n;
  } catch {
    return false;
  }
}

/**
 * Unlike access_control.py, commands missing from the list are not denied:
 * they keep their defaults, so a list written for the VPS commands does not
 * switch off everything the Worker handles.
 */
export function canUseCommand(
  interaction: DiscordInteraction,
  commandName: string,
  env: Env
): boolean {
  const entry = parseAccess(env.COMMAND_ACCESS ?? "").get(commandName);
  if (entry === "everyone") return true;
  if (entry) {
    const userId = interaction.member?.user?.id ?? interaction.user?.id ?? "";
    return (
      entry.has(userId) ||
      (entry.has("managers") && managesServer(interaction))
    );
  }
  return !ADMIN_COMMANDS.has(commandName) || managesServer(interaction);
}

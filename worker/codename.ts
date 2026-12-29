import { managesServer } from "./access";
import { callerId } from "./actions";
import { clip, optionValue } from "./paper";
import { listRecords, personIn, type Person } from "./records";
import {
  CHANNEL_MESSAGE_WITH_SOURCE,
  ephemeral,
  jsonResponse,
} from "./responses";
import { cleanText, escapeMarkdown } from "./text";
import type { DiscordInteraction, Env } from "./types";

export const CODENAME_COMMAND = "codename";
export const UNMASK_COMMAND = "unmask";

// Keep in step with max_length in register_commands.py.
const MAX_CODENAME = 32;
const MAX_PER_GIVER = 3;
const DAY_MS = 86_400_000;
const LIFETIME_MS = 30 * DAY_MS;
const GUESS_WAIT_MS = 7 * DAY_MS;

/** One per person. `optedOut` means they removed it and want no new one yet. */
type CodenameRecord =
  | { optedOut: true }
  | {
      optedOut?: false;
      codename: string;
      by: string;
      at: number;
      until: number;
      nextGuessAt?: number;
    };

/** `by` is for the per-person limit. It must never be printed. */
export interface CodenameMetadata extends Person {
  codename: string;
  by: string;
  at: number;
}

export function codenameKeyPrefix(guildId: string): string {
  return `codename:${guildId}:`;
}

function readRecord(
  guildId: string,
  userId: string,
  env: Env
): Promise<CodenameRecord | null> {
  return env.VPS_STATUS.get<CodenameRecord>(
    codenameKeyPrefix(guildId) + userId,
    "json"
  );
}

export async function readCodename(
  guildId: string,
  userId: string,
  env: Env
): Promise<string | undefined> {
  const record = await readRecord(guildId, userId, env);
  return record && !record.optedOut ? record.codename : undefined;
}

function announce(content: string, pingId: string): Response {
  return jsonResponse({
    type: CHANNEL_MESSAGE_WITH_SOURCE,
    data: { content, allowed_mentions: { users: [pingId] } },
  });
}

function timestamp(ms: number): string {
  return `<t:${Math.ceil(ms / 1000)}:R>`;
}

async function give(
  interaction: DiscordInteraction,
  guildId: string,
  giver: string,
  env: Env
): Promise<Response> {
  const target = optionValue(interaction, "user");
  const codename = clip(cleanText(optionValue(interaction, "name")), MAX_CODENAME);
  if (!target || !codename) {
    return ephemeral("⚠️ Please pick a person and a codename.");
  }
  if (target === giver) {
    return ephemeral("⚠️ You can't pick your own codename. That's the whole problem with it.");
  }
  if (interaction.data?.resolved?.users?.[target]?.bot) {
    return ephemeral("⚠️ Bots already have a secret identity.");
  }

  const prefix = codenameKeyPrefix(guildId);
  const [current, records] = await Promise.all([
    readRecord(guildId, target, env),
    listRecords<CodenameMetadata>(prefix, 1, env),
  ]);
  if (current?.optedOut) {
    return ephemeral("⚠️ They aren't accepting codenames right now.");
  }
  if (current && current.by !== giver) {
    return ephemeral("⚠️ Somebody got there first. They already have a codename.");
  }
  const given = records.filter(
    ({ id, metadata }) => metadata?.by === giver && id !== target
  ).length;
  if (given >= MAX_PER_GIVER) {
    return ephemeral(
      `⚠️ You already have ${MAX_PER_GIVER} agents in the field. Remove one with \`/codename drop\` first.`
    );
  }

  const at = Date.now();
  const metadata: CodenameMetadata = {
    codename,
    by: giver,
    at,
    ...personIn(interaction, target),
  };
  await env.VPS_STATUS.put(
    prefix + target,
    JSON.stringify({
      codename,
      by: giver,
      at,
      until: at + LIFETIME_MS,
      // Renaming must not hand out an extra guess.
      nextGuessAt: current?.nextGuessAt,
    } satisfies CodenameRecord),
    { expirationTtl: LIFETIME_MS / 1000, metadata }
  );
  return ephemeral(
    `🕵️ <@${target}> is now secretly **${escapeMarkdown(codename)}**. It will leak through \`/rapsheet\` and \`/gazette\`. Your name won't, unless they guess it. Server managers can look it up.`
  );
}

async function drop(
  interaction: DiscordInteraction,
  guildId: string,
  caller: string,
  env: Env
): Promise<Response> {
  const target = optionValue(interaction, "user") || caller;
  const key = codenameKeyPrefix(guildId) + target;
  const record = await readRecord(guildId, target, env);

  if (record && !record.optedOut && record.by === caller) {
    await env.VPS_STATUS.delete(key);
    return ephemeral(`🗑️ <@${target}> is a civilian again.`);
  }
  // The named person and managers also stop new ones for a while.
  if (target === caller || managesServer(interaction)) {
    await env.VPS_STATUS.put(
      key,
      JSON.stringify({ optedOut: true } satisfies CodenameRecord),
      { expirationTtl: LIFETIME_MS / 1000 }
    );
    return ephemeral(
      `🗑️ ${target === caller ? "You have" : `<@${target}> has`} no codename, and nobody can give ${target === caller ? "you" : "them"} one for 30 days.`
    );
  }
  // Same reply either way, so this can't be used to find out who has one.
  return ephemeral("⚠️ You haven't given them a codename.");
}

async function inspect(
  interaction: DiscordInteraction,
  guildId: string,
  env: Env
): Promise<Response> {
  if (!managesServer(interaction)) {
    return ephemeral("🚫 Only server managers can open these files.");
  }
  const target = optionValue(interaction, "user");
  const record = await readRecord(guildId, target, env);
  if (!record) return ephemeral(`🗄️ <@${target}> has no codename.`);
  if (record.optedOut) {
    return ephemeral(`🗄️ <@${target}> isn't accepting codenames right now.`);
  }
  return ephemeral(
    `🗄️ <@${target}> is **${escapeMarkdown(record.codename)}**, named by <@${record.by}> ${timestamp(record.at)}.`
  );
}

export async function handleCodename(
  interaction: DiscordInteraction,
  env: Env
): Promise<Response> {
  const guildId = interaction.guild_id;
  const caller = callerId(interaction);
  if (!guildId || !caller) return ephemeral("⚠️ Codenames only work in servers.");

  // Subcommands arrive as a single option that holds the real options.
  const subcommand = interaction.data?.options?.[0];
  const inner: DiscordInteraction = {
    ...interaction,
    data: { ...interaction.data, options: subcommand?.options ?? [] },
  };
  try {
    switch (subcommand?.name) {
      case "give":
        return await give(inner, guildId, caller, env);
      case "drop":
        return await drop(inner, guildId, caller, env);
      case "inspect":
        return await inspect(inner, guildId, env);
      default:
        return ephemeral("⚠️ Unknown codename command.");
    }
  } catch (error) {
    console.error("codename failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
    return ephemeral("⚠️ The agency isn't answering. Please try again later.");
  }
}

export async function handleUnmask(
  interaction: DiscordInteraction,
  env: Env
): Promise<Response> {
  const guildId = interaction.guild_id;
  const caller = callerId(interaction);
  const suspect = optionValue(interaction, "suspect");
  if (!guildId || !caller || !suspect) {
    return ephemeral("⚠️ Please pick a suspect in this server.");
  }
  if (suspect === caller) {
    return ephemeral("⚠️ You have ruled yourself out. Good detective work.");
  }

  try {
    const key = codenameKeyPrefix(guildId) + caller;
    const record = await readRecord(guildId, caller, env);
    if (!record || record.optedOut) {
      return ephemeral("🕵️ You have no codename. That we know of.");
    }
    const now = Date.now();
    if (record.nextGuessAt && now < record.nextGuessAt) {
      return ephemeral(
        `🕵️ You already accused somebody. You can guess again ${timestamp(record.nextGuessAt)}.`
      );
    }

    const codename = escapeMarkdown(record.codename);
    if (record.by === suspect) {
      await env.VPS_STATUS.delete(key);
      return announce(
        `🎭 **Unmasked!** <@${suspect}> is the one who has been calling <@${caller}> **${codename}**. The codename is retired and the agency denies everything.`,
        suspect
      );
    }

    const nextGuessAt = now + GUESS_WAIT_MS;
    // Keep it at least a day past the next guess, so there is one.
    const until = Math.max(record.until, nextGuessAt + DAY_MS);
    const metadata: CodenameMetadata = {
      codename: record.codename,
      by: record.by,
      at: record.at,
      ...personIn(interaction, caller),
    };
    await env.VPS_STATUS.put(
      key,
      JSON.stringify({ ...record, until, nextGuessAt } satisfies CodenameRecord),
      { expirationTtl: Math.ceil((until - now) / 1000), metadata }
    );
    return announce(
      `🎭 <@${caller}> has accused <@${suspect}> of inventing the codename **${codename}**. Wrong! <@${caller}> is stuck with it and can guess again ${timestamp(nextGuessAt)}.`,
      suspect
    );
  } catch (error) {
    console.error("unmask failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
    return ephemeral("⚠️ The agency isn't answering. Please try again later.");
  }
}

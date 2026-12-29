import { callerId } from "./actions";
import { addConviction, readConviction } from "./court";
import { pickJokes } from "./jokes";
import { clip, optionValue, userName } from "./paper";
import {
  CHANNEL_MESSAGE_WITH_SOURCE,
  ephemeral,
  jsonResponse,
} from "./responses";
import { cleanText, escapeMarkdown } from "./text";
import type { DiscordInteraction, Env } from "./types";

export const CORRUPT_COMMAND = "corrupt";

const BACKFIRE_CHANCE = 0.1;
// Keep in step with max_length in register_commands.py.
const MAX_CHARGE = 100;

/**
 * Fake changes to one person's record. They are kept apart from the real
 * counters and convictions, so deleting this restores the truth.
 */
export interface Corruption {
  by: string;
  extraBonks?: number;
  laundered?: boolean;
  /** How many real convictions were on file when they were pardoned. */
  pardoned?: number;
  framed?: number;
  charge?: string;
  /** Latest real case when framed; a newer one has the more recent charge. */
  framedAfter?: string;
}

function corruptionKey(guildId: string, userId: string): string {
  return `corrupt:${guildId}:${userId}`;
}

export function readCorruption(
  guildId: string,
  userId: string,
  env: Env
): Promise<Corruption | null> {
  return env.VPS_STATUS.get<Corruption>(corruptionKey(guildId, userId), "json");
}

// Corruption is always announced in the channel; that is the joke.
function announce(content: string, pingId?: string): Response {
  return jsonResponse({
    type: CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
      content,
      allowed_mentions: { users: pingId ? [pingId] : [] },
    },
  });
}

export async function handleCorrupt(
  interaction: DiscordInteraction,
  env: Env
): Promise<Response> {
  const guildId = interaction.guild_id;
  const adminId = callerId(interaction);
  const userId = optionValue(interaction, "user");
  const how = optionValue(interaction, "how");
  if (!guildId || !userId || !adminId) {
    return ephemeral("⚠️ Please select a server member.");
  }

  const key = corruptionKey(guildId, userId);
  const target = `<@${userId}>`;
  const admin = `<@${adminId}>`;

  try {
    const current = await readCorruption(guildId, userId, env);

    if (how === "undo") {
      if (!current) {
        return ephemeral("🗄️ Nothing to undo. That record is suspiciously honest.");
      }
      await env.VPS_STATUS.delete(key);
      return announce(
        `🗄️ ${admin} restored ${target}'s real record. The shredder has been unplugged.`,
        userId
      );
    }

    if (Math.random() < BACKFIRE_CHANCE) {
      // A real conviction, so the admin can't simply undo it.
      await addConviction(
        guildId,
        adminId,
        "Tampering with official group chat records",
        `IA-${interaction.id ?? crypto.randomUUID()}`,
        env
      );
      return announce(
        `🚨 Internal Affairs caught ${admin} tampering with ${target}'s record. The record is unchanged. ${admin} now has a conviction.`
      );
    }

    const next: Corruption = {
      ...current,
      by: clip(
        cleanText(
          interaction.member?.nick?.trim() ||
            userName(interaction.member?.user ?? {})
        ),
        24
      ),
    };
    let message: string;

    switch (how) {
      case "frame": {
        const charge =
          clip(cleanText(optionValue(interaction, "charge")), MAX_CHARGE) ||
          pickJokes("corrupt").charge;
        const real = await readConviction(guildId, userId, env);
        next.framed = (current?.framed ?? 0) + 1;
        next.charge = charge;
        next.framedAfter = real?.caseId;
        message = `🕵️ New evidence against ${target} has been found, in ${admin}'s handwriting. Convicted without trial of: **${escapeMarkdown(charge)}**`;
        break;
      }
      case "pardon": {
        const real = await readConviction(guildId, userId, env);
        next.pardoned = real?.count ?? 0;
        delete next.framed;
        delete next.charge;
        delete next.framedAfter;
        message = `🔥 ${target}'s convictions were lost in a small, very targeted fire. ${admin} was nowhere near it and smells of smoke.`;
        break;
      }
      case "inflate": {
        const extra = 50 + Math.floor(Math.random() * 251);
        next.extraBonks = (current?.extraBonks ?? 0) + extra;
        message = `📈 After a recount by one person (${admin}), ${target} has committed **${extra} more bonks** than anyone remembers.`;
        break;
      }
      case "launder":
        next.laundered = true;
        message = `🧼 ${admin} has reviewed the footage. Those weren't slaps by ${target}. They were firm high fives.`;
        break;
      default:
        return ephemeral("⚠️ Unknown kind of corruption.");
    }

    await env.VPS_STATUS.put(key, JSON.stringify(next));
    return announce(message, userId);
  } catch (error) {
    console.error("corruption failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
    return ephemeral("⚠️ The shredder is jammed. Nothing was changed.");
  }
}

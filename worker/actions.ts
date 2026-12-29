import {
  CHANNEL_MESSAGE_WITH_SOURCE,
  UPDATE_MESSAGE,
  ephemeral,
  jsonResponse,
} from "./responses";
import { personIn, type ActionMetadata } from "./records";
import type { DiscordInteraction, Env } from "./types";

const DISCORD_API = "https://discord.com/api/v10";
const GIF_API = "https://nekos.best/api/v2";
// The GIF loads after the reply, so this is not bound by Discord's three-second
// limit. nekos.best can take over two seconds.
const GIF_TIMEOUT_MS = 8000;
const EDIT_RETRY_MS = 1000;
const MISFIRE_CHANCE = 0.05;
const BUTTON_PREFIX = "action";

interface Action {
  emoji: string;
  noun: string;
  past: string;
  button: string;
  misfire?: string;
}

// Keys are both the slash command names and the nekos.best GIF categories.
const ACTIONS: Record<string, Action> = {
  bonk: {
    emoji: "🔨",
    noun: "Bonk",
    past: "bonked",
    button: "Bonk back",
    misfire: "swung, missed, and bonked themselves instead of",
  },
  hug: { emoji: "🤗", noun: "Hug", past: "hugged", button: "Hug back" },
  slap: {
    emoji: "👋",
    noun: "Slap",
    past: "slapped",
    button: "Slap back",
    misfire: "wound up too hard and slapped themselves instead of",
  },
  highfive: {
    emoji: "🙌",
    noun: "High five",
    past: "high-fived",
    button: "High-five back",
  },
};

export const ACTION_NAMES = Object.keys(ACTIONS);

interface GifEmbed {
  image: { url: string };
  footer: { text: string };
}

export function isActionCommand(commandName: string): boolean {
  return Object.hasOwn(ACTIONS, commandName);
}

export function isActionButton(interaction: DiscordInteraction): boolean {
  return (interaction.data?.custom_id ?? "").startsWith(`${BUTTON_PREFIX}:`);
}

export function callerId(interaction: DiscordInteraction): string {
  // Discord sends `member` in servers and `user` in DMs.
  return interaction.member?.user?.id ?? interaction.user?.id ?? "";
}

// nekos.best forbids downloading or rehosting its GIFs and publishing cached
// API responses, so ask for a random one each time and only link to it.
async function fetchGifEmbeds(name: string, env: Env): Promise<GifEmbed[]> {
  const contact = env.GIF_API_CONTACT ? ` (${env.GIF_API_CONTACT})` : "";
  try {
    const response = await fetch(`${GIF_API}/${name}`, {
      headers: { "User-Agent": `discord-action-commands/1.0${contact}` },
      signal: AbortSignal.timeout(GIF_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`GIF API returned ${response.status}.`);
    const body = (await response.json()) as {
      results?: Array<{ url?: string; anime_name?: string }>;
    };
    const gif = body.results?.[0];
    if (!gif?.url?.startsWith("https://nekos.best/")) {
      throw new Error("GIF API returned no usable URL.");
    }
    const credit = gif.anime_name
      ? `From ${gif.anime_name}, via nekos.best`
      : "Via nekos.best";
    return [{ image: { url: gif.url }, footer: { text: credit.slice(0, 2048) } }];
  } catch (error) {
    // The message still works as plain text.
    console.warn("action GIF unavailable", {
      action: name,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

export function actionKeyPrefix(guildId: string): string {
  return `action:${guildId}:`;
}

// KV has no atomic increment, so simultaneous actions can lose a count.
async function nextCount(
  interaction: DiscordInteraction,
  name: string,
  from: string,
  to: string,
  env: Env,
  ctx: ExecutionContext
): Promise<number | undefined> {
  const key = `${actionKeyPrefix(interaction.guild_id ?? "dm")}${name}:${from}:${to}`;
  try {
    const count = (Number(await env.VPS_STATUS.get(key)) || 0) + 1;
    const giver = personIn(interaction, from);
    // The count is repeated as metadata so /rapsheet and /gazette can cover a
    // whole server from list() without reading every key.
    const metadata: ActionMetadata = {
      count,
      at: Date.now(),
      from: giver.name,
      to: personIn(interaction, to).name,
      face: giver.face,
    };
    ctx.waitUntil(
      env.VPS_STATUS.put(key, String(count), { metadata }).catch((error) =>
        console.warn("action count not saved", String(error))
      )
    );
    return count;
  } catch (error) {
    console.warn("action count unavailable", String(error));
    return undefined;
  }
}

async function actionMessage(
  interaction: DiscordInteraction,
  name: string,
  from: string,
  to: string,
  targetIsBot: boolean,
  env: Env,
  ctx: ExecutionContext
) {
  const action = ACTIONS[name];
  const self = from === to;
  const misfired =
    !self && Boolean(action.misfire) && Math.random() < MISFIRE_CHANCE;

  const count =
    self || misfired
      ? undefined
      : await nextCount(interaction, name, from, to, env, ctx);

  let content: string;
  if (self) {
    content = `${action.emoji} <@${from}> ${action.past} themselves. Nobody asked, but it's on file.`;
  } else if (misfired) {
    content = `${action.emoji} <@${from}> ${action.misfire} <@${to}>.`;
  } else {
    content = `${action.emoji} <@${from}> ${action.past} <@${to}>!`;
    if (count) content += ` *${action.noun} no. ${count} on record.*`;
  }

  return {
    content,
    // Only ping the target, never the person using the command.
    allowed_mentions: { users: self ? [] : [to] },
    // Bots can't press buttons.
    components:
      self || targetIsBot
        ? []
        : [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 2,
                  label: action.button,
                  // The first ID is the only user allowed to press it.
                  custom_id: `${BUTTON_PREFIX}:${name}:${to}:${from}`,
                },
              ],
            },
          ],
  };
}

export async function handleAction(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const name = interaction.data?.name ?? "";
  const from = callerId(interaction);
  const to = String(
    interaction.data?.options?.find((option) => option.name === "user")
      ?.value ?? ""
  );
  if (!from || !to) return ephemeral("⚠️ Please select a Discord user.");

  const targetIsBot = Boolean(interaction.data?.resolved?.users?.[to]?.bot);
  // Reply at once so the target is pinged, then add the GIF when it arrives.
  // Mentions in a later edit would not notify anyone.
  ctx.waitUntil(addGif(interaction, name, env));
  return jsonResponse({
    type: CHANNEL_MESSAGE_WITH_SOURCE,
    data: await actionMessage(interaction, name, from, to, targetIsBot, env, ctx),
  });
}

async function addGif(
  interaction: DiscordInteraction,
  name: string,
  env: Env
): Promise<void> {
  try {
    const embeds = await fetchGifEmbeds(name, env);
    if (!embeds.length) return;
    const edit = () =>
      fetch(
        `${DISCORD_API}/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ embeds }),
        }
      );
    let response = await edit();
    if (response.status === 404) {
      // A quick GIF can beat Discord to publishing the reply.
      await new Promise((resolve) => setTimeout(resolve, EDIT_RETRY_MS));
      response = await edit();
    }
    if (!response.ok) {
      throw new Error(`Discord action edit returned ${response.status}.`);
    }
  } catch (error) {
    console.error("action GIF not added", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function handleActionButton(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext
): Response {
  const [, name, from, to] = (interaction.data?.custom_id ?? "").split(":");
  if (!name || !isActionCommand(name) || !from || !to) {
    return ephemeral("⚠️ This button no longer works.");
  }
  if (callerId(interaction) !== from) {
    return ephemeral("⚠️ Only the person on the receiving end can do that.");
  }

  // Remove the used button in the reply, then post the return as a new message.
  ctx.waitUntil(sendReturn(interaction, name, from, to, env, ctx));
  return jsonResponse({ type: UPDATE_MESSAGE, data: { components: [] } });
}

async function sendReturn(
  interaction: DiscordInteraction,
  name: string,
  from: string,
  to: string,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  try {
    const [message, embeds] = await Promise.all([
      actionMessage(interaction, name, from, to, false, env, ctx),
      fetchGifEmbeds(name, env),
    ]);
    const response = await fetch(
      `${DISCORD_API}/webhooks/${interaction.application_id}/${interaction.token}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...message, embeds }),
      }
    );
    if (!response.ok) {
      throw new Error(`Discord action follow-up returned ${response.status}.`);
    }
  } catch (error) {
    console.error("action return failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

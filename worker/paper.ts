import type { DiscordInteraction, Env } from "./types";
import { Resvg } from "@cf-wasm/resvg";
import { PAPER_FONT_BUFFERS, SIGNATURE_FONT_BUFFERS } from "./fonts";
import { pickJokes } from "./jokes";

export const PAPER_COMMAND = "paper";

const DISCORD_API = "https://discord.com/api/v10";
const TEMPLATE_NAMES = [
  "adoption",
  "adulting",
  "divorce",
  "doctorate",
  "employee-of-the-month",
  "friendship",
  "marriage",
  "napper",
  "nobel",
  "wanted",
] as const;

export type TemplateName = (typeof TEMPLATE_NAMES)[number];

// Templates that need two different people. In "adoption", user2 is the cat.
const PAIR_TEMPLATES: readonly TemplateName[] = ["adoption", "divorce", "friendship", "marriage"];

// SVG text does not wrap, so keep free-text options short enough to fit.
export function clip(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
}

interface ResolvedUser {
  id?: string;
  username?: string;
  global_name?: string | null;
  avatar?: string | null;
}

interface ResolvedMember {
  user?: ResolvedUser;
  nick?: string | null;
  avatar?: string | null;
}

function discordHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bot ${token}`,
    Accept: "application/json",
  };
}

async function fetchDiscordUser(
  userId: string,
  token: string
): Promise<ResolvedUser | undefined> {
  const response = await fetch(`${DISCORD_API}/users/${userId}`, {
    headers: discordHeaders(token),
  });
  if (!response.ok) {
    console.warn("paper Discord user lookup failed", {
      userId,
      status: response.status,
    });
    return undefined;
  }
  return (await response.json()) as ResolvedUser;
}

async function fetchDiscordMember(
  guildId: string | undefined,
  userId: string,
  token: string
): Promise<ResolvedMember | undefined> {
  if (!guildId) return undefined;
  const response = await fetch(
    `${DISCORD_API}/guilds/${guildId}/members/${userId}`,
    { headers: discordHeaders(token) }
  );
  if (!response.ok) {
    console.warn("paper Discord member lookup failed", {
      guildId,
      userId,
      status: response.status,
    });
    return undefined;
  }
  return (await response.json()) as ResolvedMember;
}

export function optionValue(
  interaction: DiscordInteraction,
  name: string
): string {
  const value = interaction.data?.options?.find(
    (option) => option.name === name
  )?.value;
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}

function isTemplateName(value: string): value is TemplateName {
  return (TEMPLATE_NAMES as readonly string[]).includes(value);
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function userName(user: ResolvedUser): string {
  return user.global_name?.trim() || user.username?.trim() || "Unknown user";
}

function defaultAvatarUrl(userId: string): string {
  try {
    const index = Number((BigInt(userId) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
  } catch {
    return "https://cdn.discordapp.com/embed/avatars/0.png";
  }
}

export function avatarUrl(user: ResolvedUser): string {
  if (user.id && user.avatar) {
    return `https://cdn.discordapp.com/avatars/${encodeURIComponent(
      user.id
    )}/${encodeURIComponent(user.avatar)}.png?size=256`;
  }
  return defaultAvatarUrl(user.id ?? "0");
}

function today(): { date: string; year: string } {
  const now = new Date();
  return {
    date: new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    }).format(now),
    year: String(now.getUTCFullYear()),
  };
}

export function displayDate(): string {
  return today().date;
}

function caseId(interaction: DiscordInteraction): string {
  return (interaction.id ?? crypto.randomUUID()).slice(-12).toUpperCase();
}

function templateValues(
  interaction: DiscordInteraction,
  templateName: TemplateName,
  first: ResolvedUser,
  second: ResolvedUser,
  field: string,
  achievement: string
): Record<string, string> {
  const currentDate = today();
  const jokes = pickJokes(templateName);
  return {
    ...Object.fromEntries(
      Object.entries(jokes).map(([key, joke]) => [key, escapeXml(joke)])
    ),
    person1: escapeXml(userName(first)),
    person2: escapeXml(userName(second)),
    avatar1: avatarUrl(first),
    avatar2: avatarUrl(second),
    date: escapeXml(currentDate.date),
    year: currentDate.year,
    case_id: escapeXml(caseId(interaction)),
    field: escapeXml(clip(field || jokes.field || "", 32)),
    achievement: escapeXml(clip(achievement || jokes.achievement || "", 56)),
  };
}

function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    // Empty values are safer than leaving an unresolved template token in the
    // generated document, especially if a future template adds a new field.
    return values[key] ?? "";
  });
}

export async function resolvedUser(
  interaction: DiscordInteraction,
  userId: string,
  env: Env
): Promise<ResolvedUser> {
  const user = interaction.data?.resolved?.users?.[userId];
  const member = interaction.data?.resolved?.members?.[userId] as
    | ResolvedMember
    | undefined;
  const memberUser = member?.user;

  let result: ResolvedUser = {
    ...(user ?? {}),
    ...(memberUser ?? {}),
    id: user?.id ?? memberUser?.id ?? userId,
    global_name:
      member?.nick?.trim() || user?.global_name || memberUser?.global_name,
    // Guild avatars use a different CDN path, so only use account avatars.
    avatar: user?.avatar ?? memberUser?.avatar,
  };

  if (env.DISCORD_TOKEN && !result.username) {
    const apiUser = await fetchDiscordUser(userId, env.DISCORD_TOKEN);
    if (apiUser) {
      result = {
        ...result,
        ...apiUser,
        id: apiUser.id ?? userId,
        global_name:
          member?.nick?.trim() || apiUser.global_name || result.global_name,
      };
    }
  }

  if (env.DISCORD_TOKEN && interaction.guild_id && !member) {
    const apiMember = await fetchDiscordMember(
      interaction.guild_id,
      userId,
      env.DISCORD_TOKEN
    );
    if (apiMember?.nick?.trim()) {
      result.global_name = apiMember.nick.trim();
    }
  }

  return {
    ...result,
    username: result.username || `User ${userId.slice(-4)}`,
  };
}

async function loadTemplate(
  env: Env,
  templatePath: string
): Promise<string> {
  const response = await env.ASSETS.fetch(
    new Request(`https://paper-templates/${templatePath}.svg`)
  );
  if (!response.ok) {
    throw new Error(`Template '${templatePath}' returned ${response.status}.`);
  }
  return response.text();
}

async function resolveImages(rendered: Resvg): Promise<void> {
  // resvg deliberately does not make network requests while rendering. Resolve
  // every external SVG image explicitly before calling render().
  for (const href of rendered.imagesToResolve() as string[]) {
    if (!href.startsWith("https://cdn.discordapp.com/")) {
      console.warn("paper image skipped: unexpected URL", href);
      continue;
    }

    // The CDN is public: never send the bot token to it.
    const response = await fetch(href);
    if (!response.ok) {
      console.warn("paper avatar fetch failed", { href, status: response.status });
      continue;
    }
    rendered.resolveImage(href, new Uint8Array(await response.arrayBuffer()));
  }
}

/**
 * Fill a template and draw it as a PNG. `templatePath` is relative to
 * worker/templates/ without the extension; values must already be XML-safe.
 */
export async function renderTemplate(
  env: Env,
  templatePath: string,
  values: Record<string, string>
): Promise<Uint8Array> {
  const svg = fillTemplate(await loadTemplate(env, templatePath), values);
  const rendered = await Resvg.async(svg, {
    fitTo: { mode: "original" },
    background: "#ffffff",
    imageRendering: 0,
    font: {
      fontBuffers: [...PAPER_FONT_BUFFERS, ...SIGNATURE_FONT_BUFFERS],
      defaultFontFamily: "Noto Serif",
      serifFamily: "Noto Serif",
    },
  });
  await resolveImages(rendered);
  const image = rendered.render();
  const png = image.asPng();
  image.free();
  rendered.free();
  return png;
}

export async function sendPaperFollowup(
  interaction: DiscordInteraction,
  png: Uint8Array,
  filename: string,
  content: string
): Promise<void> {
  if (!interaction.application_id || !interaction.token) {
    throw new Error("Discord interaction is missing application_id or token.");
  }

  const form = new FormData();
  form.append(
    "payload_json",
    JSON.stringify({
      content,
      allowed_mentions: { parse: [] },
      attachments: [{ id: "0", filename }],
    })
  );
  form.append(
    "files[0]",
    new Blob([png], { type: "image/png" }),
    filename
  );

  const response = await fetch(
    `${DISCORD_API}/webhooks/${interaction.application_id}/${interaction.token}`,
    { method: "POST", body: form }
  );
  if (!response.ok) {
    throw new Error(`Discord paper follow-up returned ${response.status}.`);
  }
}

export async function sendTextFollowup(
  interaction: DiscordInteraction,
  content: string
): Promise<void> {
  if (!interaction.application_id || !interaction.token) {
    throw new Error("Discord interaction is missing application_id or token.");
  }
  const response = await fetch(
    `${DISCORD_API}/webhooks/${interaction.application_id}/${interaction.token}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    }
  );
  if (!response.ok) {
    throw new Error(`Discord paper text follow-up returned ${response.status}.`);
  }
}

export async function handlePaper(
  interaction: DiscordInteraction,
  env: Env
): Promise<void> {
  const firstId = optionValue(interaction, "user1");
  const secondId = optionValue(interaction, "user2");
  const templateValue = optionValue(interaction, "type");
  const style = optionValue(interaction, "style");
  const field = optionValue(interaction, "field").trim();
  const achievement = optionValue(interaction, "achievement").trim();

  if (!firstId) {
    await sendTextFollowup(interaction, "⚠️ Please select a first Discord user.");
    return;
  }
  if (secondId && firstId === secondId) {
    await sendTextFollowup(
      interaction,
      "⚠️ Please select two different Discord users."
    );
    return;
  }
  if (!isTemplateName(templateValue)) {
    await sendTextFollowup(
      interaction,
      "⚠️ Please select a valid paper template."
    );
    return;
  }

  if (PAIR_TEMPLATES.includes(templateValue) && !secondId) {
    await sendTextFollowup(interaction, "⚠️ This paper needs a second user.");
    return;
  }

  const [first, second] = await Promise.all([
    resolvedUser(interaction, firstId, env),
    resolvedUser(interaction, secondId || firstId, env),
  ]);

  console.log("paper users resolved", {
    interactionId: interaction.id ?? "unknown-interaction",
    firstId,
    secondId: secondId || firstId,
    resolvedUserIds: Object.keys(interaction.data?.resolved?.users ?? {}),
    resolvedMemberIds: Object.keys(interaction.data?.resolved?.members ?? {}),
    usedFallbackFirst: !interaction.data?.resolved?.users?.[firstId] &&
      !interaction.data?.resolved?.members?.[firstId],
    usedFallbackSecond: Boolean(secondId) &&
      !interaction.data?.resolved?.users?.[secondId!] &&
      !interaction.data?.resolved?.members?.[secondId!],
  });

  try {
    const folder = style === "fancy" ? "fancy/" : "";
    const png = await renderTemplate(
      env,
      `${folder}${templateValue}`,
      templateValues(interaction, templateValue, first, second, field, achievement)
    );
    await sendPaperFollowup(
      interaction,
      png,
      `paper-${templateValue}.png`,
      "📜 Fake paper generated for entertainment purposes only."
    );
  } catch (error) {
    console.error("paper generation failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      template: templateValue,
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      await sendTextFollowup(
        interaction,
        "⚠️ I couldn't generate that paper right now."
      );
    } catch (followupError) {
      console.error("paper error follow-up failed", followupError);
    }
  }
}
import { callerId } from "./actions";
import { pickJokes } from "./jokes";
import {
  avatarUrl,
  clip,
  displayDate,
  escapeXml,
  optionValue,
  renderTemplate,
  resolvedUser,
  sendPaperFollowup,
  sendTextFollowup,
  userName,
} from "./paper";
import {
  CHANNEL_MESSAGE_WITH_SOURCE,
  DEFERRED_UPDATE_MESSAGE,
  UPDATE_MESSAGE,
  ephemeral,
  jsonResponse,
} from "./responses";
import { clipCharge, clipName, type ConvictionMetadata, type Person } from "./records";
import { cleanText, escapeMarkdown, svgLines, unescapeMarkdown } from "./text";
import type { DiscordInteraction, Env } from "./types";

export const COURT_COMMAND = "court";

const BUTTON_PREFIX = "court";
const VOTES_TO_WIN = 3;
// Keep in step with max_length in register_commands.py.
const MAX_TEXT = 100;
const AUTHOR_PREFIX = "The People of This Chat v. ";
const FOOTER_PREFIX = "Filed by ";
const CHARGE_FIELD = "Charge";
const SENTENCE_FIELD = "Sentence sought";

type Side = "guilty" | "innocent";

interface Case {
  id: string;
  defendantId: string;
  defendantName: string;
  avatar: string;
  accuserName: string;
  charge: string;
  sentence: string;
  votes: Record<Side, string[]>;
}

export interface Conviction {
  count: number;
  charge: string;
  caseId: string;
}

// Two deciding votes can arrive before Discord shows the buttons as removed.
// This only covers one Worker isolate, which is where such votes usually land.
const closedCases = new Set<string>();

export function isCourtButton(interaction: DiscordInteraction): boolean {
  return (interaction.data?.custom_id ?? "").startsWith(`${BUTTON_PREFIX}:`);
}

export function convictionKeyPrefix(guildId: string): string {
  return `court:${guildId}:`;
}

function convictionKey(guildId: string, userId: string): string {
  return convictionKeyPrefix(guildId) + userId;
}

// --- Case state -----------------------------------------------------------
// The message is the only record of an open case, so everything needed for the
// verdict is written into the embed and read back when someone votes.

function caseMessage(courtCase: Case, verdict?: Side) {
  const { votes } = courtCase;
  const ballots = (side: Side) =>
    votes[side].map((id) => `<@${id}>`).join("\n") || "No votes yet";
  const button = (side: Side, label: string, style: number) => ({
    type: 2,
    style,
    label,
    custom_id: `${BUTTON_PREFIX}:${side}:${courtCase.defendantId}:${courtCase.id}`,
  });

  return {
    embeds: [
      {
        color: verdict ? (verdict === "guilty" ? 0xa3221b : 0x2c6e49) : 0xc99a35,
        author: { name: AUTHOR_PREFIX + courtCase.defendantName },
        title: verdict
          ? `Case ${courtCase.id}: ${verdict === "guilty" ? "guilty" : "not guilty"}`
          : `Case ${courtCase.id}: the jury may vote`,
        thumbnail: { url: courtCase.avatar },
        fields: [
          { name: CHARGE_FIELD, value: escapeMarkdown(courtCase.charge) },
          ...(courtCase.sentence
            ? [{ name: SENTENCE_FIELD, value: escapeMarkdown(courtCase.sentence) }]
            : []),
          {
            name: `Guilty (${votes.guilty.length}/${VOTES_TO_WIN})`,
            value: ballots("guilty"),
            inline: true,
          },
          {
            name: `Not guilty (${votes.innocent.length}/${VOTES_TO_WIN})`,
            value: ballots("innocent"),
            inline: true,
          },
        ],
        footer: { text: FOOTER_PREFIX + courtCase.accuserName },
      },
    ],
    components: verdict
      ? []
      : [
          {
            type: 1,
            components: [
              button("guilty", "Guilty", 4),
              button("innocent", "Not guilty", 3),
            ],
          },
        ],
  };
}

function readCase(
  interaction: DiscordInteraction,
  defendantId: string,
  id: string
): Case | undefined {
  const embed = interaction.message?.embeds?.[0];
  const field = (prefix: string) =>
    embed?.fields?.find((item) => item.name.startsWith(prefix))?.value ?? "";
  const voters = (value: string) =>
    [...value.matchAll(/<@(\d+)>/g)].map((match) => match[1]);

  const charge = unescapeMarkdown(field(CHARGE_FIELD));
  // Moderators can remove a message's embed, which takes the case with it.
  if (!embed || !charge) return undefined;
  return {
    id,
    defendantId,
    defendantName: (embed.author?.name ?? "").slice(AUTHOR_PREFIX.length) || "The defendant",
    avatar: embed.thumbnail?.url ?? "",
    accuserName: (embed.footer?.text ?? "").slice(FOOTER_PREFIX.length) || "someone",
    charge,
    sentence: unescapeMarkdown(field(SENTENCE_FIELD)),
    votes: {
      guilty: voters(field("Guilty (")),
      innocent: voters(field("Not guilty (")),
    },
  };
}

// --- Handlers -------------------------------------------------------------

export async function handleCourt(
  interaction: DiscordInteraction,
  env: Env
): Promise<Response> {
  if (!interaction.guild_id) {
    return ephemeral("⚠️ Court is only in session in servers.");
  }
  const defendantId = optionValue(interaction, "defendant");
  const charge = clip(cleanText(optionValue(interaction, "charge")), MAX_TEXT);
  if (!defendantId || !charge) {
    return ephemeral("⚠️ Please pick a defendant and give a charge.");
  }

  // Discord includes the defendant's details, so this normally needs no lookup.
  const defendant = await resolvedUser(interaction, defendantId, env);
  const accuser = interaction.member;
  const courtCase: Case = {
    id: (interaction.id ?? crypto.randomUUID()).slice(-6).toUpperCase(),
    defendantId,
    defendantName: cleanText(userName(defendant)),
    avatar: avatarUrl(defendant),
    accuserName: cleanText(
      accuser?.nick?.trim() || userName(accuser?.user ?? {})
    ),
    charge,
    sentence: clip(cleanText(optionValue(interaction, "sentence")), MAX_TEXT),
    votes: { guilty: [], innocent: [] },
  };

  return jsonResponse({
    type: CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
      content: `⚖️ <@${defendantId}>, you stand accused. First side to ${VOTES_TO_WIN} votes wins.`,
      allowed_mentions: { users: [defendantId] },
      ...caseMessage(courtCase),
    },
  });
}

export function handleCourtButton(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext
): Response {
  const [, side, defendantId, id] = (interaction.data?.custom_id ?? "").split(":");
  const courtCase =
    (side === "guilty" || side === "innocent") && defendantId && id
      ? readCase(interaction, defendantId, id)
      : undefined;
  if (!courtCase) return ephemeral("⚠️ This case file has been lost.");

  const voter = callerId(interaction);
  if (voter === defendantId) {
    return ephemeral("⚠️ You can't vote at your own trial. Nice try.");
  }
  const { votes } = courtCase;
  if (votes.guilty.includes(voter) || votes.innocent.includes(voter)) {
    return ephemeral("⚠️ You already voted. The court does not do take-backs.");
  }

  const messageId = interaction.message?.id ?? "";
  if (closedCases.has(messageId)) {
    return jsonResponse({ type: DEFERRED_UPDATE_MESSAGE });
  }

  const votedSide = side as Side;
  votes[votedSide].push(voter);
  const verdict = votes[votedSide].length >= VOTES_TO_WIN ? votedSide : undefined;
  if (verdict) {
    if (closedCases.size >= 500) closedCases.clear();
    closedCases.add(messageId);
    ctx.waitUntil(deliverVerdict(interaction, courtCase, verdict, env));
  }
  // Mentions inside embeds never ping.
  return jsonResponse({ type: UPDATE_MESSAGE, data: caseMessage(courtCase, verdict) });
}

export function readConviction(
  guildId: string,
  userId: string,
  env: Env
): Promise<Conviction | null> {
  return env.VPS_STATUS.get<Conviction>(convictionKey(guildId, userId), "json");
}

/** Returns false, without saving, if this case is already on file. */
export async function addConviction(
  guildId: string,
  userId: string,
  charge: string,
  caseId: string,
  person: Person,
  env: Env
): Promise<boolean> {
  const previous = await readConviction(guildId, userId, env);
  if (previous?.caseId === caseId) return false;
  const next: Conviction = { count: (previous?.count ?? 0) + 1, charge, caseId };
  const metadata: ConvictionMetadata = {
    ...next,
    charge: clipCharge(charge),
    at: Date.now(),
    ...person,
  };
  await env.VPS_STATUS.put(convictionKey(guildId, userId), JSON.stringify(next), {
    metadata,
  });
  return true;
}

// Returns false if this case was already recorded, meaning the verdict is a repeat.
async function recordConviction(
  interaction: DiscordInteraction,
  courtCase: Case,
  env: Env
): Promise<boolean> {
  try {
    return await addConviction(
      interaction.guild_id ?? "dm",
      courtCase.defendantId,
      courtCase.charge,
      courtCase.id,
      {
        name: clipName(courtCase.defendantName),
        // The embed keeps the avatar as a URL; default avatars have no hash.
        face: courtCase.avatar.match(/\/avatars\/\d+\/(\w+)\.png/)?.[1] ?? "",
      },
      env
    );
  } catch (error) {
    console.warn("conviction not saved", String(error));
    return true;
  }
}

async function deliverVerdict(
  interaction: DiscordInteraction,
  courtCase: Case,
  verdict: Side,
  env: Env
): Promise<void> {
  const guilty = verdict === "guilty";
  if (guilty && !(await recordConviction(interaction, courtCase, env))) return;

  const jokes = pickJokes("verdict");
  const outcome = guilty ? courtCase.sentence || jokes.sentence : jokes.acquittal;
  const { votes, defendantId } = courtCase;
  const tally = guilty
    ? `${votes.guilty.length}–${votes.innocent.length}`
    : `${votes.innocent.length}–${votes.guilty.length}`;
  const summary = `⚖️ <@${defendantId}> has been found **${
    guilty ? "guilty" : "not guilty"
  }**, ${tally}.`;

  try {
    const pips = (side: Side) =>
      Object.fromEntries(
        Array.from({ length: VOTES_TO_WIN }, (_, index) => [
          `${side}_pip${index + 1}`,
          index < votes[side].length
            ? side === "guilty" ? "#a3221b" : "#2c6e49"
            : "#d9caa6",
        ])
      );
    const png = await renderTemplate(env, "verdict", {
      person1: escapeXml(courtCase.defendantName),
      avatar1: escapeXml(courtCase.avatar),
      accuser: escapeXml(courtCase.accuserName),
      case_id: escapeXml(courtCase.id),
      date: escapeXml(displayDate()),
      charge: svgLines(courtCase.charge, 380, 603, 23, 48, 3),
      outcome: svgLines(outcome, 380, 829, 20, 47, 3),
      outcome_label: guilty ? "SENTENCE" : "THE COURT WISHES TO ADD",
      verdict: guilty ? "GUILTY" : "NOT GUILTY",
      verdict_size: guilty ? "88" : "60",
      color: guilty ? "#a3221b" : "#2c6e49",
      guilty_art: guilty ? "inline" : "none",
      innocent_art: guilty ? "none" : "inline",
      guilty_votes: String(votes.guilty.length),
      innocent_votes: String(votes.innocent.length),
      ...pips("guilty"),
      ...pips("innocent"),
    });
    await sendPaperFollowup(
      interaction,
      png,
      "verdict.png",
      `${summary} Fake verdict, for entertainment purposes only.`
    );
  } catch (error) {
    console.error("verdict paper failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      await sendTextFollowup(
        interaction,
        `${summary}\n**Charge:** ${escapeMarkdown(courtCase.charge)}\n**${
          guilty ? "Sentence" : "The court wishes to add"
        }:** ${escapeMarkdown(outcome)}`
      );
    } catch (followupError) {
      console.error("verdict follow-up failed", followupError);
    }
  }
}

import { ACTION_NAMES, actionKeyPrefix, type ActionMetadata } from "./actions";
import { readCorruption, type Corruption } from "./corrupt";
import { readConviction, type Conviction } from "./court";
import { pickJokes } from "./jokes";
import {
  avatarUrl,
  displayDate,
  escapeXml,
  optionValue,
  renderTemplate,
  resolvedUser,
  sendPaperFollowup,
  sendTextFollowup,
  userName,
} from "./paper";
import { cleanText, svgLines } from "./text";
import type { DiscordInteraction, Env } from "./types";

export const RAPSHEET_COMMAND = "rapsheet";

// Each page holds 1,000 pairs of people and uses one KV list request.
const MAX_LIST_PAGES = 5;

const THREAT_LEVELS = [
  { from: 0, label: "Suspiciously innocent" },
  { from: 1, label: "Mildly annoying" },
  { from: 10, label: "Known menace" },
  { from: 30, label: "Public nuisance" },
  { from: 75, label: "Do not leave unattended" },
  { from: 150, label: "Final boss" },
];
const METER_COLORS = ["#7fa65a", "#d9b13b", "#e08a2e", "#cf4f2a", "#a3221b"];

interface RapRecord {
  given: Record<string, number>;
  received: Record<string, number>;
  victimId?: string;
  conviction?: Conviction | null;
  corruption?: Corruption | null;
}

async function readRecord(
  guildId: string,
  userId: string,
  env: Env
): Promise<RapRecord> {
  const given: Record<string, number> = {};
  const received: Record<string, number> = {};
  const victims = new Map<string, number>();
  const prefix = actionKeyPrefix(guildId);

  const files = Promise.all([
    readConviction(guildId, userId, env),
    readCorruption(guildId, userId, env),
  ]);
  // Awaited below; this stops a failed list from leaving it unhandled.
  files.catch(() => {});

  let cursor: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const result = await env.VPS_STATUS.list<ActionMetadata>({ prefix, cursor });
    for (const { name, metadata } of result.keys) {
      const [action, from, to] = name.slice(prefix.length).split(":");
      const count = metadata?.count ?? 0;
      if (from === userId) {
        given[action] = (given[action] ?? 0) + count;
        victims.set(to, (victims.get(to) ?? 0) + count);
      } else if (to === userId) {
        received[action] = (received[action] ?? 0) + count;
      }
    }
    if (result.list_complete) break;
    cursor = result.cursor;
    if (page === MAX_LIST_PAGES - 1) {
      console.warn("rap sheet is incomplete: too many action records", { guildId });
    }
  }

  const victimId = [...victims].sort((a, b) => b[1] - a[1])[0]?.[0];
  const [conviction, corruption] = await files;
  return { given, received, victimId, conviction, corruption };
}

/** Apply /corrupt to a record. Only the printed sheet changes. */
function applyCorruption(record: RapRecord): {
  given: Record<string, number>;
  convictions: number;
  charge?: string;
} {
  const { conviction, corruption } = record;
  const given = { ...record.given };
  const real = conviction?.count ?? 0;
  if (!corruption) return { given, convictions: real, charge: conviction?.charge };

  given.bonk = (given.bonk ?? 0) + (corruption.extraBonks ?? 0);
  if (corruption.laundered) {
    given.highfive = (given.highfive ?? 0) + (given.slap ?? 0);
    given.slap = 0;
  }

  const visible = Math.max(0, real - (corruption.pardoned ?? 0));
  const framed = corruption.framed ?? 0;
  const framedIsLatest =
    framed > 0 && (!visible || conviction?.caseId === corruption.framedAfter);
  return {
    given,
    convictions: visible + framed,
    charge: framedIsLatest
      ? corruption.charge
      : visible
        ? conviction?.charge
        : undefined,
  };
}

function total(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

export async function handleRapSheet(
  interaction: DiscordInteraction,
  env: Env
): Promise<void> {
  try {
    const userId = optionValue(interaction, "user");
    const guildId = interaction.guild_id;
    if (!userId || !guildId) {
      await sendTextFollowup(interaction, "⚠️ Please select a server member.");
      return;
    }

    let record: RapRecord;
    try {
      record = await readRecord(guildId, userId, env);
    } catch (error) {
      // Never show a clean sheet just because the records could not be read.
      console.warn("rap sheet records unavailable", String(error));
      await sendTextFollowup(
        interaction,
        "🗄️ The records office is closed right now. Please try again later."
      );
      return;
    }

    const { received, victimId, corruption } = record;
    const { given, convictions, charge = "None. Yet." } = applyCorruption(record);
    const [suspect, victim] = await Promise.all([
      resolvedUser(interaction, userId, env),
      victimId ? resolvedUser(interaction, victimId, env) : undefined,
    ]);

    const clean = total(given) === 0 && convictions === 0;
    // Hugs and high fives are only half as threatening.
    const score = clean
      ? 0
      : Math.max(
          1,
          (given.bonk ?? 0) +
            (given.slap ?? 0) +
            Math.floor(((given.hug ?? 0) + (given.highfive ?? 0)) / 2) +
            convictions * 5
        );
    const level = THREAT_LEVELS.findLastIndex(({ from }) => score >= from);
    const jokes = pickJokes("rapsheet");
    const note = clean ? jokes.clean : jokes.note;

    const png = await renderTemplate(env, "rapsheet", {
      person1: escapeXml(cleanText(userName(suspect))),
      avatar1: avatarUrl(suspect),
      date: escapeXml(displayDate()),
      case_id: escapeXml(userId.slice(-8)),
      victim: escapeXml(victim ? cleanText(userName(victim)) : "Nobody"),
      convictions: String(convictions),
      charge: svgLines(charge, 424, 509, 21, 50, 3),
      threat: escapeXml(THREAT_LEVELS[level].label),
      note: svgLines(note, 212, 612, 27, 27, 3),
      stamp: clean ? "CLEAN (SO FAR)" : convictions ? "CONVICTED" : "AT LARGE",
      tampered: corruption ? "inline" : "none",
      tampered_by: escapeXml(corruption?.by ?? ""),
      stamp_color: clean ? "#2c6e49" : "#a3221b",
      ...Object.fromEntries(
        ACTION_NAMES.flatMap((name) => [
          [`${name}_given`, String(given[name] ?? 0)],
          [`${name}_received`, String(received[name] ?? 0)],
        ])
      ),
      ...Object.fromEntries(
        METER_COLORS.map((color, index) => [
          `meter${index + 1}`,
          index < level ? color : "#ddd8ca",
        ])
      ),
    });
    await sendPaperFollowup(
      interaction,
      png,
      "rapsheet.png",
      "🗄️ Fake record, for entertainment purposes only."
    );
  } catch (error) {
    console.error("rap sheet failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      await sendTextFollowup(
        interaction,
        "⚠️ I couldn't print that rap sheet right now."
      );
    } catch (followupError) {
      console.error("rap sheet error follow-up failed", followupError);
    }
  }
}

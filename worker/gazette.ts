import { ACTION_NAMES, actionKeyPrefix } from "./actions";
import { codenameKeyPrefix, type CodenameMetadata } from "./codename";
import {
  INTERNAL_AFFAIRS,
  corruptionKeyPrefix,
  type Corruption,
  type CorruptionMetadata,
} from "./corrupt";
import { convictionKeyPrefix, type Conviction } from "./court";
import { pickJokes } from "./jokes";
import {
  avatarUrl,
  displayDate,
  escapeXml,
  renderTemplate,
  resolvedUser,
  sendPaperFollowup,
  sendTextFollowup,
  userName,
} from "./paper";
import {
  clipName,
  listRecords,
  type ActionMetadata,
  type ConvictionMetadata,
} from "./records";
import { ARCHIVO_BOLD, GARAMOND, GARAMOND_BOLD, fitText } from "./text";
import type { DiscordInteraction, Env } from "./types";

export const GAZETTE_COMMAND = "gazette";

// Each page is one KV list request covering 1,000 records.
const MAX_ACTION_PAGES = 5;
const MAX_CASE_PAGES = 2;
// Records written before metadata was added need a read or a Discord lookup.
const MAX_OLD_RECORDS = 5;
const MAX_LOOKUPS = 3;
const SIDE_STORIES = 3;
const DAY_MS = 86_400_000;
const COOLDOWN_MS = 6 * 3_600_000;
const NO_NAME = "an unnamed resident";

type Totals = Record<string, number>;

/** Kept between issues, so trends and issue numbers are real. */
interface LastIssue {
  issue: number;
  at: number;
  totals: Totals;
}

interface Resident {
  name?: string;
  face?: string;
}

interface Story {
  /** Only one story of each kind is printed. */
  kind: string;
  kicker: string;
  score: number;
  /** Everyone named, with the person pictured first. */
  people: string[];
  write: (...names: string[]) => { headline: string; body: string[] };
}

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

function times(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

// --- Reading the records --------------------------------------------------

interface News {
  actions: Array<{ action: string; from: string; to: string; count: number }>;
  convictions: Array<{ userId: string } & ConvictionMetadata>;
  corruption: Array<{ userId: string } & CorruptionMetadata>;
  /** Who gave a codename is left out, so no story can leak it. */
  codenames: Array<{ userId: string; codename: string; at: number }>;
  residents: Map<string, Resident>;
}

function guessHow(old: Corruption): string {
  if (old.framed) return "frame";
  if (old.extraBonks) return "inflate";
  return old.laundered ? "launder" : "pardon";
}

async function readNews(guildId: string, env: Env): Promise<News> {
  const convictionPrefix = convictionKeyPrefix(guildId);
  const corruptionPrefix = corruptionKeyPrefix(guildId);
  const [actionRecords, convictionRecords, corruptionRecords, codenameRecords] =
    await Promise.all([
      listRecords<ActionMetadata>(
        actionKeyPrefix(guildId),
        MAX_ACTION_PAGES,
        env
      ),
      listRecords<ConvictionMetadata>(convictionPrefix, MAX_CASE_PAGES, env),
      listRecords<CorruptionMetadata>(corruptionPrefix, MAX_CASE_PAGES, env),
      listRecords<CodenameMetadata>(codenameKeyPrefix(guildId), 1, env),
    ]);

  const residents = new Map<string, Resident & { at: number }>();
  const meet = (id: string, at: number, name?: string, face?: string) => {
    const known = residents.get(id);
    const newer = !known || at >= known.at;
    residents.set(id, {
      at: Math.max(at, known?.at ?? 0),
      name: newer ? (name ?? known?.name) : (known.name ?? name),
      face: newer ? (face ?? known?.face) : (known.face ?? face),
    });
  };

  const actions = actionRecords.map(({ id, metadata }) => {
    const [action, from, to] = id.split(":");
    meet(from, metadata?.at ?? 0, metadata?.from, metadata?.face);
    meet(to, metadata?.at ?? 0, metadata?.to);
    return { action, from, to, count: metadata?.count ?? 0 };
  });

  let oldRecords = 0;
  const convictions: News["convictions"] = [];
  for (const { id, metadata } of convictionRecords) {
    let details = metadata;
    if (!details && oldRecords++ < MAX_OLD_RECORDS) {
      const old = await env.VPS_STATUS.get<Conviction>(
        convictionPrefix + id,
        "json"
      );
      if (old) details = { ...old, at: 0 };
    }
    if (!details) continue;
    meet(id, details.at, details.name, details.face);
    convictions.push({ userId: id, ...details });
  }
  const corruption: News["corruption"] = [];
  for (const { id, metadata } of corruptionRecords) {
    let details = metadata;
    if (!details && oldRecords++ < MAX_OLD_RECORDS) {
      const old = await env.VPS_STATUS.get<Corruption>(
        corruptionPrefix + id,
        "json"
      );
      if (old) details = { ...old, how: guessHow(old), at: 0 };
    }
    if (!details) continue;
    meet(id, details.at, details.name, details.face);
    corruption.push({ userId: id, ...details });
  }
  const codenames: News["codenames"] = [];
  for (const { id, metadata } of codenameRecords) {
    // Records without metadata are people who opted out.
    if (!metadata) continue;
    meet(id, metadata.at, metadata.name, metadata.face);
    codenames.push({ userId: id, codename: metadata.codename, at: metadata.at });
  }
  return { actions, convictions, corruption, codenames, residents };
}

// --- Writing the stories --------------------------------------------------

function courtStories(news: News, freshness: (at: number) => number): Story[] {
  return news.convictions.flatMap(({ userId, count, charge, caseId, at }) => {
    const pardoned =
      news.corruption.find((entry) => entry.userId === userId)?.pardoned ?? 0;
    const onFile = count - pardoned;
    // Pardoned convictions no longer happened, as far as the paper knows.
    if (onFile <= 0) return [];

    if (caseId.startsWith(INTERNAL_AFFAIRS)) {
      return {
        kind: "internal-affairs",
        kicker: "SCANDAL",
        score: 100 + freshness(at),
        people: [userId],
        write: (name) => ({
          headline: pick([
            `${name} caught red-handed`,
            `Busted! ${name} tampered with the files`,
            `Power went to ${name}'s head, court told`,
          ]),
          body: [
            `Internal Affairs has caught ${name} tampering with official group chat records.`,
            `The accused was found next to the shredder, holding the shredder, and asked for a different shredder.`,
            `${name} now has ${times(onFile, "conviction")} on file, which is awkward for someone in charge of the files.`,
          ],
        }),
      };
    }
    return {
      kind: "court",
      kicker: "COURT REPORT",
      score: 90 + freshness(at),
      people: [userId],
      write: (name) => ({
        headline: pick([
          `Guilty! ${name} goes down`,
          `Jury to ${name}: we saw that`,
          `${name} convicted, chat relieved`,
          `Shame of ${name}`,
        ]),
        body: [
          `A jury of people who were online has convicted ${name}.`,
          `The charge: “${charge}”.`,
          pick([
            "Witnesses had screenshots.",
            "The defence asked for a snack break and never came back.",
            "Neighbours described the convict as “always typing”.",
          ]),
          `${name} now has ${times(onFile, "conviction")} on file.`,
          `An appeal is expected, mostly in capital letters.`,
        ],
      }),
    };
  });
}

function corruptionStories(
  news: News,
  freshness: (at: number) => number
): Story[] {
  return news.corruption.map(({ userId, how, by, at, charge, extraBonks }) => {
    const admin = by || "an admin";
    const base = {
      kind: `corrupt-${how}`,
      kicker: "CORRUPTION WATCH",
      score: 80 + freshness(at),
      people: [userId],
    };
    switch (how) {
      case "frame":
        return {
          ...base,
          write: (name: string) => ({
            headline: pick([
              `Was ${name} framed?`,
              `${name}: “It was planted!”`,
              `Mystery evidence hits ${name}`,
            ]),
            body: [
              `Evidence against ${name} has turned up in what experts call “${admin}'s handwriting”.`,
              `The alleged crime: “${charge ?? "details to follow"}”.`,
              `There was no trial.`,
              `${admin} denies everything and has asked this paper to deny it too.`,
            ],
          }),
        };
      case "inflate":
        return {
          ...base,
          write: (name: string) => ({
            headline: pick([
              `Bonkgate! ${name}'s numbers don't add up`,
              `${name} in fake bonk scandal`,
              `Recount shock for ${name}`,
            ]),
            body: [
              `A recount by one person, ${admin}, has credited ${name} with ${times(extraBonks ?? 0, "extra bonk")}.`,
              `Nobody remembers them.`,
              `This paper prints only real bonks and has left the new ones out of its figures.`,
              `${admin} called the maths “advanced”.`,
            ],
          }),
        };
      case "launder":
        return {
          ...base,
          write: (name: string) => ({
            headline: pick([
              `Those were slaps, says everyone but ${admin}`,
              `${name}'s slaps “just firm high fives”`,
              `Slap laundering ring exposed`,
            ]),
            body: [
              `${admin} has reviewed the footage and ruled that every slap by ${name} was a high five to the face.`,
              `Victims have been told to feel congratulated.`,
              `${name} declined to shake our reporter's hand, which was a relief.`,
            ],
          }),
        };
      default:
        return {
          ...base,
          write: (name: string) => ({
            headline: pick([
              `Fire destroys only ${name}'s file`,
              `${name} walks free, smells of smoke`,
              `One very lucky fire for ${name}`,
            ]),
            body: [
              `A small and very targeted fire has destroyed ${name}'s criminal record.`,
              `Every other file is fine.`,
              `${admin} was nowhere near it and would like that printed in bold.`,
              `We do not have bold.`,
              `${name} is now officially a model citizen.`,
            ],
          }),
        };
    }
  });
}

function codenameStories(
  news: News,
  freshness: (at: number) => number
): Story[] {
  return news.codenames.map(({ userId, codename, at }) => ({
    kind: "codename",
    kicker: "SPY NEWS",
    score: 75 + freshness(at),
    people: [userId],
    write: (name) => ({
      headline: pick([
        `${name} is leading a double life`,
        `Who is “${codename}”?`,
        `Secret files name ${name}`,
      ]),
      body: [
        `Secret files seen by this paper call ${name} “${codename}”.`,
        `Nobody will say who came up with it.`,
        `Our source whispered “it wasn't me” and left through a window.`,
        `${name} may accuse a suspect with /unmask.`,
      ],
    }),
  }));
}

function actionStories(news: News, totals: Totals, last?: LastIssue): Story[] {
  const stories: Story[] = [];
  const byPerson = (action: string) => {
    const counts = new Map<string, number>();
    for (const entry of news.actions) {
      if (entry.action !== action || !entry.count) continue;
      counts.set(entry.from, (counts.get(entry.from) ?? 0) + entry.count);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0];
  };

  const bonker = byPerson("bonk");
  if (bonker) {
    const [id, count] = bonker;
    stories.push({
      kind: "bonker",
      kicker: "CRIME WAVE",
      score: 40 + Math.min(count, 20),
      people: [id],
      write: (name) => ({
        headline: pick([
          `${name} cannot stop bonking`,
          `Bonk rampage: ${name} at large`,
          `Hide your heads, ${name} is online`,
        ]),
        body: [
          `${name} leads the chat with ${times(count, "bonk")} on record.`,
          `Helmet sales are up.`,
          `Asked for a motive, the suspect said “they know what they did” and then bonked our reporter.`,
        ],
      }),
    });
  }

  // A feud needs violence in both directions.
  const feuds = new Map<
    string,
    { a: string; b: string; ab: number; ba: number }
  >();
  const pals = new Map<string, { a: string; b: string; count: number }>();
  for (const { action, from, to, count } of news.actions) {
    if (!count) continue;
    const [a, b] = from < to ? [from, to] : [to, from];
    const key = `${a}:${b}`;
    if (action === "bonk" || action === "slap") {
      const feud = feuds.get(key) ?? { a, b, ab: 0, ba: 0 };
      if (from === a) feud.ab += count;
      else feud.ba += count;
      feuds.set(key, feud);
    } else if (action === "highfive") {
      const pair = pals.get(key) ?? { a, b, count: 0 };
      pair.count += count;
      pals.set(key, pair);
    }
  }
  const feud = [...feuds.values()]
    .filter(({ ab, ba }) => ab && ba)
    .sort((x, y) => y.ab + y.ba - x.ab - x.ba)[0];
  if (feud) {
    const total = feud.ab + feud.ba;
    const [first, second, high, low] =
      feud.ab >= feud.ba
        ? [feud.a, feud.b, feud.ab, feud.ba]
        : [feud.b, feud.a, feud.ba, feud.ab];
    stories.push({
      kind: "feud",
      kicker: "FEUD LATEST",
      score: 45 + Math.min(total, 20),
      people: [first, second],
      write: (one, two) => ({
        headline: pick([
          `${one} v. ${two}: it's getting silly`,
          `No peace between ${one} and ${two}`,
          `${one} and ${two} at it again`,
        ]),
        body: [
          `${times(total, "blow")} so far, and the score is ${high}–${low}${
            high === low ? ", a dead heat" : ` to ${one}`
          }.`,
          `Peace talks between ${one} and ${two} ended when somebody pressed “Bonk back”.`,
        ],
      }),
    });
  }

  const hugger = byPerson("hug");
  if (hugger) {
    const [id, count] = hugger;
    stories.push({
      kind: "hugger",
      kicker: "LIFESTYLE",
      score: 28 + Math.min(count, 15),
      people: [id],
      write: (name) => ({
        headline: pick([
          `${name} hugs again, no permit`,
          `Serial hugger ${name} strikes`,
          `Is ${name} okay? ${times(count, "hug")} and counting`,
        ]),
        body: [
          `${name} has handed out ${times(count, "hug")}, more than anyone else in the chat.`,
          `Doctors say it is not contagious.`,
          `Several people have asked to be next, to be sure.`,
        ],
      }),
    });
  }

  const pair = [...pals.values()].sort((x, y) => y.count - x.count)[0];
  if (pair) {
    stories.push({
      kind: "highfive",
      kicker: "SPORT",
      score: 26 + Math.min(pair.count, 15),
      people: [pair.a, pair.b],
      write: (one, two) => ({
        headline: pick([
          `${one} and ${two} still congratulating themselves`,
          `High five duo ${one} and ${two} on form`,
        ]),
        body: [
          `${one} and ${two} have now high-fived ${times(pair.count, "time")}.`,
          `Nobody knows what they achieved.`,
          `Coaches praised the follow-through and the total lack of a reason.`,
        ],
      }),
    });
  }

  const before = last?.totals.bonk ?? 0;
  const now = totals.bonk ?? 0;
  const rise = before ? Math.round(((now - before) / before) * 100) : 0;
  if (rise >= 25) {
    stories.push({
      kind: "trend",
      kicker: "BUSINESS",
      score: 38,
      people: [],
      write: () => ({
        headline: pick([`Bonks up ${rise}%`, `Bonk market soars ${rise}%`]),
        body: [
          `The chat's bonk total has grown from ${before} to ${now} since our last issue.`,
          `Analysts call it “a lot of bonking” and advise buying helmets early.`,
        ],
      }),
    });
  }
  return stories;
}

// Printed when there is not enough real news. These never name anyone.
const FILLER = [
  [
    "LOCAL NEWS",
    "Nothing happens, residents alarmed",
    "Officials confirm that nothing happened today, and that it happened very slowly. Residents are urged to stay calm and to consider bonking somebody.",
  ],
  [
    "INVESTIGATION",
    "Who keeps typing and then stops?",
    "Someone was seen typing for four minutes. No message arrived. Detectives believe it was going to be a good one and have asked the author to come forward.",
  ],
  [
    "HEALTH",
    "Going to bed “in five minutes” unproven",
    "A long study found that nobody who said “going to bed” went to bed. Researchers would have finished sooner, but they were also still up.",
  ],
  [
    "SCIENCE",
    "Unread messages now visible from space",
    "Astronomers have confirmed that the unread count has its own gravity. Marking everything as read is considered safe but cowardly.",
  ],
  [
    "PROPERTY",
    "Voice channel empty, haunted, or both",
    "One person has been sitting in the voice channel alone since Tuesday. They say they are “just waiting for people”. The people have been informed.",
  ],
  [
    "OPINION",
    "Muting the chat is not a personality",
    "Our columnist muted this chat for a week and came back with nothing to say. Here are nine hundred words about it, which we have cut.",
  ],
] as const;

function fillerStories(quiet: boolean): Story[] {
  // The first one says nothing happened, so it needs a day with no real news.
  return FILLER.slice(quiet ? 0 : 1)
    .map((story) => ({ story, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ story: [kicker, headline, body] }, index) => ({
      kind: `filler-${index}`,
      kicker,
      score: 0,
      people: [],
      write: () => ({ headline, body: body.split(/(?<=\.) /) }),
    }));
}

function chooseStories(news: News, totals: Totals, last?: LastIssue): Story[] {
  const now = Date.now();
  // Old news drops below current feuds; anything already printed drops further.
  const freshness = (at: number) =>
    -Math.min(30, Math.floor((now - at) / DAY_MS) * 3) -
    (last && at <= last.at ? 40 : 0);
  const ranked = [
    ...courtStories(news, freshness),
    ...corruptionStories(news, freshness),
    ...codenameStories(news, freshness),
    ...actionStories(news, totals, last),
  ].sort((a, b) => b.score - a.score);

  const kinds = new Set<string>();
  return [...ranked, ...fillerStories(ranked.length === 0)]
    .filter(({ kind }) => !kinds.has(kind) && kinds.add(kind))
    .slice(0, 1 + SIDE_STORIES);
}

/** Name everyone in the chosen stories, asking Discord only when needed. */
async function identify(
  interaction: DiscordInteraction,
  stories: Story[],
  residents: Map<string, Resident>,
  env: Env
): Promise<void> {
  const lead = stories[0].people[0];
  const unknown = [...new Set(stories.flatMap(({ people }) => people))].filter(
    (id) => {
      const resident = residents.get(id);
      return !resident?.name || (id === lead && resident.face === undefined);
    }
  );
  // Without a token there is nothing to ask, and nameless people stay nameless.
  if (!env.DISCORD_TOKEN) return;
  await Promise.all(
    unknown.slice(0, MAX_LOOKUPS).map(async (id) => {
      try {
        const user = await resolvedUser(interaction, id, env);
        // resolvedUser falls back to part of the ID, which must not be printed.
        const found =
          user.global_name || user.username !== `User ${id.slice(-4)}`;
        residents.set(id, {
          name: found ? clipName(userName(user)) : residents.get(id)?.name,
          face: user.avatar ?? "",
        });
      } catch (error) {
        console.warn("gazette lookup failed", String(error));
      }
    })
  );
}

// --- Layout ---------------------------------------------------------------

function spans(lines: string[], x: number, top: number, step: number): string {
  return lines
    .map(
      (line, index) =>
        `<tspan x="${x}" y="${(top + index * step).toFixed(1)}">${escapeXml(line)}</tspan>`
    )
    .join("");
}

/** Fit as many whole sentences as possible instead of stopping mid-sentence. */
function fitSentences(
  sentences: string[],
  box: Parameters<typeof fitText>[2]
): ReturnType<typeof fitText> {
  for (let count = sentences.length; count > 1; count--) {
    const fitted = fitText(sentences.slice(0, count).join(" "), GARAMOND, box);
    if (!fitted.cut) return fitted;
  }
  return fitText(sentences[0], GARAMOND, box);
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function trend(name: string, totals: Totals, last?: LastIssue): string {
  if (!last) return "";
  const before = last.totals[name] ?? 0;
  const now = totals[name] ?? 0;
  if (now === before) return "no change";
  if (!before) return "up from zero";
  const change = Math.round(((now - before) / before) * 100);
  return `${change < 0 ? "down" : "up"} ${Math.abs(change) || "under 1"}%`;
}

function layOut(
  stories: Story[],
  residents: Map<string, Resident>,
  totals: Totals,
  issue: number,
  last?: LastIssue
): Record<string, string> {
  const jokes = pickJokes("gazette");
  const written = stories.map((story) => {
    const names = story.people.map((id) => residents.get(id)?.name || NO_NAME);
    const { headline, body } = story.write(...names);
    return {
      ...story,
      names,
      headline: capitalise(headline),
      // An unnamed resident can start a sentence.
      body: body.map(capitalise),
    };
  });

  const [lead, ...sides] = written;
  const headline = fitText(lead.headline.toUpperCase(), ARCHIVO_BOLD, {
    width: 668,
    height: 156,
    sizes: [78, 68, 60, 52, 46, 40, 34],
    leading: 1,
  });
  const headlineTop =
    204 +
    (156 - headline.lines.length * headline.size) / 2 +
    headline.size * 0.86;
  const body = fitSentences(lead.body, {
    width: 388,
    height: 262,
    sizes: [27, 25, 23, 21, 19, 17],
    leading: 1.2,
  });
  // Short stories leave room for a pull quote under the text.
  const bodyEnd = 372 + body.lines.length * body.size * 1.2;
  const quote = fitText(jokes.quote, GARAMOND_BOLD, {
    width: 360,
    height: 60,
    sizes: [26, 23, 21],
    leading: 1.1,
  });
  const quoteTop = 626 - quote.lines.length * quote.size * 1.1;
  const hasQuote = bodyEnd + 24 <= quoteTop;

  const leadId = lead.people[0];
  const leadName = capitalise(lead.names[0] ?? "");
  const captionBox = { width: 262, height: 18, sizes: [16, 14.5], leading: 1.1 };
  let caption = fitText(
    leadId
      ? `${leadName}, ${jokes.caption}`
      : "Artist's impression of today's news.",
    GARAMOND,
    captionBox
  );
  if (caption.cut) caption = fitText(leadName, GARAMOND, captionBox);

  const values: Record<string, string> = {
    issue: String(issue),
    date: escapeXml(displayDate()),
    kicker: lead.kicker,
    headline: spans(headline.lines, 380, headlineTop, headline.size),
    headline_size: String(headline.size),
    lead_body: spans(body.lines, 326, 372 + body.size * 0.8, body.size * 1.2),
    lead_size: String(body.size),
    photo: leadId
      ? `<image href="${escapeXml(
          avatarUrl({ id: leadId, avatar: residents.get(leadId)?.face })
        )}" x="50" y="378" width="250" height="250"/>`
      : "",
    quote: hasQuote
      ? spans(quote.lines, 520, quoteTop + quote.size * 0.8, quote.size * 1.1)
      : "",
    quote_size: String(quote.size),
    quote_art: hasQuote ? "inline" : "none",
    quote_rule: String(Math.round(quoteTop - 9)),
    quiet_art: leadId ? "none" : "inline",
    caption: spans(caption.lines, 44, 650, 0),
    caption_size: String(caption.size),
    weather: spans(
      fitText(jokes.weather, GARAMOND, {
        width: 102,
        height: 27,
        sizes: [13.5],
        leading: 1,
      }).lines,
      105,
      108,
      12.5
    ),
    price: escapeXml(jokes.price),
  };

  sides.forEach((side, index) => {
    const x = 44 + index * 230;
    const title = fitText(side.headline, GARAMOND_BOLD, {
      width: 210,
      height: 78,
      sizes: [26, 23, 20.5, 18, 16],
      leading: 1.02,
    });
    const top = 698 + title.lines.length * title.size * 1.02;
    const text = fitSentences(side.body, {
      width: 210,
      height: 850 - top - 4,
      sizes: [18, 17, 16, 15, 14.5],
      leading: 1.17,
    });
    const n = index + 1;
    values[`side${n}_kicker`] = side.kicker;
    values[`side${n}_headline`] = spans(
      title.lines,
      x,
      698 + title.size * 0.8,
      title.size * 1.02
    );
    values[`side${n}_headline_size`] = String(title.size);
    values[`side${n}_body`] = spans(
      text.lines,
      x,
      top + 4 + text.size * 0.8,
      text.size * 1.17
    );
    values[`side${n}_size`] = String(text.size);
  });

  for (const name of ACTION_NAMES) {
    values[`${name}_total`] = String(totals[name] ?? 0);
    values[`${name}_trend`] = trend(name, totals, last);
  }
  for (const [name, x] of [
    ["classified", 56],
    ["correction", 400],
  ] as const) {
    values[name] = spans(
      fitText(jokes[name], GARAMOND, {
        width: 306,
        height: 34,
        sizes: [15],
        leading: 1.05,
      }).lines,
      x,
      941,
      15
    );
  }
  return values;
}

// --- Handler --------------------------------------------------------------

export async function handleGazette(
  interaction: DiscordInteraction,
  env: Env
): Promise<void> {
  try {
    const guildId = interaction.guild_id;
    if (!guildId) {
      await sendTextFollowup(
        interaction,
        "⚠️ The Gazette only covers servers."
      );
      return;
    }

    const issueKey = `gazette:${guildId}`;
    let news: News;
    let last: LastIssue | undefined;
    try {
      last =
        (await env.VPS_STATUS.get<LastIssue>(issueKey, "json")) ?? undefined;
      const nextAt = (last?.at ?? 0) + COOLDOWN_MS;
      if (last && Date.now() < nextAt) {
        await sendTextFollowup(
          interaction,
          `🗞️ Issue ${last.issue} is already out. The next one goes to print <t:${Math.ceil(nextAt / 1000)}:R>. Go and make some news.`
        );
        return;
      }
      news = await readNews(guildId, env);
    } catch (error) {
      // Never print a quiet day just because the records could not be read.
      console.warn("gazette records unavailable", String(error));
      await sendTextFollowup(
        interaction,
        "🗞️ The presses are down right now. Please try again later."
      );
      return;
    }

    // Real totals only; /corrupt changes are stored elsewhere.
    const totals: Totals = {};
    for (const { action, count } of news.actions) {
      totals[action] = (totals[action] ?? 0) + count;
    }
    const at = Date.now();
    const issue = (last?.issue ?? 0) + 1;
    const stories = chooseStories(news, totals, last);
    await identify(interaction, stories, news.residents, env);

    const png = await renderTemplate(
      env,
      "gazette",
      layOut(stories, news.residents, totals, issue, last)
    );
    await sendPaperFollowup(
      interaction,
      png,
      "gazette.png",
      `🗞️ The Bonk Gazette, issue ${issue}. Fake news, for entertainment purposes only.`
    );

    try {
      await env.VPS_STATUS.put(
        issueKey,
        JSON.stringify({ issue, at, totals } satisfies LastIssue)
      );
    } catch (error) {
      console.warn("gazette issue not saved", String(error));
    }
  } catch (error) {
    console.error("gazette failed", {
      interactionId: interaction.id ?? "unknown-interaction",
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      await sendTextFollowup(
        interaction,
        "⚠️ I couldn't print the Gazette right now."
      );
    } catch (followupError) {
      console.error("gazette error follow-up failed", followupError);
    }
  }
}

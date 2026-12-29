// KV records shared by the commands that write them and the papers that read
// them back. Everything a paper needs is kept in KV metadata, so one list()
// call covers up to 1,000 records without reading each value.

import { cleanText, clipBytes } from "./text";
import type { DiscordInteraction, Env } from "./types";

// Metadata is limited to 1,024 bytes as JSON, where quotes take two.
const MAX_NAME_BYTES = 96;
const MAX_CHARGE_BYTES = 300;

/** A person as they appeared when the record was written. */
export interface Person {
  name?: string;
  /** Avatar hash; empty if they had none. */
  face?: string;
}

/** Fields added later are optional: records already in KV lack them. */
export interface ActionMetadata {
  count: number;
  at?: number;
  from?: string;
  to?: string;
  face?: string;
}

export interface ConvictionMetadata extends Person {
  count: number;
  charge: string;
  caseId: string;
  at: number;
}

export function clipName(name: string): string {
  return clipBytes(cleanText(name), MAX_NAME_BYTES);
}

export function clipCharge(charge: string): string {
  return clipBytes(charge, MAX_CHARGE_BYTES);
}

/** Look for someone in the interaction itself; never asks Discord. */
export function personIn(interaction: DiscordInteraction, id: string): Person {
  const { member, data, message } = interaction;
  const isCaller = member?.user?.id === id;
  const user = isCaller
    ? member?.user
    : (data?.resolved?.users?.[id] ??
      message?.mentions?.find((mention) => mention.id === id));
  if (!user) return {};
  const nick = isCaller ? member?.nick : data?.resolved?.members?.[id]?.nick;
  const name =
    nick?.trim() || user.global_name?.trim() || user.username?.trim();
  return { name: name ? clipName(name) : undefined, face: user.avatar ?? "" };
}

export async function listRecords<Metadata>(
  prefix: string,
  maxPages: number,
  env: Env
): Promise<Array<{ id: string; metadata?: Metadata }>> {
  const records: Array<{ id: string; metadata?: Metadata }> = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await env.VPS_STATUS.list<Metadata>({ prefix, cursor });
    for (const { name, metadata } of result.keys) {
      records.push({ id: name.slice(prefix.length), metadata });
    }
    if (result.list_complete) return records;
    cursor = result.cursor;
  }
  console.warn("record list is incomplete: too many keys", { prefix });
  return records;
}

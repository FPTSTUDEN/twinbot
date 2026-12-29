/**
 * Cloudflare Worker — Discord Interactions entry point.
 *
 * Responsibilities:
 *   1. Verify Ed25519 signatures.
 *   2. Handle stateless commands inline (/ping, /greet).
 *   3. Handle /set-status (manual override of the VPS status flag).
 *   4. For stateful commands: check the VPS status KV. If offline,
 *      respond immediately. If online, enqueue and defer.
 *
 * Required secrets:
 *   DISCORD_PUBLIC_KEY   — app public key (hex)
 *   OPENAI_API_KEY       — API key for the OpenAI-compatible endpoint
 *   OPENAI_BASE_URL      — endpoint base URL, e.g. https://api.openai.com/v1
 *   OPENAI_MODEL         — optional model name (defaults to gpt-4o-mini)
 *   OPENAI_SYSTEM_PROMPT — optional system prompt for /chat
 *   OPENAI_REASONING_EFFORT — optional reasoning effort (provider/model-specific)
 *   GIF_API_CONTACT      — optional contact (URL or email) sent to the GIF API
 *   COMMAND_ACCESS       — optional contents of users_list.csv (who may use what)
 *
 * Required bindings:
 *   INTERACTION_QUEUE    — Cloudflare Queue producer
 *   VPS_STATUS           — KV namespace holding `vps_status`, action counters,
 *                          convictions, /corrupt changes and the
 *                          last /gazette issue
 */

import {
  STATELESS_COMMANDS,
  STATUS_COMMAND,
  QUICKSEARCH_COMMAND,
  handleStateless,
} from "./commands";
import {
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
  ephemeral,
  jsonResponse,
} from "./responses";
import { handleSetStatus, STATUS_KEY } from "./status";
import { handleQuickSearch } from "./quicksearch";
import {
  handleAction,
  handleActionButton,
  isActionButton,
  isActionCommand,
} from "./actions";
import { canUseCommand } from "./access";
import {
  CODENAME_COMMAND,
  UNMASK_COMMAND,
  handleCodename,
  handleUnmask,
} from "./codename";
import { CORRUPT_COMMAND, handleCorrupt } from "./corrupt";
import {
  COURT_COMMAND,
  handleCourt,
  handleCourtButton,
  isCourtButton,
} from "./court";
import { GAZETTE_COMMAND, handleGazette } from "./gazette";
import { handlePaper, PAPER_COMMAND } from "./paper";
import { handleRapSheet, RAPSHEET_COMMAND } from "./rapsheet";
import {
  CHAT_COMMAND,
  getChatMessage,
  handleChat,
  isChatConfigured,
} from "./chat";
import type { DiscordInteraction, Env } from "./types";

const PING = 1;
const APPLICATION_COMMAND = 2;
const MESSAGE_COMPONENT = 3;
const PONG = 1;

function interactionLabel(interaction: DiscordInteraction): string {
  return interaction.id ?? "unknown-interaction";
}

function accessDenied(commandName: string): Response {
  return ephemeral(`🚫 You are not authorized to use \`/${commandName}\`.`);
}

// --- Signature verification ----------------------------------------------

async function verifySignature(
  request: Request,
  body: string,
  publicKeyHex: string
): Promise<boolean> {
  const signature = request.headers.get("X-Signature-Ed25519");
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!signature || !timestamp) return false;

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(publicKeyHex),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const message = new TextEncoder().encode(timestamp + body);
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      hexToBytes(signature),
      message
    );
  } catch {
    return false;
  }
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

// --- Fetch handler --------------------------------------------------------

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    if (request.method !== "POST") {
      console.warn("request rejected: unsupported method", {
        method: request.method,
      });
      return new Response("Method not allowed", { status: 405 });
    }

    const requestStartedAt = Date.now();
    const body = await request.text();
    console.log("interaction request received", {
      bodyLength: body.length,
    });

    const signatureValid = await verifySignature(
      request,
      body,
      env.DISCORD_PUBLIC_KEY
    );
    if (!signatureValid) {
      console.warn("interaction signature rejected", {
        durationMs: Date.now() - requestStartedAt,
      });
      return new Response("Invalid request signature", { status: 401 });
    }
    console.log("interaction signature verified", {
      durationMs: Date.now() - requestStartedAt,
    });

    let interaction: DiscordInteraction;
    try {
      interaction = JSON.parse(body) as DiscordInteraction;
    } catch {
      console.warn("interaction JSON parsing failed", {
        durationMs: Date.now() - requestStartedAt,
      });
      return new Response("Invalid JSON", { status: 400 });
    }

    console.log("interaction parsed", {
      interactionId: interactionLabel(interaction),
      type: interaction.type,
      command: interaction.data?.name ?? "",
      durationMs: Date.now() - requestStartedAt,
    });

    if (interaction.type === PING) {
      console.log("Discord ping acknowledged", {
        durationMs: Date.now() - requestStartedAt,
      });
      return jsonResponse({ type: PONG });
    }

    if (interaction.type === MESSAGE_COMPONENT && isActionButton(interaction)) {
      const action = interaction.data?.custom_id?.split(":")[1] ?? "";
      if (!canUseCommand(interaction, action, env)) return accessDenied(action);
      return handleActionButton(interaction, env, ctx);
    }
    if (interaction.type === MESSAGE_COMPONENT && isCourtButton(interaction)) {
      return handleCourtButton(interaction, env, ctx);
    }

    if (interaction.type !== APPLICATION_COMMAND) {
      return ephemeral("Unsupported interaction type.");
    }

    const commandName = interaction.data?.name ?? "";
    if (!canUseCommand(interaction, commandName, env)) {
      console.warn("command denied", {
        interactionId: interactionLabel(interaction),
        command: commandName,
      });
      return accessDenied(commandName);
    }

    if (commandName === CHAT_COMMAND) {
      console.log("chat command routed", {
        interactionId: interactionLabel(interaction),
        durationMs: Date.now() - requestStartedAt,
      });
      if (!isChatConfigured(env)) {
        console.error("chat command is not configured", {
          interactionId: interactionLabel(interaction),
          hasApiKey: Boolean(env.OPENAI_API_KEY),
          hasBaseUrl: Boolean(env.OPENAI_BASE_URL),
        });
        return ephemeral("⚠️ Chat is not configured on the Worker.");
      }
      if (!getChatMessage(interaction)) {
        console.warn("chat command has no message", {
          interactionId: interactionLabel(interaction),
        });
        return ephemeral("⚠️ Missing `message`.");
      }

      // Acknowledge within Discord's three-second limit. The AI request and
      // follow-up happen after this response, while the interaction token is valid.
      console.log("chat acknowledgement sending", {
        interactionId: interactionLabel(interaction),
        durationMs: Date.now() - requestStartedAt,
      });
      ctx.waitUntil(handleChat(interaction, env));
      console.log("chat acknowledgement ready", {
        interactionId: interactionLabel(interaction),
        durationMs: Date.now() - requestStartedAt,
      });
      return jsonResponse({ type: DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
    }

    // Manual status override — handled entirely in the Worker.
    if (commandName === STATUS_COMMAND) {
      return handleSetStatus(interaction, env);
    }
    // Quicksearch command — handled entirely in the Worker.
    if (commandName === QUICKSEARCH_COMMAND) {
      return handleQuickSearch(interaction);
    }

    // Action commands (/bonk, /hug, ...) — handled entirely in the Worker.
    if (isActionCommand(commandName)) {
      return handleAction(interaction, env, ctx);
    }

    if (commandName === COURT_COMMAND) {
      return handleCourt(interaction, env);
    }

    if (commandName === CODENAME_COMMAND) {
      return handleCodename(interaction, env);
    }
    if (commandName === UNMASK_COMMAND) {
      return handleUnmask(interaction, env);
    }

    if (commandName === CORRUPT_COMMAND) {
      return handleCorrupt(interaction, env);
    }

    // Rap sheet — total the action counters and upload the generated paper.
    if (commandName === RAPSHEET_COMMAND) {
      ctx.waitUntil(handleRapSheet(interaction, env));
      return jsonResponse({ type: DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
    }

    // Gazette — print a front page from the stored records.
    if (commandName === GAZETTE_COMMAND) {
      ctx.waitUntil(handleGazette(interaction, env));
      return jsonResponse({ type: DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
    }

    // Paper command — load a template and upload the generated SVG directly.
    if (commandName === PAPER_COMMAND) {
      ctx.waitUntil(handlePaper(interaction, env));
      return jsonResponse({ type: DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
    }
    
    // Stateless commands.
    if (STATELESS_COMMANDS.has(commandName)) {
      return jsonResponse(handleStateless(commandName, interaction));
    }

    // Stateful commands: check VPS status before enqueuing.
    const status = await env.VPS_STATUS.get(STATUS_KEY);
    if (status !== "online") {
      return ephemeral(
        "⚠️ The bot is currently offline. Please try again in a moment."
      );
    }

    await env.INTERACTION_QUEUE.send({
      interaction,
      receivedAt: Date.now(),
    });

    return jsonResponse({ type: DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE });
  },
};

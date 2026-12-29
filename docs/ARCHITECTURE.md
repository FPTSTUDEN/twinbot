# Architecture Reference

## Components

### Discord Gateway bot

The root Python process connects to Discord using `DISCORD_TOKEN`. It supports the long-running bot features and shares application-command definitions from `register_commands.py`.

### Cloudflare Worker

`worker/worker.ts` is the Discord Interactions Endpoint. It verifies `X-Signature-Ed25519` using `DISCORD_PUBLIC_KEY`, responds to PING requests, routes edge commands, and defers long-running work with `ctx.waitUntil(...)`.

Worker bindings:

| Binding | Purpose |
| --- | --- |
| `ASSETS` | Serves files from `worker/templates/`. |
| `INTERACTION_QUEUE` | Sends stateful interactions to the queue. |
| `VPS_STATUS` | Stores VPS status, manual override, `action:*` counters, `court:*` convictions, `corrupt:*` changes, the last `gazette:*` issue, and `codename:*` records. |

## Command ownership

Commands are registered in `register_commands.py`, but the Worker intercepts:

- `ping`, `greet`: stateless Worker responses
- `set-status`: Worker/KV status management
- `quicksearch`: Worker search handling
- `chat`: Worker/OpenAI-compatible API handling
- `paper`: Worker SVG-to-PNG generation
- `bonk`, `hug`, `slap`, `highfive`: `worker/actions.ts`; random GIF links from nekos.best, counters in KV, and a return button
- `court`: `worker/court.ts`; jury vote with buttons, then a rendered verdict
- `rapsheet`: `worker/rapsheet.ts`; totals the KV counters into a rendered record
- `gazette`: `worker/gazette.ts`; picks stories from the KV records and renders a front page
- `codename`, `unmask`: `worker/codename.ts`; one record per named person in `codename:<guild>:<user>`, expiring after 30 days. The giver is stored for limits, guesses and `/codename inspect`, and must not appear anywhere else
- `corrupt`: `worker/corrupt.ts`; admin-only fake changes stored in `corrupt:<guild>:<user>` and applied only when a rap sheet is printed

Changing a command name or option requires updating registration and Worker parsing/routing, followed by command synchronization.

## `/paper` flow

1. Discord sends the signed application command interaction.
2. The Worker immediately returns a deferred response.
3. `handlePaper` reads `user1`, `user2`, and `type`.
4. User data comes from resolved interaction data. If incomplete, the Worker uses `DISCORD_TOKEN` with `/users/{user_id}` and `/guilds/{guild_id}/members/{user_id}`.
5. The SVG is loaded from `ASSETS` and XML-safe text is substituted.
6. Noto Serif buffers are supplied to `@cf-wasm/resvg`.
7. Discord CDN images are fetched and supplied through resvg's `resolveImage` API.
8. The SVG is rasterized to PNG and uploaded as a multipart webhook follow-up.

## `/court` and `/rapsheet`

An open case is stored only in its message: the charge, sentence and ballots are written into the embed and read back from `interaction.message` on each vote. Voting therefore uses no KV, but two votes landing at the same moment can lose one. A verdict is posted once per case, guarded by an in-memory set and, for guilty verdicts, the case ID saved in `court:<guild>:<user>`.

Action counts are also saved as KV metadata, so `/rapsheet` can total a server from `list()` without reading each key. Both papers are drawn by `renderTemplate` in `worker/paper.ts` from `worker/templates/verdict.svg` and `rapsheet.svg`. Free text goes through `worker/text.ts`, which cleans, escapes and wraps it.

## `/gazette`

Actions, convictions and `/corrupt` changes save names, times and charges as KV metadata (types in `worker/records.ts`, limited to 1,024 bytes), so an issue is built from `list()` without extra writes. Records from before that fall back to reading a few values and asking Discord for a few names; anyone still unknown is "an unnamed resident". Stories are scored by type and age, and anything already covered by the last issue drops down. `gazette:<guild>` keeps only the issue number, time and real totals, which the trends compare against.

## Resolved member shape

For `discord.Member` options, Discord may send:

```json
{
  "data": {
    "resolved": {
      "users": {
        "123": { "id": "123", "username": "name", "avatar": "hash" }
      },
      "members": {
        "123": { "nick": "server nickname" }
      }
    }
  }
}
```

`resolved` is nested under `data`. Resolved members are partial and have no `user` field, so read names and avatars from `users` and only the nickname from `members`.
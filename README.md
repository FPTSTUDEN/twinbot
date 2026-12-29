# 📜 Twinbot

A playful, free-to-host Discord bot that generates official-looking nonsense - and searches the web when you need it to actually be useful.


<img src="./docs/command-paper.png" alt="Alt Text" width="600" height="400">

```
/paper type:nobel @charlie field:"Procrastination"
→ [bot posts a Nobel-style diploma: "for pioneering contributions to the field of doing it tomorrow"]


/paper type:marriage @alice @bob
→ [bot posts a fake marriage certificate with their avatars, gold seal, and "Official Seal of Questionable Decisions"]
```
<img src="./docs/command-quicksearch.png" alt="Alt Text" width="600" height="400">

```
/quicksearch query:"my honest reaction meme"
→ [bot posts an image result of the meme for you]
```

Everything runs on **Cloudflare Workers** — no server to rent, no daemon to babysit, free for most usage. Just deploy and go.

Optional add-ons (voice playback, persistent file storage, YouTube downloads) can be enabled later by attaching a small VPS. The bot works fine without it.

---

## ✨ What it does

**Parody papers** — Generate fake certificates that look official at a glance and contain obvious humor. Marriage, divorce, adoption, nobel, doctorate, friendship, employee of the month, wanted poster and more — each with its own template, colors, seals, and checkbox lists of absurd obligations.

**Action GIFs** — `/bonk`, `/hug`, `/slap` and `/highfive` someone with a random anime GIF from [nekos.best](https://nekos.best). The bot keeps count, and the target gets a button to return the favour.

**Court** — `/court @defendant charge:"microwaved fish"` puts someone on trial. The chat votes with buttons, the first side to 3 votes wins, and the bot posts an official-looking verdict. Add `sentence:` to propose your own punishment, or let the court invent one.

**Rap sheet** — `/rapsheet @user` prints a criminal record with their bonks, slaps, hugs and high fives, favourite victim, convictions and threat level.

**Corruption** — `/corrupt @user` lets anyone with Manage Server frame, pardon or launder a rap sheet. It is always announced, leaves a stamp on the sheet, backfires 1 time in 10, and can be undone because the real counts are never touched.

**Gazette** — `/gazette` prints a tabloid front page from what really happened in the server: convictions, corruption, feuds and bonk totals, with trends since the last issue. Quiet servers get filler news. A new issue can be printed every 6 hours.

**Codenames** — `/codename give @user` secretly names someone. The name leaks through their rap sheet and the Gazette, but not who chose it. They get one `/unmask` guess a week: right exposes the culprit, wrong keeps the name. Anyone can remove their own with `/codename drop`, which also blocks new ones for 30 days, and server managers can see who gave one with `/codename inspect`.

**Who can use what** — list commands in `users_list.csv` (see `users_list.csv.example`), then upload it to the Worker from `worker/` in PowerShell. Run this again after every change:

```powershell
Get-Content ..\users_list.csv -Raw | npx wrangler secret put COMMAND_ACCESS
```

Or in Bash, from the repository root:

```bash
(cd worker && npx wrangler secret put COMMAND_ACCESS < ../users_list.csv)
```

**Quick search** — Text or image search from DuckDuckGo, right in Discord. Ephemeral can be toggled so your channel doesn't get spammed.

**Status control** — Toggle the bot between online/offline modes from Discord itself. Useful as a manual kill switch.

**Voice playback** *(optional, requires a VPS)* — Join voice channels, play local audio files, download from YouTube on demand.

**File management** *(optional, requires a VPS)* — List and upload files from a scoped download directory.

---

## 🚀 Quick start (Worker-only)

You'll need:
- A Discord application ([Developer Portal](https://discord.com/developers/applications))
- A Cloudflare account with Workers, Queues, and KV enabled

```bash
git clone https://github.com/FPTSTUDEN/twinbot
cd twinbot/worker

npm install -g wrangler
wrangler login

wrangler queues create discord-interactions
wrangler kv namespace create VPS_STATUS   # copy the id into wrangler.toml
wrangler secret put DISCORD_PUBLIC_KEY    # from the Discord Developer Portal

wrangler deploy
```

Then set your Worker URL as the app's **Interactions Endpoint URL** in the Discord Developer Portal. Discord sends a PING, the Worker replies with a PONG, and you're live.

That's it. No VPS. No Python. No daemon.

---

## 🎨 Paper templates

Templates are plain SVG files in `worker/templates/`. Each uses `{{placeholder}}` markers for the parts that change (names, avatars, dates, custom fields).

**Styles:** papers use the classic designs in `worker/templates/` by default. `/paper style:Fancy` uses the more detailed versions in `worker/templates/fancy/`, which have the same file names and take longer to render.

**Joke pools:** each template can have its own list of random one-liners in `worker/jokes.ts`. Every key is a `{{placeholder}}` in that template, and one line is picked per paper. `field` and `achievement` pools are only used when the user leaves those options empty.

**Adding a new type:**
1. Copy an existing `.svg` in `worker/templates/` and adjust the layout. Add a version with the same file name in `worker/templates/fancy/` too, or `style:Fancy` will fail for that type.
2. Add its file name (without `.svg`) to `TEMPLATE_NAMES` in `worker/paper.ts`. If it needs two people, add it to `PAIR_TEMPLATES` too.
3. Add an entry for it in `worker/jokes.ts` (use `{}` if it has no random lines).
4. Add the choice under `/paper` in `register_commands.py`.
5. Run `npx wrangler deploy` from `worker/`, then `python register_commands.py` from the repository root.

**Parody disclaimer:** Every paper is posted with a "for entertainment purposes only" message, and all Fancy papers also have a footer saying so. These are meant to be funny, not to fool anyone. Please don't use them to impersonate real institutions.

---

## 🏗️ How it works

The bot runs entirely on Cloudflare Workers by default. Discord sends slash commands to a Worker URL, the Worker verifies the signature, and replies inline. Stateless, fast, edge-deployed.

If you also want voice and file features, you attach an optional VPS. When the Worker sees a stateful command, it enqueues the payload to Cloudflare Queues and defers the interaction. The VPS polls the queue, runs the command, and posts the result back via Discord's followup webhook.

```
                    ┌────────────────────────┐
   /paper ───▶ │   Cloudflare Worker    │ ───▶ reply inline
   /quicksearch ──▶ │  (signature, routing)  │
                    └───────────┬────────────┘
                                │ enqueue stateful
                                ▼
                       ┌─────────────────┐
                       │ Cloudflare Queue│
                       └────────┬────────┘
                                │ pull
                                ▼
                       ┌─────────────────┐
                       │  VPS (optional) │ ───▶ followup webhook
                       │  voice, files   │
                       └─────────────────┘
```

**Why the split exists** — Discord only allows *one* Interactions Endpoint URL per application, and voice streaming requires a persistent connection that Workers can't provide. The Worker is the sole entry point for commands; the VPS handles everything that needs to stay alive.

---

## 🛠️ Optional: adding the VPS

If you want voice playback, YouTube downloads, or persistent file storage, attach a VPS.

**Prerequisites:**
- Python 3.11+
- FFmpeg (for audio)
- A Cloudflare API token with **Queue: Read/Edit** and **Workers KV: Edit**

**Setup:**

```bash
cp .env.example .env
# fill in DISCORD_TOKEN, CF_ACCOUNT_ID, CF_QUEUE_ID, CF_KV_NAMESPACE_ID, CF_API_TOKEN

pip install -r requirements.txt
python bot.py
```

The process runs three things concurrently:
- The Gateway client (needed for voice state events)
- The queue poller (pulls forwarded commands from Cloudflare)
- The status reporter (maintains the "VPS is online" flag in KV so the Worker knows when to defer)

Press Ctrl+C to shut down gracefully — the reporter writes `offline` to KV before exiting.

**VPS-handled commands:**

| Command | Description |
|---|---|
| `/join` | Joins your current voice channel |
| `/play <file>` | Plays a local audio file. If it doesn't exist, offers to download it from YouTube. |
| `/leave` | Disconnects from voice |
| `/search query [mode]` | Text or image search with preview buttons |
| `/files list` | Lists files in the download directory |
| `/files upload <filename>` | Uploads a file from the download directory |

---

## 💰 Cost

The Worker-only mode runs comfortably on the **Workers Free tier** for most Discord servers. A small bot doing ~10k commands/month stays well under the free limits.

Adding a VPS costs whatever the VPS costs (typically $5/mo for a small instance). Cloudflare Queues usage is negligible for a small bot. KV writes are not if the VPS runs all day; see **KV write limit** below.

---

## 🧩 Design notes

**Cloudflare-to-Discord fetch hang.** There's a known bug where `fetch()` calls from a Worker to Discord's API can hang indefinitely if the response isn't the last operation in the fetch handler. This shapes the architecture: the Worker always enqueues *before* returning the deferred ACK, and followup uploads happen from the VPS, not the Worker.

**Interaction shim.** When the VPS receives a forwarded interaction, it can't hand the raw payload to `discord.py` (which expects its own `discord.Interaction` objects). `interaction_shim.py` provides a minimal replacement that supports the subset of the API the command handlers use — `user`, `guild`, `response.defer()`, `response.send_message()`, `followup.send()`. It does **not** support `wait_for(...)` or persistent view timeouts.

**KV caching.** KV reads are cached at the edge for up to 60 seconds. The VPS status flag is refreshed every 60 seconds with a 90-second TTL, so worst-case staleness after a crash is ~90 seconds. After that, the Worker returns "bot is offline" instead of deferring.

**KV write limit.** The Workers Free plan allows 1,000 KV writes per day across the account. Each counted `/bonk`, `/hug`, `/slap` or `/highfive` uses one, each guilty `/court` verdict, each `/corrupt`, each `/gazette` issue and each codename change or `/unmask` guess uses one, and the VPS status reporter uses about 1,440 per day if it runs nonstop at the default 60-second refresh. Once the limit is reached, action GIFs still post but their counts stop going up, and the VPS flag expires, so voice and file commands report the bot as offline until the daily reset. If the VPS runs all day, set `VPS_STATUS_REFRESH=180` and `VPS_STATUS_TTL=270` in `.env` (about 480 writes per day). The trade-off is that a crashed VPS can look online for up to about 4.5 minutes, plus KV caching.

KV list requests have a separate limit of 1,000 per day. `/rapsheet` uses one for every 1,000 pairs of people with a counter in that server, up to five. `/gazette` normally uses four per issue, and up to ten in a very busy server. `/codename give` uses one. KV can take up to a minute to show new counts.

**CPU limit.** The Workers Free plan allows 10 ms of CPU time per request, and drawing a paper takes over 100 ms in local tests, with some Fancy designs at 250 ms or more. If papers fail after a deploy, check the Worker logs for CPU limit errors first and try `style:Classic`.

---

## 📄 License

MIT — see `LICENSE`.

---

## ⚠️ Disclaimer

The `/paper` command generates **parody documents for entertainment**. Every paper is posted with a "for entertainment purposes only" message, and the content is intentionally absurd. Do not use these to impersonate real institutions, deceive anyone, or produce documents that could be mistaken for legitimate records.

The `/play` command downloads audio from third-party platforms. Use it only with content you have the right to download and play. Respect platform terms of service and content licenses.
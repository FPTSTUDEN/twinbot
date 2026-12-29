# Deployment and Troubleshooting

## Worker setup

From the Worker directory:

```powershell
Set-Location "C:\Users\LOQ\Documents\webdev\thingys\twinbot\worker"
npm install
npx wrangler login
```

Create the queue if it does not exist:

```powershell
npx wrangler queues create discord-interactions
```

Set secrets. Values are entered interactively and must not be committed:

```powershell
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_TOKEN
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put OPENAI_BASE_URL
```

Optional secrets are `OPENAI_MODEL`, `OPENAI_SYSTEM_PROMPT`, `OPENAI_REASONING_EFFORT`, and `GIF_API_CONTACT` (a URL or email that identifies you to the nekos.best GIF API, which recommends one).

`DISCORD_TOKEN` is the bot token. The Worker uses it server-side to look up users and fetch avatar files when interaction-resolved data is incomplete. It is not the interaction token and must not be sent in a response.

### Command access

The VPS reads `users_list.csv` from disk. The Worker reads the same format from an optional secret, so the user IDs stay out of git. Upload it again after every change:

```powershell
Get-Content ..\users_list.csv -Raw | npx wrangler secret put COMMAND_ACCESS
```

Or in Bash, from the repository root:

```bash
(cd worker && npx wrangler secret put COMMAND_ACCESS < ../users_list.csv)
```

- `command,everyone` opens a command to everyone; `command,<id>;<id>` limits it to those users, including on "Bonk back" style buttons.
- `managers` stands for anyone with Manage Server and can be mixed with IDs, as in `corrupt,managers;<id>`. Listing only IDs for `set-status` or `corrupt` locks out other managers. It works for commands the Worker handles; the VPS ignores it.
- On the VPS, a command that is not listed is denied. On the Worker, it keeps its default: open to everyone, except `set-status` and `corrupt`, which need the Manage Server permission.
- Discord also hides both from members without Manage Server. To let a listed user without that permission see one, add them to that command under Server Settings > Integrations > the bot.
- Commands handled by the VPS are checked by both.
- Secrets are limited to 5 KB, enough for roughly 200 user IDs.

## Deploy and register commands

Dry-run first:

```powershell
npx wrangler deploy --dry-run
```

Deploy:

```powershell
npx wrangler deploy
```

If command options or descriptions changed, synchronize commands from the repository root:

```powershell
Set-Location "C:\Users\LOQ\Documents\webdev\thingys\twinbot"
python register_commands.py
```

The Discord application's Interactions Endpoint URL must point to the deployed Worker URL.

The `/paper` syntax is:

```text
/paper type:<template> user1:<required member> user2:<optional member> field:<optional text> achievement:<optional text> style:<Classic or Fancy>
```

`user2` is optional for single-person templates; for `adoption` (where `user2` is the cat), `divorce`, `friendship` and `marriage` it is required by the handler. For other templates, omitting it uses the first member for both person slots. `style` defaults to Classic. `field` and `achievement` use template-appropriate defaults when omitted. Re-register commands after changing this definition.

The `/court` syntax is below. The 100-character limits are set in both `register_commands.py` and `worker/court.ts`.

```text
/court defendant:<required member> charge:<required text> sentence:<optional text>
```

## `/paper` troubleshooting

### The image says `User xxxx`

Check that the deployed Worker has the secret:

```powershell
npx wrangler secret list
```

Inspect Worker logs for:

- `paper Discord user lookup failed`: `/users/{id}` failed, often because the token is missing or invalid.
- `paper Discord member lookup failed`: guild lookup failed; user lookup may still work.
- `paper users resolved`: selected IDs and whether resolved data was present. Token values are never logged.

The bot must be in the guild for the guild-member endpoint to return a member. The global user endpoint is sufficient for username and global avatar data.

### The default avatar appears

The user object did not include an avatar hash, or the CDN fetch failed. Check for `paper avatar fetch failed`. A default avatar is expected for users without a custom avatar, but not for users whose REST response contains an avatar hash.

### Text or avatars are missing from the PNG

Do not switch back to SVG uploads. Check that:

- `worker/fonts.ts` is bundled and the resvg font option is present.
- Avatar images are resolved before `render()`.
- Templates use `href="{{avatar1}}"` and `href="{{avatar2}}"`.
- `npx wrangler deploy --dry-run` succeeds after template changes.

### Follow-up upload fails

The interaction token is used for the webhook follow-up and is separate from `DISCORD_TOKEN`. Check that the initial deferred response was returned within Discord's deadline and that the follow-up URL uses the interaction's `application_id` and `token`.

## Safe validation checklist

```powershell
Set-Location "C:\Users\LOQ\Documents\webdev\thingys\twinbot\worker"
npm install
npx wrangler deploy --dry-run
Set-Location "C:\Users\LOQ\Documents\webdev\thingys\twinbot"
git diff --check
```

After deploying, test every `/paper` template and check Worker logs for user lookup, avatar resolution, rasterization, and multipart-upload failures.
"""Register the bot's Discord application commands.

Run this module when the command definitions change instead of starting the
long-running bot:

    python worker/register_commands.py

The module can also be imported by ``bot.py`` to attach the same definitions
to the running bot.  Importing it does not connect to Discord or sync commands.
"""

import asyncio
import os

import discord
from discord.ext import commands
from dotenv import load_dotenv


def setup(bot: commands.Bot) -> None:
    """Attach the application commands to ``bot`` without syncing them."""

    @bot.tree.command(name="ping", description="Replies with Pong!")
    async def ping(interaction: discord.Interaction) -> None:
        await interaction.response.send_message("Pong! 🏓")

    @bot.tree.command(name="greet", description="Greets a user")
    async def greet(
        interaction: discord.Interaction, user: discord.Member
    ) -> None:
        await interaction.response.send_message(f"Hello, {user.mention}!")

    @bot.tree.command(
        name="set-status",
        description="Manually set the bot's status flag (handled by the edge Worker)",
    )
    @discord.app_commands.default_permissions(manage_guild=True)
    @discord.app_commands.describe(status="online, offline, or auto")
    @discord.app_commands.choices(
        status=[
            discord.app_commands.Choice(name="online", value="online"),
            discord.app_commands.Choice(name="offline", value="offline"),
            discord.app_commands.Choice(name="auto", value="auto"),
        ]
    )
    async def set_status(
        interaction: discord.Interaction,
        status: discord.app_commands.Choice[str],
    ) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @bot.tree.command(
        name="quicksearch",
        description="Quick web/image search handled by the edge Worker",
    )
    @discord.app_commands.describe(
        query="What to search for",
        option="Result type (default: image)",
        limit="Number of results (default: 1)",
    )
    @discord.app_commands.choices(
        option=[
            discord.app_commands.Choice(name="text", value="text"),
            discord.app_commands.Choice(name="image", value="image"),
        ]
    )
    async def quicksearch(
        interaction: discord.Interaction,
        query: str,
        option: discord.app_commands.Choice[str] = None,
        limit: discord.app_commands.Range[int, 1, 10] = 1,
    ) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @bot.tree.command(
        name="chat",
        description="Ask the configured AI assistant a question",
    )
    @discord.app_commands.describe(message="What would you like to ask?")
    async def chat(interaction: discord.Interaction, message: str) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @bot.tree.command(
        name="paper",
        description="Generate a fake paper between two Discord users",
    )
    @discord.app_commands.describe(
        user1="First person",
        type="Paper template",
        user2=(
            "Optional second person; required for adoption (the cat), divorce, "
            "friendship and marriage"
        ),
        field="Optional field, discipline, or role",
        achievement="Optional achievement or contribution",
        style="Paper design (default: Classic)",
    )
    @discord.app_commands.choices(
        type=[
            discord.app_commands.Choice(name="Adoption", value="adoption"),
            discord.app_commands.Choice(name="Adulting", value="adulting"),
            discord.app_commands.Choice(name="Divorce", value="divorce"),
            discord.app_commands.Choice(name="Doctorate", value="doctorate"),
            discord.app_commands.Choice(
                name="Employee of the Month", value="employee-of-the-month"
            ),
            discord.app_commands.Choice(name="Friendship", value="friendship"),
            discord.app_commands.Choice(name="Marriage", value="marriage"),
            discord.app_commands.Choice(name="Napper", value="napper"),
            discord.app_commands.Choice(name="Nobel Prize", value="nobel"),
            discord.app_commands.Choice(name="Wanted Poster", value="wanted"),
        ],
        style=[
            discord.app_commands.Choice(name="Classic", value="classic"),
            discord.app_commands.Choice(name="Fancy", value="fancy"),
        ],
    )
    async def paper(
        interaction: discord.Interaction,
        user1: discord.Member,
        type: discord.app_commands.Choice[str],
        user2: discord.Member = None,
        field: str = None,
        achievement: str = None,
        style: discord.app_commands.Choice[str] = None,
    ) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @bot.tree.command(name="court", description="Put someone on trial by group chat")
    @discord.app_commands.guild_only()
    @discord.app_commands.describe(
        defendant="Who is on trial",
        charge="What they did",
        sentence="Optional sentence if found guilty (default: the court decides)",
    )
    async def court(
        interaction: discord.Interaction,
        defendant: discord.Member,
        # Keep the limits in step with MAX_TEXT in worker/court.ts.
        charge: discord.app_commands.Range[str, 1, 100],
        sentence: discord.app_commands.Range[str, 1, 100] = None,
    ) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @bot.tree.command(name="rapsheet", description="Look up someone's criminal record")
    @discord.app_commands.guild_only()
    @discord.app_commands.describe(user="Whose record to pull")
    async def rapsheet(
        interaction: discord.Interaction, user: discord.Member
    ) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @bot.tree.command(
        name="gazette", description="Print a tabloid about this server's latest scandals"
    )
    @discord.app_commands.guild_only()
    async def gazette(interaction: discord.Interaction) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @bot.tree.command(
        name="corrupt", description="Abuse your power over someone's rap sheet"
    )
    @discord.app_commands.guild_only()
    @discord.app_commands.default_permissions(manage_guild=True)
    @discord.app_commands.describe(
        user="Whose record to tamper with",
        how="What kind of corruption",
        charge="Optional made-up charge, only used with Frame",
    )
    @discord.app_commands.choices(
        how=[
            discord.app_commands.Choice(name="Frame (fake conviction)", value="frame"),
            discord.app_commands.Choice(name="Pardon (lose the file)", value="pardon"),
            discord.app_commands.Choice(name="Inflate (more bonks)", value="inflate"),
            discord.app_commands.Choice(
                name="Launder (slaps become high fives)", value="launder"
            ),
            discord.app_commands.Choice(name="Undo (restore the truth)", value="undo"),
        ]
    )
    async def corrupt(
        interaction: discord.Interaction,
        user: discord.Member,
        how: discord.app_commands.Choice[str],
        # Keep the limit in step with MAX_CHARGE in worker/corrupt.ts.
        charge: discord.app_commands.Range[str, 1, 100] = None,
    ) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    codename = discord.app_commands.Group(
        name="codename", description="Secret codenames", guild_only=True
    )

    @codename.command(name="give", description="Secretly give someone a codename")
    @discord.app_commands.describe(
        user="Who gets the codename", name="The codename, such as Agent Soggy Toast"
    )
    async def codename_give(
        interaction: discord.Interaction,
        user: discord.Member,
        # Keep the limit in step with MAX_CODENAME in worker/codename.ts.
        name: discord.app_commands.Range[str, 1, 32],
    ) -> None:
        # The Worker intercepts these commands before they reach the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @codename.command(
        name="drop", description="Remove your codename, or one you gave"
    )
    @discord.app_commands.describe(user="Whose codename to remove (default: yours)")
    async def codename_drop(
        interaction: discord.Interaction, user: discord.Member = None
    ) -> None:
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    @codename.command(
        name="inspect", description="Managers only: see who gave a codename"
    )
    @discord.app_commands.describe(user="Whose codename to look up")
    async def codename_inspect(
        interaction: discord.Interaction, user: discord.Member
    ) -> None:
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    bot.tree.add_command(codename)

    @bot.tree.command(name="unmask", description="Guess who gave you your codename")
    @discord.app_commands.guild_only()
    @discord.app_commands.describe(suspect="Who you think did it")
    async def unmask(
        interaction: discord.Interaction, suspect: discord.Member
    ) -> None:
        # The Worker intercepts this command before it reaches the Gateway.
        await interaction.response.send_message(
            "This command is handled by the edge Worker.", ephemeral=True
        )

    def add_action(name: str, description: str) -> None:
        @bot.tree.command(name=name, description=description)
        @discord.app_commands.describe(user="Who is on the receiving end")
        async def action(
            interaction: discord.Interaction, user: discord.Member
        ) -> None:
            # The Worker intercepts this command before it reaches the Gateway.
            await interaction.response.send_message(
                "This command is handled by the edge Worker.", ephemeral=True
            )

    add_action("bonk", "Bonk someone")
    add_action("hug", "Hug someone")
    add_action("slap", "Slap someone")
    add_action("highfive", "High-five someone")


async def _register(token: str) -> None:
    """Connect, sync the command tree once, and disconnect."""

    intents = discord.Intents.none()
    bot = commands.Bot(command_prefix="!", intents=intents)
    setup(bot)

    @bot.event
    async def on_ready() -> None:
        try:
            synced = await bot.tree.sync()
            print(f"Synced {len(synced)} command(s)")
        finally:
            await bot.close()

    await bot.start(token)


def main() -> None:
    load_dotenv()
    token = os.getenv("DISCORD_TOKEN")
    if not token:
        raise ValueError("DISCORD_TOKEN environment variable not set in .env")
    asyncio.run(_register(token))


if __name__ == "__main__":
    main()
export interface Env {
  DISCORD_PUBLIC_KEY: string;
  DISCORD_TOKEN?: string;
  OPENAI_API_KEY: string;
  OPENAI_BASE_URL: string;
  OPENAI_MODEL?: string;
  OPENAI_SYSTEM_PROMPT?: string;
  OPENAI_REASONING_EFFORT?: string;
  GIF_API_CONTACT?: string;
  COMMAND_ACCESS?: string;
  INTERACTION_QUEUE: Queue;
  VPS_STATUS: KVNamespace;
  ASSETS: Fetcher;
}

export interface DiscordResolvedUser {
  id?: string;
  username?: string;
  global_name?: string | null;
  avatar?: string | null;
  bot?: boolean;
}

export interface DiscordResolvedMember {
  user?: DiscordResolvedUser;
  nick?: string | null;
  avatar?: string | null;
}

export interface DiscordInteraction {
  id?: string;
  token?: string;
  application_id?: string;
  guild_id?: string;
  member?: DiscordResolvedMember & { permissions?: string };
  user?: DiscordResolvedUser;
  message?: {
    id?: string;
    mentions?: DiscordResolvedUser[];
    embeds?: Array<{
      author?: { name?: string };
      thumbnail?: { url?: string };
      fields?: Array<{ name: string; value: string }>;
      footer?: { text?: string };
    }>;
  };
  data?: {
    name?: string;
    custom_id?: string;
    options?: Array<{
      name: string;
      value?: string | number;
      /** Present when this option is a subcommand. */
      options?: Array<{ name: string; value?: string | number }>;
    }>;
    resolved?: {
      users?: Record<string, DiscordResolvedUser>;
      members?: Record<string, DiscordResolvedMember>;
    };
  };
  type?: number;
}
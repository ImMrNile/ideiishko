// FILE: telegramAccount.ts
// Purpose: Telegram user-account MTProto operations, isolated from the bot bridge.
// Layer: Server Telegram account service

import { TelegramClient, sessions } from "teleproto";

import {
  WsRpcError,
  type ServerSettings,
  type ServerTelegramAccountMessage,
  type ServerTelegramAccountMessagesResult,
  type ServerStartAgentCallResult,
} from "@iishko/contracts";

export const TELEGRAM_API_ID_ENV = "IISHKO_TELEGRAM_API_ID";
export const TELEGRAM_API_HASH_ENV = "IISHKO_TELEGRAM_API_HASH";
export const TELEGRAM_SESSION_ENV = "IISHKO_TELEGRAM_SESSION";

export interface TelegramAccountClient {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  checkAuthorization(): Promise<boolean>;
  getMe(): Promise<unknown>;
  sendMessage(peer: string | number, params: { message: string }): Promise<unknown>;
  getMessages(peer: string | number, params: { limit: number }): Promise<unknown>;
}

type ClientFactory = (config: {
  apiId: number;
  apiHash: string;
  session: string;
}) => TelegramAccountClient;
const defaultFactory: ClientFactory = ({ apiId, apiHash, session }) =>
  new TelegramClient(new sessions.StringSession(session), apiId, apiHash, {
    connectionRetries: 2,
  }) as unknown as TelegramAccountClient;
let factory = defaultFactory;

export function setTelegramAccountClientFactoryForTests(value: ClientFactory | null): void {
  factory = value ?? defaultFactory;
}

function environment(settings: ServerSettings): Readonly<Record<string, string>> {
  return Object.fromEntries(
    (settings.providerInstances.pi?.environment ?? []).map((entry) => [
      entry.name,
      entry.value ?? "",
    ]),
  );
}

function credentials(settings: ServerSettings): {
  apiId: number;
  apiHash: string;
  session: string;
} {
  const env = environment(settings);
  const apiId = Number(env[TELEGRAM_API_ID_ENV]);
  const apiHash = env[TELEGRAM_API_HASH_ENV]?.trim() ?? "";
  const session = env[TELEGRAM_SESSION_ENV]?.trim() ?? "";
  if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash || !session) {
    throw new WsRpcError({
      message: "Configure Telegram API ID, API hash and account session first.",
      code: "telegram_account_configuration",
    });
  }
  return { apiId, apiHash, session };
}

function recipient(value: string): string | number {
  return /^-?\d+$/u.test(value) ? Number(value) : value;
}

async function withClient<T>(
  settings: ServerSettings,
  run: (client: TelegramAccountClient) => Promise<T>,
): Promise<T> {
  const client = factory(credentials(settings));
  await client.connect();
  try {
    if (!(await client.checkAuthorization())) {
      throw new WsRpcError({
        message: "Telegram account session is not authorized.",
        code: "telegram_account_authorization",
      });
    }
    return await run(client);
  } finally {
    await client.disconnect().catch(() => undefined);
  }
}

function accountIdentity(value: unknown): ServerTelegramAccountMessagesResult["account"] {
  const me = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    id: String(me.id ?? "unknown"),
    ...(typeof me.username === "string" && me.username ? { username: me.username } : {}),
  };
}

export async function sendTelegramAccountTask(options: {
  settings: ServerSettings;
  recipient: string;
  task: string;
}): Promise<ServerStartAgentCallResult> {
  return withClient(options.settings, async (client) => {
    const result = await client.sendMessage(recipient(options.recipient), {
      message: `Agent task:\n\n${options.task}`,
    });
    const id =
      result && typeof result === "object" ? (result as Record<string, unknown>).id : undefined;
    return {
      channel: "telegram",
      mode: "message",
      status: "sent",
      ...(id !== undefined ? { externalId: String(id).slice(0, 256) } : {}),
      notice: "Task sent through the authorized Telegram user account via MTProto.",
    };
  });
}

export async function listTelegramAccountMessages(options: {
  settings: ServerSettings;
  recipient: string;
  limit: number;
}): Promise<ServerTelegramAccountMessagesResult> {
  return withClient(options.settings, async (client) => {
    const [me, result] = await Promise.all([
      client.getMe(),
      client.getMessages(recipient(options.recipient), { limit: options.limit }),
    ]);
    const values = Array.isArray(result) ? result : [];
    const messages: ServerTelegramAccountMessage[] = values.map((entry) => {
      const message = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      const date =
        typeof message.date === "number"
          ? new Date(message.date * 1_000).toISOString()
          : new Date().toISOString();
      return {
        id: String(message.id ?? "unknown"),
        sender: String(message.senderId ?? message.fromId ?? "unknown"),
        text: String(message.message ?? ""),
        date,
      };
    });
    return { account: accountIdentity(me), messages };
  });
}

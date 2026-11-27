import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@iishko/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  listTelegramAccountMessages,
  sendTelegramAccountTask,
  setTelegramAccountClientFactoryForTests,
  TELEGRAM_API_HASH_ENV,
  TELEGRAM_API_ID_ENV,
  TELEGRAM_SESSION_ENV,
  type TelegramAccountClient,
} from "./telegramAccount";

const sessionSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    pi: {
      driver: "pi",
      enabled: true,
      environment: [
        { name: TELEGRAM_API_ID_ENV, value: "12345" },
        { name: TELEGRAM_API_HASH_ENV, value: "secret-hash", sensitive: true },
        { name: TELEGRAM_SESSION_ENV, value: "secret-session", sensitive: true },
      ],
    },
  },
} as ServerSettings;

function mockClient(authorized = true): TelegramAccountClient {
  return {
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    checkAuthorization: vi.fn(async () => authorized),
    getMe: vi.fn(async () => ({ id: 100, username: "owner" })),
    sendMessage: vi.fn(async () => ({ id: 42 })),
    getMessages: vi.fn(async () => [
      { id: 1, senderId: 200, message: "Accepted", date: 1_700_000_000 },
    ]),
  };
}

describe("telegramAccount", () => {
  afterEach(() => setTelegramAccountClientFactoryForTests(null));

  it("sends a task through the authorized MTProto user account", async () => {
    const client = mockClient();
    const factory = vi.fn(() => client);
    setTelegramAccountClientFactoryForTests(factory);

    const result = await sendTelegramAccountTask({
      settings: sessionSettings,
      recipient: "@contact",
      task: "Confirm requirements",
    });

    expect(result).toMatchObject({
      channel: "telegram",
      mode: "message",
      status: "sent",
      externalId: "42",
    });
    expect(factory).toHaveBeenCalledWith({
      apiId: 12345,
      apiHash: "secret-hash",
      session: "secret-session",
    });
    expect(client.sendMessage).toHaveBeenCalledWith("@contact", {
      message: "Agent task:\n\nConfirm requirements",
    });
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it("reads account identity and contact history", async () => {
    setTelegramAccountClientFactoryForTests(() => mockClient());
    const result = await listTelegramAccountMessages({
      settings: sessionSettings,
      recipient: "200",
      limit: 10,
    });

    expect(result.account).toEqual({ id: "100", username: "owner" });
    expect(result.messages).toEqual([
      { id: "1", sender: "200", text: "Accepted", date: "2023-11-14T22:13:20.000Z" },
    ]);
  });

  it("rejects an unauthorized session and still disconnects", async () => {
    const client = mockClient(false);
    setTelegramAccountClientFactoryForTests(() => client);

    await expect(
      sendTelegramAccountTask({ settings: sessionSettings, recipient: "200", task: "Test" }),
    ).rejects.toMatchObject({ code: "telegram_account_authorization" });
    expect(client.disconnect).toHaveBeenCalledOnce();
  });
});

import { createServer } from "node:http";

import {
  DEFAULT_SERVER_SETTINGS,
  type ProviderInstanceConfig,
  type ServerSettings,
  type ServerStartAgentCallInput,
} from "@iishko/contracts";
import type { OutboundHttpRequest, OutboundHttpResponse } from "@iishko/shared/outboundHttp";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_CALL_GATEWAY_TOKEN_ENV,
  AGENT_CALL_GATEWAY_URL_ENV,
  AGENT_CALL_TELEGRAM_TOKEN_ENV,
  startAgentCall,
} from "./agentCalls";
import {
  setTelegramAccountClientFactoryForTests,
  TELEGRAM_API_HASH_ENV,
  TELEGRAM_API_ID_ENV,
  TELEGRAM_SESSION_ENV,
  type TelegramAccountClient,
} from "./telegramAccount";

const input: ServerStartAgentCallInput = {
  channel: "whatsapp",
  recipient: "+15551234567",
  task: "Confirm the deployment window",
  approved: true,
};

function settings(environment: NonNullable<ProviderInstanceConfig["environment"]>): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      pi: { driver: "pi", enabled: true, environment },
    },
  };
}

function json(status: number, payload: unknown): OutboundHttpResponse {
  return {
    status,
    headers: new Headers(),
    body: new TextEncoder().encode(JSON.stringify(payload)),
    url: "https://voice.example.test/calls",
  };
}

describe("startAgentCall", () => {
  afterEach(() => {
    setTelegramAccountClientFactoryForTests(null);
    vi.restoreAllMocks();
  });

  it("requires explicit owner approval", async () => {
    await expect(
      startAgentCall({ input: { ...input, approved: false }, settings: settings([]) }),
    ).rejects.toMatchObject({ code: "agent_call_approval_required" });
  });

  it("starts a call through the configured gateway without leaking its token", async () => {
    const request = vi.fn(async (_input: OutboundHttpRequest) =>
      json(200, { id: "call-1", status: "queued" }),
    );
    const result = await startAgentCall({
      input,
      settings: settings([
        { name: AGENT_CALL_GATEWAY_URL_ENV, value: "https://voice.example.test/calls" },
        { name: AGENT_CALL_GATEWAY_TOKEN_ENV, value: "secret-token", sensitive: true },
      ]),
      request,
    });

    expect(result).toEqual({
      channel: "whatsapp",
      mode: "call",
      status: "queued",
      externalId: "call-1",
    });
    expect(request).toHaveBeenCalledOnce();
    const outbound = request.mock.calls[0]![0];
    expect(outbound.url).toBe("https://voice.example.test/calls");
    expect(outbound.body).not.toContain("secret-token");
    expect(outbound.headers).toMatchObject({ authorization: "Bearer secret-token" });
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("sends a Telegram task as a message instead of claiming a voice call", async () => {
    let requestBody = "";
    const server = createServer((request, response) => {
      request.on("data", (chunk) => {
        requestBody += String(chunk);
      });
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, result: { message_id: 42 } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const result = await startAgentCall({
        input: { ...input, channel: "telegram", recipient: "123456" },
        settings: settings([
          { name: AGENT_CALL_TELEGRAM_TOKEN_ENV, value: "123:secret", sensitive: true },
          { name: "IISHKO_TELEGRAM_API_BASE", value: base },
        ]),
      });

      expect(result).toMatchObject({
        channel: "telegram",
        mode: "message",
        status: "sent",
        externalId: "42",
      });
      expect(result.notice).toContain("does not support outbound voice calls");
      expect(JSON.parse(requestBody)).toMatchObject({
        chat_id: 123456,
        text: expect.stringContaining(input.task),
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("uses MTProto for a Telegram user-account task", async () => {
    const client: TelegramAccountClient = {
      connect: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => undefined),
      checkAuthorization: vi.fn(async () => true),
      getMe: vi.fn(async () => ({ id: 100 })),
      sendMessage: vi.fn(async () => ({ id: 77 })),
      getMessages: vi.fn(async () => []),
    };
    setTelegramAccountClientFactoryForTests(() => client);

    const result = await startAgentCall({
      input: { ...input, channel: "telegram", recipient: "@contact", action: "message" },
      settings: settings([
        { name: TELEGRAM_API_ID_ENV, value: "12345" },
        { name: TELEGRAM_API_HASH_ENV, value: "secret-hash", sensitive: true },
        { name: TELEGRAM_SESSION_ENV, value: "secret-session", sensitive: true },
      ]),
    });

    expect(result).toMatchObject({ mode: "message", status: "sent", externalId: "77" });
    expect(client.sendMessage).toHaveBeenCalledWith("@contact", {
      message: expect.stringContaining(input.task),
    });
  });

  it("uses the voice gateway for a Telegram user-account call", async () => {
    const request = vi.fn(async (_input: OutboundHttpRequest) =>
      json(200, { id: "tg-call-1", status: "initiated" }),
    );
    const result = await startAgentCall({
      input: { ...input, channel: "telegram", recipient: "@contact", action: "call" },
      settings: settings([
        { name: TELEGRAM_SESSION_ENV, value: "secret-session", sensitive: true },
        { name: AGENT_CALL_GATEWAY_URL_ENV, value: "https://voice.example.test/calls" },
        { name: AGENT_CALL_GATEWAY_TOKEN_ENV, value: "secret-token", sensitive: true },
      ]),
      request,
    });

    expect(result).toMatchObject({ channel: "telegram", mode: "call", status: "initiated" });
    const outbound = request.mock.calls[0]![0];
    expect(JSON.parse(String(outbound.body))).toMatchObject({
      channel: "telegram",
      metadata: { account: "user" },
    });
  });

  it("reports missing gateway configuration before any network request", async () => {
    const request = vi.fn();
    await expect(startAgentCall({ input, settings: settings([]), request })).rejects.toMatchObject({
      code: "agent_call_configuration",
    });
    expect(request).not.toHaveBeenCalled();
  });
});

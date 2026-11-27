// FILE: agentCalls.ts
// Purpose: Owner-approved agent voice/message actions over explicit server boundaries.
// Layer: Server agent communication service

import {
  WsRpcError,
  type ServerSettings,
  type ServerStartAgentCallInput,
  type ServerStartAgentCallResult,
} from "@iishko/contracts";
import { decodeOutboundJson, outboundHttp } from "@iishko/shared/outboundHttp";

import { makeTelegramApi } from "./telegramBridge/telegramApi";
import { sendTelegramAccountTask, TELEGRAM_SESSION_ENV } from "./telegramAccount";

export const AGENT_CALL_GATEWAY_URL_ENV = "IISHKO_AGENT_CALL_GATEWAY_URL";
export const AGENT_CALL_GATEWAY_TOKEN_ENV = "IISHKO_AGENT_CALL_GATEWAY_TOKEN";
export const AGENT_CALL_TELEGRAM_TOKEN_ENV = "IISHKO_TELEGRAM_BOT_TOKEN";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function environment(settings: ServerSettings): Readonly<Record<string, string>> {
  return Object.fromEntries(
    (settings.providerInstances.pi?.environment ?? []).map((entry) => [
      entry.name,
      entry.value ?? "",
    ]),
  );
}

function failure(message: string, code = "agent_call_failed"): WsRpcError {
  return new WsRpcError({ message, code });
}

function gatewayUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw failure("The voice gateway URL is invalid.", "agent_call_configuration");
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw failure("The voice gateway requires HTTPS.", "agent_call_configuration");
  }
  if (url.username || url.password) {
    throw failure(
      "The voice gateway URL must not contain credentials.",
      "agent_call_configuration",
    );
  }
  return url;
}

export async function startAgentCall(options: {
  readonly input: ServerStartAgentCallInput;
  readonly settings: ServerSettings;
  readonly request?: typeof outboundHttp.request | undefined;
}): Promise<ServerStartAgentCallResult> {
  const { input } = options;
  if (!input.approved) {
    throw failure("Explicit owner approval is required.", "agent_call_approval_required");
  }
  const env = environment(options.settings);

  if (input.channel === "telegram" && (input.action ?? "message") === "message") {
    if (env[TELEGRAM_SESSION_ENV]?.trim()) {
      return sendTelegramAccountTask({
        settings: options.settings,
        recipient: input.recipient,
        task: input.task,
      });
    }
    const token = env[AGENT_CALL_TELEGRAM_TOKEN_ENV]?.trim();
    if (!token) {
      throw failure("Connect a Telegram bot token first.", "agent_call_configuration");
    }
    const numericRecipient = /^-?\d+$/u.test(input.recipient)
      ? Number(input.recipient)
      : input.recipient;
    if (typeof numericRecipient === "number" && !Number.isSafeInteger(numericRecipient)) {
      throw failure("The Telegram chat id is invalid.", "agent_call_configuration");
    }
    const api = makeTelegramApi({
      token,
      env: { IISHKO_TELEGRAM_API_BASE: env.IISHKO_TELEGRAM_API_BASE },
    });
    const result = await api.call<{ message_id?: number }>("sendMessage", {
      chat_id: numericRecipient,
      text: `Agent task:\n\n${input.task}`,
      disable_web_page_preview: true,
    });
    if (!result.ok) {
      throw failure(result.description || "Telegram rejected the task.", "agent_call_provider");
    }
    return {
      channel: "telegram",
      mode: "message",
      status: "sent",
      ...(result.result?.message_id ? { externalId: String(result.result.message_id) } : {}),
      notice:
        "Telegram Bot API does not support outbound voice calls; the task was sent as a message.",
    };
  }

  const rawUrl = env[AGENT_CALL_GATEWAY_URL_ENV]?.trim();
  const token = env[AGENT_CALL_GATEWAY_TOKEN_ENV]?.trim();
  if (!rawUrl || !token) {
    throw failure("Configure the voice gateway URL and API key first.", "agent_call_configuration");
  }
  const url = gatewayUrl(rawUrl);
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  const request = options.request ?? outboundHttp.request.bind(outboundHttp);
  const response = await request({
    url: url.href,
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      version: 1,
      channel: input.channel,
      recipient: input.recipient,
      task: input.task,
      metadata: {
        source: "iishko-ide",
        ...(input.channel === "telegram"
          ? { account: env[TELEGRAM_SESSION_ENV]?.trim() ? "user" : "bot" }
          : {}),
      },
    }),
    policy: {
      service: "agent-voice-gateway",
      allowedOrigins: [url.origin],
      timeoutMs: 20_000,
      maxRequestBytes: 16 * 1024,
      maxResponseBytes: 64 * 1024,
      maxRedirects: 0,
      maxConcurrent: 2,
      maxQueued: 4,
      requirePublicAddress: !loopback,
      allowLoopbackHttp: loopback,
      allowBenchmarkAddressRange: true,
    },
  });
  if (response.status < 200 || response.status >= 300) {
    throw failure(`Voice gateway returned HTTP ${response.status}.`, "agent_call_provider");
  }
  const payload = decodeOutboundJson(response, { maxDepth: 8, maxNodes: 2_000 });
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const rawStatus = (body as Record<string, unknown>).status;
  const status = rawStatus === "queued" ? "queued" : "initiated";
  const rawId =
    (body as Record<string, unknown>).id ??
    (body as Record<string, unknown>).callId ??
    (body as Record<string, unknown>).call_id;
  const notice = (body as Record<string, unknown>).message;
  return {
    channel: input.channel,
    mode: "call",
    status,
    ...(typeof rawId === "string" || typeof rawId === "number"
      ? { externalId: String(rawId).slice(0, 256) }
      : {}),
    ...(typeof notice === "string" && notice.trim() ? { notice: notice.trim().slice(0, 512) } : {}),
  };
}

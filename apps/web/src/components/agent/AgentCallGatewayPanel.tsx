// FILE: AgentCallGatewayPanel.tsx
// Purpose: Configure and approve real agent voice-gateway, Telegram bot and MTProto account actions.
// Layer: Agent communication UI

import type {
  ProviderInstanceConfigMap,
  ServerAgentCallChannel,
  ServerStartAgentCallResult,
  ServerTelegramAccountMessagesResult,
} from "@iishko/contracts";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { ensureNativeApi } from "~/nativeApi";

const GATEWAY_URL = "IISHKO_AGENT_CALL_GATEWAY_URL";
const GATEWAY_TOKEN = "IISHKO_AGENT_CALL_GATEWAY_TOKEN";
const TELEGRAM_TOKEN = "IISHKO_TELEGRAM_BOT_TOKEN";
const TELEGRAM_API_ID = "IISHKO_TELEGRAM_API_ID";
const TELEGRAM_API_HASH = "IISHKO_TELEGRAM_API_HASH";
const TELEGRAM_SESSION = "IISHKO_TELEGRAM_SESSION";
const TELEGRAM_FIELDS = [
  GATEWAY_URL,
  GATEWAY_TOKEN,
  TELEGRAM_TOKEN,
  TELEGRAM_API_ID,
  TELEGRAM_API_HASH,
  TELEGRAM_SESSION,
];

export function AgentCallGatewayPanel() {
  const [channel, setChannel] = useState<ServerAgentCallChannel>("whatsapp");
  const [telegramMode, setTelegramMode] = useState<"bot" | "user">("bot");
  const [recipient, setRecipient] = useState("");
  const [task, setTask] = useState("");
  const [gatewayUrl, setGatewayUrl] = useState("");
  const [token, setToken] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [session, setSession] = useState("");
  const [pending, setPending] = useState<"saving" | "calling" | "reading" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [result, setResult] = useState<ServerStartAgentCallResult | null>(null);
  const [messages, setMessages] = useState<ServerTelegramAccountMessagesResult | null>(null);
  const userAccount = channel === "telegram" && telegramMode === "user";

  const saveConfiguration = async (action: "message" | "call") => {
    const api = ensureNativeApi();
    if (channel !== "telegram" && (!gatewayUrl.trim() || !token.trim())) {
      throw new Error("Enter the voice gateway URL and API key.");
    }
    if (channel === "telegram" && telegramMode === "bot" && !token.trim()) {
      throw new Error("Enter the Telegram bot token.");
    }
    if (userAccount && (!apiId.trim() || !apiHash.trim() || !session.trim())) {
      throw new Error("Enter Telegram API ID, API hash and account session.");
    }
    if (action === "call" && userAccount && (!gatewayUrl.trim() || !token.trim())) {
      throw new Error(
        "Telegram account calls require an MTProto/WebRTC voice gateway URL and key.",
      );
    }
    const settings = await api.server.getSettings();
    const existing = settings.providerInstances.pi ?? { driver: "pi" as const, enabled: true };
    const names = new Set(TELEGRAM_FIELDS);
    const environment = (existing.environment ?? []).filter((entry) => !names.has(entry.name));
    if (channel === "telegram" && telegramMode === "bot") {
      environment.push({ name: TELEGRAM_TOKEN, value: token.trim(), sensitive: true });
    } else if (userAccount) {
      environment.push(
        { name: TELEGRAM_API_ID, value: apiId.trim(), sensitive: false },
        { name: TELEGRAM_API_HASH, value: apiHash.trim(), sensitive: true },
        { name: TELEGRAM_SESSION, value: session.trim(), sensitive: true },
      );
      if (gatewayUrl.trim() && token.trim()) {
        environment.push(
          { name: GATEWAY_URL, value: gatewayUrl.trim(), sensitive: false },
          { name: GATEWAY_TOKEN, value: token.trim(), sensitive: true },
        );
      }
    } else {
      environment.push(
        { name: GATEWAY_URL, value: gatewayUrl.trim(), sensitive: false },
        { name: GATEWAY_TOKEN, value: token.trim(), sensitive: true },
      );
    }
    await api.server.updateSettings({
      providerInstances: {
        ...settings.providerInstances,
        pi: { ...existing, driver: "pi", enabled: true, environment },
      } as ProviderInstanceConfigMap,
    });
    setToken("");
    setApiHash("");
    setSession("");
    setSaved(true);
  };

  const save = async () => {
    if (pending) return;
    setPending("saving");
    setError(null);
    setSaved(false);
    try {
      await saveConfiguration("message");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  };

  const start = async (action: "message" | "call") => {
    if (pending) return;
    if (!recipient.trim() || !task.trim()) {
      setError("Enter a recipient and the agent task.");
      return;
    }
    setPending("calling");
    setError(null);
    setResult(null);
    try {
      await saveConfiguration(action);
      const startAgentCall = ensureNativeApi().server.startAgentCall;
      if (!startAgentCall) throw new Error("This transport does not support agent calls yet.");
      const nextResult = await startAgentCall({
        channel,
        recipient: recipient.trim(),
        task: task.trim(),
        approved: true,
        action,
      });
      setResult(nextResult);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  };

  const readMessages = async () => {
    if (pending) return;
    if (!recipient.trim()) {
      setError("Enter a Telegram chat ID or @username.");
      return;
    }
    setPending("reading");
    setError(null);
    try {
      await saveConfiguration("message");
      const read = ensureNativeApi().server.telegramAccountMessages;
      if (!read) throw new Error("This transport does not support Telegram account history yet.");
      setMessages(await read({ recipient: recipient.trim(), limit: 10, approved: true }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="flex flex-col gap-4 border-t border-border pt-5">
      <div>
        <h3 className="text-ui font-semibold text-foreground">Contact calls and tasks</h3>
        <p className="mt-1 text-ui-sm text-muted-foreground">
          WhatsApp/custom uses your configured voice gateway. Telegram supports a bot, or a user
          account through MTProto with real send/read operations. Account voice calls require an
          MTProto/WebRTC gateway.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
          Channel
          <select
            className="h-9 rounded-md border border-border bg-background px-3 text-ui"
            value={channel}
            onChange={(event) => setChannel(event.target.value as ServerAgentCallChannel)}
          >
            <option value="whatsapp">WhatsApp voice gateway</option>
            <option value="telegram">Telegram</option>
            <option value="custom">Custom voice gateway</option>
          </select>
        </label>
        {channel === "telegram" ? (
          <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
            Telegram mode
            <select
              className="h-9 rounded-md border border-border bg-background px-3 text-ui"
              value={telegramMode}
              onChange={(event) => setTelegramMode(event.target.value as "bot" | "user")}
            >
              <option value="bot">Bot account</option>
              <option value="user">User account (MTProto)</option>
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
          Recipient
          <Input
            value={recipient}
            onChange={(event) => setRecipient(event.target.value)}
            placeholder={channel === "telegram" ? "Chat ID or @username" : "+15551234567"}
          />
        </label>
      </div>

      {userAccount ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
            Telegram API ID
            <Input
              value={apiId}
              onChange={(event) => setApiId(event.target.value)}
              inputMode="numeric"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
            Telegram API hash
            <Input
              type="password"
              value={apiHash}
              onChange={(event) => setApiHash(event.target.value)}
              autoComplete="off"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-ui-sm font-medium sm:col-span-2">
            Telegram StringSession
            <Textarea
              value={session}
              onChange={(event) => setSession(event.target.value)}
              autoComplete="off"
              className="min-h-20"
            />
          </label>
        </div>
      ) : null}

      {channel !== "telegram" || userAccount ? (
        <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
          {userAccount ? "MTProto/WebRTC voice gateway URL (calls)" : "Voice gateway URL"}
          <Input
            type="url"
            value={gatewayUrl}
            onChange={(event) => setGatewayUrl(event.target.value)}
            placeholder="https://voice.example.com/calls"
          />
        </label>
      ) : null}
      {channel !== "telegram" || telegramMode === "bot" || userAccount ? (
        <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
          {channel === "telegram" && telegramMode === "bot"
            ? "Telegram bot token"
            : userAccount
              ? "Voice gateway API key (calls)"
              : "Gateway API key"}
          <Input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={
              channel === "telegram" && telegramMode === "bot" ? "123456:token" : "API key"
            }
            autoComplete="off"
          />
        </label>
      ) : null}
      <label className="flex flex-col gap-1.5 text-ui-sm font-medium">
        Task for the contact
        <Textarea
          value={task}
          onChange={(event) => setTask(event.target.value)}
          placeholder="Confirm the project requirements and report the answer."
          className="min-h-24"
        />
      </label>

      {error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      ) : null}
      {saved ? <p className="text-ui-sm text-status-success">Secure configuration saved.</p> : null}
      {result ? (
        <div role="status" className="rounded-lg border border-border p-3 text-ui-sm">
          <p className="font-medium capitalize text-foreground">
            {result.mode} {result.status}
          </p>
          {result.externalId ? (
            <p className="mt-1 text-muted-foreground">Reference: {result.externalId}</p>
          ) : null}
          {result.notice ? <p className="mt-1 text-muted-foreground">{result.notice}</p> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={pending !== null}
          onClick={() => void save()}
        >
          {pending === "saving" ? "Saving…" : "Save secure configuration"}
        </Button>
        {channel === "telegram" ? (
          <Button type="button" disabled={pending !== null} onClick={() => void start("message")}>
            {pending === "calling" ? "Sending…" : "Approve & send task"}
          </Button>
        ) : (
          <Button type="button" disabled={pending !== null} onClick={() => void start("call")}>
            {pending === "calling" ? "Contacting…" : "Approve & start call"}
          </Button>
        )}
        {userAccount ? (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void start("call")}
            >
              Approve & start account call
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void readMessages()}
            >
              {pending === "reading" ? "Reading…" : "Read account messages"}
            </Button>
          </>
        ) : null}
      </div>

      {messages ? (
        <div className="rounded-lg border border-border p-3">
          <p className="text-ui-sm font-medium text-foreground">
            Account:{" "}
            {messages.account.username ? `@${messages.account.username}` : messages.account.id}
          </p>
          <div className="mt-2 flex flex-col gap-2">
            {messages.messages.map((message) => (
              <div key={message.id} className="rounded-md bg-muted/30 p-2 text-ui-sm">
                <p className="text-ui-xs text-muted-foreground">
                  {message.sender} · {message.date}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-foreground">{message.text}</p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

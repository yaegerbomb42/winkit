"use client";

import { Check, Copy, Eye, EyeOff, Loader2, MessageSquare, Plug, RefreshCw, Server, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { OLLAMA_DEFAULT_HOST, ollamaCapabilityChips, type OllamaCapabilities } from "@/lib/connectors/ollama";
import type { McpBridgeTokenView, McpClientId } from "@/lib/connectors/mcpBridge";
import { useConnectorHost, saveConnector, useVerification } from "@/lib/connectorsClient";
import { daemonBase } from "@/lib/daemon";
import type { Settings } from "@/lib/settings";

/**
 * Integrations: Ollama, Slack and the MCP bridge in one quiet view.
 * Secrets are written to the host vault and are never echoed back; the MCP
 * token is the only credential shown (on demand) because clients need it.
 */

type OllamaModelView = { id: string; name: string; sizeBytes: number; modifiedAt: string; capabilities: OllamaCapabilities };
type OllamaView = {
  host: string;
  online: boolean;
  latencyMs: number;
  checkedAt: string;
  error?: string;
  models: OllamaModelView[];
  registered?: string[];
  profile?: { id: string; label: string; model: string; models: string[] } | null;
};

function Pill({ tone = "idle", children }: { tone?: "ok" | "warn" | "info" | "idle"; children: ReactNode }) {
  const style =
    tone === "ok"
      ? "border-emerald-300/30 bg-emerald-400/10 text-emerald-200"
      : tone === "warn"
        ? "border-amber-300/30 bg-amber-400/10 text-amber-200"
        : tone === "info"
          ? "border-teal-300/30 bg-teal-400/10 text-teal-100"
          : "border-white/10 bg-white/[0.04] text-white/45";
  return <span className={"shrink-0 rounded-full border px-2 py-px text-[10px] font-medium " + style}>{children}</span>;
}

function Card({ icon, title, subtitle, badge, children }: { icon: ReactNode; title: string; subtitle: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-white/[0.07] bg-white/[0.02] p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white/70">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-medium text-white/85">{title}</span>
            {badge}
          </div>
          <div className="text-[11.5px] text-white/40">{subtitle}</div>
        </div>
      </div>
      <div className="mt-3 space-y-2.5">{children}</div>
    </section>
  );
}

function CopyButton({ onCopy, copied, label = "Copy" }: { onCopy: () => void; copied: boolean; label?: string }) {
  return (
    <button type="button" onClick={onCopy} className="neo-btn h-7 shrink-0 gap-1 rounded-lg px-2 text-[10.5px]" title={label}>
      {copied ? <Check size={11} /> : <Copy size={11} />}
      {copied ? "Copied" : label}
    </button>
  );
}

export function ConnectorsPanel({ s }: { s: Settings }) {
  /* ── Ollama ── */
  const [host, setHost] = useState(OLLAMA_DEFAULT_HOST);
  const [ollama, setOllama] = useState<OllamaView | null>(null);
  const [ollamaBusy, setOllamaBusy] = useState<"" | "scan" | "register" | "remove">("");
  const [ollamaError, setOllamaError] = useState("");
  const [ollamaNote, setOllamaNote] = useState("");

  /* ── Slack ── */
  const connectorHost = useConnectorHost();
  const slackVerification = useVerification("conn:slack");
  const slackItem = connectorHost?.items["conn:slack"];
  const [botToken, setBotToken] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [slackBusy, setSlackBusy] = useState(false);
  const [slackStatus, setSlackStatus] = useState("");
  const [slackCopied, setSlackCopied] = useState(false);
  const telegramItem = connectorHost?.items["conn:telegram"];
  const [tgToken, setTgToken] = useState("");
  const [tgAllow, setTgAllow] = useState("");
  const [tgOwner, setTgOwner] = useState("");
  const [tgOwnerUser, setTgOwnerUser] = useState("");
  const [tgEnabledOverride, setTgEnabledOverride] = useState<boolean | null>(null);
  const tgEnabled = tgEnabledOverride ?? telegramItem?.enabled !== false;
  const [tgPolling, setTgPolling] = useState<boolean | null>(null);
  const [tgRevokeOverride, setTgRevokeOverride] = useState<boolean | null>(null);
  const tgRevoke = tgRevokeOverride ?? !!telegramItem?.secrets.TELEGRAM_REVOKED?.hasSecret;
  const [tgBusy, setTgBusy] = useState(false);
  const [tgStatus, setTgStatus] = useState("");
  const webhookPath = "/api/connectors/slack?workspace=" + encodeURIComponent(s.workspaceId || "default");

  /* ── MCP bridge ── */
  const [mcp, setMcp] = useState<McpBridgeTokenView | null>(null);
  const [mcpError, setMcpError] = useState("");
  const [mcpBusy, setMcpBusy] = useState(false);
  const [client, setClient] = useState<McpClientId>("cursor");
  const [showToken, setShowToken] = useState(false);
  const [copied, setCopied] = useState("");

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await fetch("/api/mcp/config", { credentials: "same-origin", cache: "no-store" }).catch(() => null);
      if (!alive) return;
      const j = r ? ((await r.json().catch(() => ({}))) as McpBridgeTokenView & { error?: string }) : null;
      if (r?.ok && j) setMcp(j);
      else setMcpError(j?.error ?? "The MCP bridge is unavailable.");
    })();
    return () => {
      alive = false;
    };
  }, []);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied(""), 1500);
    } catch {
      /* clipboard blocked: the text is still selectable */
    }
  };

  const scanOllama = async () => {
    setOllamaBusy("scan");
    setOllamaError("");
    setOllamaNote("");
    try {
      const r = await fetch("/api/connectors/ollama?host=" + encodeURIComponent(host), { credentials: "same-origin", cache: "no-store" });
      const j = (await r.json().catch(() => ({}))) as OllamaView & { error?: string };
      if (!r.ok) setOllamaError(j.error ?? "Ollama discovery failed");
      else setOllama(j);
    } finally {
      setOllamaBusy("");
    }
  };

  const registerOllama = async () => {
    if (!ollama?.models.length) return;
    setOllamaBusy("register");
    setOllamaError("");
    try {
      const models = ollama.models.filter((m) => !m.capabilities.embedding).map((m) => m.id);
      const r = await fetch("/api/connectors/ollama", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host, models, activate: true }),
      });
      const j = (await r.json().catch(() => ({}))) as OllamaView & { error?: string };
      if (!r.ok) setOllamaError(j.error ?? "Could not register models");
      else {
        setOllama(j);
        setOllamaNote(j.profile ? `Saved to “${j.profile.label}” · ${j.registered?.length ?? 0} model${(j.registered?.length ?? 0) === 1 ? "" : "s"}` : "No models registered");
      }
    } finally {
      setOllamaBusy("");
    }
  };

  const removeOllama = async () => {
    setOllamaBusy("remove");
    setOllamaError("");
    try {
      const r = await fetch("/api/connectors/ollama?host=" + encodeURIComponent(host), { method: "DELETE", credentials: "same-origin" });
      const j = (await r.json().catch(() => ({}))) as { removed?: number; error?: string };
      if (!r.ok) setOllamaError(j.error ?? "Could not remove the Ollama profile");
      else {
        setOllamaNote(`Removed ${j.removed ?? 0} Ollama profile${(j.removed ?? 0) === 1 ? "" : "s"}`);
        setOllama(null);
      }
    } finally {
      setOllamaBusy("");
    }
  };

  const saveTelegram = async () => {
    setTgBusy(true);
    setTgStatus("");
    try {
      const secrets: Record<string, string> = {};
      if (tgToken.trim()) secrets.TELEGRAM_BOT_TOKEN = tgToken.trim();
      if (tgAllow.trim()) secrets.TELEGRAM_ALLOWED_CHATS = tgAllow.trim();
      if (tgOwner.trim()) secrets.TELEGRAM_OWNER_CHAT_ID = tgOwner.trim();
      if (tgOwnerUser.trim()) secrets.TELEGRAM_OWNER_USER_ID = tgOwnerUser.trim();
      const savedRevoke = !!telegramItem?.secrets.TELEGRAM_REVOKED?.hasSecret;
      if (tgRevoke !== savedRevoke) secrets.TELEGRAM_REVOKED = tgRevoke ? "1" : "";
      const savedEnabled = telegramItem?.enabled !== false;
      if (!Object.keys(secrets).length && tgEnabled === savedEnabled) {
        setTgStatus("Enter a bot token or allowlist first.");
        return;
      }
      await saveConnector(s, { id: "conn:telegram", enabled: tgEnabled, secrets });
      setTgToken("");
      setTgAllow("");
      setTgOwner("");
      setTgOwnerUser("");
      setTgEnabledOverride(null);
      setTgRevokeOverride(null);
      setTgStatus("Saved to the host vault. The daemon long-polls — no webhook.");
    } catch (e) {
      setTgStatus((e as Error).message || "Could not save to the vault.");
    } finally {
      setTgBusy(false);
    }
  };

  const clearTelegramField = async (name: string, label: string) => {
    setTgBusy(true);
    try {
      await saveConnector(s, { id: "conn:telegram", secrets: { [name]: "" } });
      setTgStatus(label + " cleared.");
    } catch (e) {
      setTgStatus((e as Error).message || "Could not clear " + label + ".");
    } finally {
      setTgBusy(false);
    }
  };

  const channelRoute = async (action: "status" | "start" | "stop" | "identity", body?: Record<string, unknown>) => {
    setTgBusy(true);
    try {
      const r = await fetch(daemonBase(s) + "/channels/telegram/" + action, {
        method: action === "status" ? "GET" : "POST",
        headers: { authorization: `Bearer ${s.daemonToken}`, "content-type": "application/json", "x-winkit-workspace": s.workspaceId || "default" },
        credentials: "include",
        cache: "no-store",
        body: body ? JSON.stringify(body) : undefined,
      });
      const j = (await r.json().catch(() => ({}))) as { polling?: boolean; manualStop?: boolean; revoked?: boolean; error?: string };
      if (!r.ok) throw new Error(j.error || "channel request failed (" + r.status + ")");
      setTgPolling(!!j.polling);
      if (action === "identity" && typeof j.revoked === "boolean") setTgRevokeOverride(j.revoked);
      setTgStatus(action === "status" ? (j.polling ? "Polling." : j.manualStop ? "Stopped (manual)." : "Not polling.") : action === "stop" ? "Polling stopped until you start it again." : action === "start" ? "Polling started." : j.revoked ? "Owner revoked." : "Owner restored.");
    } catch (e) {
      setTgStatus((e as Error).message || "Channel request failed.");
    } finally {
      setTgBusy(false);
    }
  };

  const saveSlack = async () => {
    setSlackBusy(true);
    setSlackStatus("");
    try {
      const secrets: Record<string, string> = {};
      if (botToken.trim()) secrets.SLACK_BOT_TOKEN = botToken.trim();
      if (signingSecret.trim()) secrets.SLACK_SIGNING_SECRET = signingSecret.trim();
      if (!Object.keys(secrets).length) {
        setSlackStatus("Enter a bot token or signing secret first.");
        return;
      }
      await saveConnector(s, { id: "conn:slack", enabled: true, secrets });
      setBotToken("");
      setSigningSecret("");
      setSlackStatus("Saved to the host vault.");
    } catch (e) {
      setSlackStatus((e as Error).message || "Could not save to the vault.");
    } finally {
      setSlackBusy(false);
    }
  };

  const rotateMcpToken = async () => {
    setMcpBusy(true);
    setMcpError("");
    try {
      const r = await fetch("/api/mcp/config", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "rotate" }) });
      const j = (await r.json().catch(() => ({}))) as McpBridgeTokenView & { error?: string };
      if (!r.ok) setMcpError(j.error ?? "Could not rotate the token");
      else setMcp(j);
    } finally {
      setMcpBusy(false);
    }
  };

  const hasBotToken = !!slackItem?.secrets.SLACK_BOT_TOKEN?.hasSecret;
  const hasSigningSecret = !!slackItem?.secrets.SLACK_SIGNING_SECRET?.hasSecret;
  const slackTone = hasSigningSecret && hasBotToken ? "ok" : hasSigningSecret || hasBotToken ? "warn" : "idle";
  const slackLabel = hasSigningSecret && hasBotToken ? "Connected" : hasSigningSecret || hasBotToken ? "Partial" : "Not set up";
  const chatModels = ollama?.models.filter((m) => !m.capabilities.embedding) ?? [];
  const activeSnippet = mcp?.snippets.find((x) => x.id === client);

  return (
    <div className="space-y-4">
      <header className="pb-1">
        <div className="text-[15px] font-medium tracking-tight text-white/90">Integrations</div>
        <div className="text-[12px] text-white/45">Bring Winkit into the apps you already use.</div>
      </header>

      {/* ── Ollama ── */}
      <Card
        icon={<Server size={15} />}
        title="Ollama"
        subtitle="Local models, discovered automatically"
        badge={ollama ? <Pill tone={ollama.online ? "ok" : "warn"}>{ollama.online ? "Online" : "Offline"}</Pill> : undefined}
      >
        <div className="flex gap-2">
          <input className="field min-w-0 flex-1 font-mono text-[11.5px]" value={host} spellCheck={false} onChange={(e) => setHost(e.target.value)} aria-label="Ollama host" placeholder={OLLAMA_DEFAULT_HOST} />
          <button onClick={() => void scanOllama()} disabled={!!ollamaBusy} className="neo-btn h-9 shrink-0 gap-1.5 rounded-xl px-3 text-[12px] disabled:opacity-40">
            {ollamaBusy === "scan" ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Scan
          </button>
        </div>
        {ollamaError && <div className="text-[11.5px] text-red-300/90">{ollamaError}</div>}
        {ollama && !ollama.online && (
          <div className="rounded-lg border border-amber-300/20 bg-amber-400/[0.06] px-2.5 py-1.5 text-[11px] text-amber-100/80">
            {ollama.error ?? "Ollama is not running"} · start it with <span className="font-mono">ollama serve</span> and scan again.
          </div>
        )}
        {ollama?.online && (
          <>
            <div className="flex items-center justify-between text-[10.5px] text-white/35">
              <span>
                {ollama.models.length} installed · {chatModels.length} chat-capable · {ollama.latencyMs} ms
              </span>
              <span className="font-mono">{new Date(ollama.checkedAt).toLocaleTimeString()}</span>
            </div>
            {ollama.models.length > 0 && (
              <div className="scroll max-h-48 space-y-1 overflow-y-auto pr-0.5">
                {ollama.models.map((m) => (
                  <div key={m.id} className="flex items-center gap-2 rounded-lg border border-white/[0.05] bg-black/20 px-2.5 py-1.5">
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-white/70" title={m.id}>
                      {m.id}
                    </span>
                    <span className="flex shrink-0 flex-wrap justify-end gap-1">
                      {ollamaCapabilityChips(m.capabilities).map((c) => (
                        <span key={c} className="rounded-full border border-white/10 bg-white/[0.04] px-1.5 py-px text-[9.5px] text-white/45">
                          {c}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <button onClick={() => void registerOllama()} disabled={!!ollamaBusy || !chatModels.length} className="go-btn h-8 rounded-lg px-3 text-[11.5px] disabled:opacity-40">
                {ollamaBusy === "register" ? "Registering…" : `Register ${chatModels.length} model${chatModels.length === 1 ? "" : "s"}`}
              </button>
              <button onClick={() => void removeOllama()} disabled={!!ollamaBusy} className="neo-btn h-8 gap-1 rounded-lg px-2.5 text-[11px] hover:!text-red-200 disabled:opacity-40">
                {ollamaBusy === "remove" ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />} Remove profile
              </button>
              <span className="flex-1" />
              <span className="text-[10.5px] text-white/30">Native ids · never forwarded to a cloud provider</span>
            </div>
          </>
        )}
        {ollamaNote && <div className="text-[11px] text-teal-200/80">{ollamaNote}</div>}
      </Card>

      {/* ── Slack ── */}
      <Card
        icon={<MessageSquare size={15} />}
        title="Slack"
        subtitle="Two-way bridge: mentions and commands run Winkit, replies land in the thread"
        badge={<Pill tone={slackTone}>{slackLabel}</Pill>}
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <div className="label mb-1">Bot token {hasBotToken && <span className="text-emerald-300/80">· saved</span>}</div>
            <input type="password" autoComplete="off" spellCheck={false} className="field font-mono text-[11.5px]" placeholder={hasBotToken ? "•••••••• (leave blank to keep)" : "xoxb-…"} value={botToken} onChange={(e) => setBotToken(e.target.value)} />
          </label>
          <label className="block">
            <div className="label mb-1">Signing secret {hasSigningSecret && <span className="text-emerald-300/80">· saved</span>}</div>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              className="field font-mono text-[11.5px]"
              placeholder={hasSigningSecret ? "•••••••• (leave blank to keep)" : "Slack app → Basic Information"}
              value={signingSecret}
              onChange={(e) => setSigningSecret(e.target.value)}
            />
          </label>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => void saveSlack()} disabled={slackBusy} className="go-btn h-8 rounded-lg px-3 text-[11.5px] disabled:opacity-40">
            {slackBusy ? "Saving…" : "Save to vault"}
          </button>
          {slackVerification && <Pill tone={slackVerification.status === "verified" ? "ok" : slackVerification.status === "invalid" ? "warn" : "idle"}>{slackVerification.status}</Pill>}
          {slackStatus && <span className="text-[11px] text-white/45">{slackStatus}</span>}
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-white/[0.05] bg-black/20 px-2.5 py-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-white/50" title={webhookPath}>
            {webhookPath}
          </span>
          <CopyButton onCopy={() => void copy("slack-url", webhookPath)} copied={copied === "slack-url"} />
        </div>
        <p className="text-[10.5px] leading-relaxed text-white/30">
          In your Slack app enable Event Subscriptions with this request URL, subscribe to <span className="font-mono">app_mention</span> and <span className="font-mono">message.channels</span>, and add a slash command.
          Each thread maps to one Winkit session.
        </p>
      </Card>

      {/* ── Telegram ── */}
      <Card
        icon={<MessageSquare size={15} />}
        title="Telegram"
        subtitle="Long-poll. Allowlist denies by default. One owner, revocable."
        badge={<Pill tone={telegramItem?.secrets.TELEGRAM_BOT_TOKEN?.hasSecret ? "ok" : "idle"}>{telegramItem?.secrets.TELEGRAM_BOT_TOKEN?.hasSecret ? "Token in vault" : "Not set up"}</Pill>}
      >
        <label className="block">
          <div className="label mb-1">Bot token {telegramItem?.secrets.TELEGRAM_BOT_TOKEN?.hasSecret && <span className="text-emerald-300/80">· saved</span>}</div>
          <input type="password" autoComplete="off" spellCheck={false} className="field font-mono text-[11.5px]" placeholder={telegramItem?.secrets.TELEGRAM_BOT_TOKEN?.hasSecret ? "•••••••• (leave blank to keep)" : "123456:ABC…"} value={tgToken} onChange={(e) => setTgToken(e.target.value)} />
        </label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <div className="label mb-1">Allowed chat ids {telegramItem?.secrets.TELEGRAM_ALLOWED_CHATS?.hasSecret && <span className="text-emerald-300/80">· saved</span>}</div>
            <input autoComplete="off" spellCheck={false} className="field font-mono text-[11.5px]" placeholder="123456789, 987654321" value={tgAllow} onChange={(e) => setTgAllow(e.target.value)} />
          </label>
          <label className="block">
            <div className="label mb-1">Owner chat id {telegramItem?.secrets.TELEGRAM_OWNER_CHAT_ID?.hasSecret && <span className="text-emerald-300/80">· saved</span>}</div>
            <input autoComplete="off" spellCheck={false} className="field font-mono text-[11.5px]" placeholder="Blank claims the first allowed private chat" value={tgOwner} onChange={(e) => setTgOwner(e.target.value)} />
          </label>
          <label className="block">
            <div className="label mb-1">Owner user id {telegramItem?.secrets.TELEGRAM_OWNER_USER_ID?.hasSecret && <span className="text-emerald-300/80">· saved</span>}</div>
            <input autoComplete="off" spellCheck={false} className="field font-mono text-[11.5px]" placeholder="Claimed with the owner chat" value={tgOwnerUser} onChange={(e) => setTgOwnerUser(e.target.value)} />
          </label>
        </div>
        <p className="text-[10.5px] leading-relaxed text-white/30">Private chats only — group members never get owner powers, and Approve / Deny checks the owner user id too.</p>
        <label className="flex items-center gap-2 text-[11.5px] text-white/55">
          <input type="checkbox" checked={tgEnabled} onChange={(e) => setTgEnabledOverride(e.target.checked)} />
          Enabled
        </label>
        <label className="flex items-center gap-2 text-[11.5px] text-white/55">
          <input type="checkbox" checked={tgRevoke} onChange={(e) => setTgRevokeOverride(e.target.checked)} />
          Revoke owner access
        </label>
        <div className="flex items-center gap-2">
          <button onClick={() => void saveTelegram()} disabled={tgBusy} className="go-btn h-8 rounded-lg px-3 text-[11.5px] disabled:opacity-40">
            {tgBusy ? "Saving…" : "Save to vault"}
          </button>
          {tgStatus && <span className="text-[11px] text-white/45">{tgStatus}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => void channelRoute("status")} disabled={tgBusy} className="neo-btn h-7 rounded-lg px-2 text-[10.5px] disabled:opacity-40">Status{tgPolling == null ? "" : tgPolling ? " · polling" : " · stopped"}</button>
          <button onClick={() => void channelRoute("start")} disabled={tgBusy} className="neo-btn h-7 rounded-lg px-2 text-[10.5px] disabled:opacity-40">Start polling</button>
          <button onClick={() => void channelRoute("stop")} disabled={tgBusy} className="neo-btn h-7 rounded-lg px-2 text-[10.5px] disabled:opacity-40">Stop polling</button>
          <button onClick={() => void channelRoute("identity", { revoke: !tgRevoke })} disabled={tgBusy} className="neo-btn h-7 rounded-lg px-2 text-[10.5px] disabled:opacity-40">{tgRevoke ? "Restore owner" : "Revoke owner"}</button>
          <button onClick={() => void clearTelegramField("TELEGRAM_ALLOWED_CHATS", "Allowlist")} disabled={tgBusy || !telegramItem?.secrets.TELEGRAM_ALLOWED_CHATS?.hasSecret} className="neo-btn h-7 rounded-lg px-2 text-[10.5px] disabled:opacity-40">Clear allowlist</button>
          <button onClick={() => void clearTelegramField("TELEGRAM_OWNER_CHAT_ID", "Owner chat")} disabled={tgBusy || !telegramItem?.secrets.TELEGRAM_OWNER_CHAT_ID?.hasSecret} className="neo-btn h-7 rounded-lg px-2 text-[10.5px] disabled:opacity-40">Clear owner</button>
          <button onClick={() => void clearTelegramField("TELEGRAM_OWNER_USER_ID", "Owner user")} disabled={tgBusy || !telegramItem?.secrets.TELEGRAM_OWNER_USER_ID?.hasSecret} className="neo-btn h-7 rounded-lg px-2 text-[10.5px] disabled:opacity-40">Clear owner user</button>
        </div>
        <p className="text-[10.5px] leading-relaxed text-white/30">
          Commands: <span className="font-mono">/status</span>, <span className="font-mono">/stop</span>, <span className="font-mono">/brief</span>. Ask-first actions get Approve / Deny buttons. Quiet hours hold new tasks. The token is never written to the agent environment or logs.
        </p>
      </Card>

      {/* ── MCP bridge ── */}
      <Card icon={<Plug size={15} />} title="MCP Bridge" subtitle="Cursor · Claude Code · VS Code" badge={mcp ? <Pill tone="ok">Local · bearer token</Pill> : undefined}>
        {mcpError && <div className="text-[11.5px] text-red-300/90">{mcpError}</div>}
        {mcp && (
          <>
            <div className="flex items-center gap-2 rounded-lg border border-white/[0.05] bg-black/20 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-white/55">{mcp.endpoint}</span>
              <CopyButton onCopy={() => void copy("endpoint", mcp.endpoint)} copied={copied === "endpoint"} />
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-white/[0.05] bg-black/20 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-white/55">{showToken ? mcp.token : "•".repeat(28) + mcp.token.slice(-6)}</span>
              <button type="button" onClick={() => setShowToken((v) => !v)} className="neo-btn h-7 w-7 shrink-0 rounded-lg" aria-label={showToken ? "Hide token" : "Show token"}>
                {showToken ? <EyeOff size={11} /> : <Eye size={11} />}
              </button>
              <CopyButton onCopy={() => void copy("token", mcp.token)} copied={copied === "token"} />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {(mcp.snippets ?? []).map((x) => (
                <button key={x.id} className="seg !h-7 !px-2.5 text-[11px]" data-on={client === x.id} onClick={() => setClient(x.id)}>
                  {x.label}
                </button>
              ))}
              <span className="flex-1" />
              <button onClick={() => void rotateMcpToken()} disabled={mcpBusy} className="neo-btn h-7 gap-1 rounded-lg px-2 text-[10.5px] disabled:opacity-40" title="Invalidate every configured client">
                <RefreshCw size={11} /> Rotate
              </button>
            </div>
            {activeSnippet && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-white/35">{activeSnippet.configPath}</span>
                  <CopyButton onCopy={() => void copy("snippet", activeSnippet.snippet)} copied={copied === "snippet"} label="Copy config" />
                </div>
                <pre className="scroll max-h-56 overflow-auto rounded-xl border border-white/[0.06] bg-black/30 p-3 font-mono text-[10.5px] leading-relaxed text-white/60">{activeSnippet.snippet}</pre>
                <div className="text-[10.5px] text-white/30">{activeSnippet.note}</div>
              </div>
            )}
            <div className="flex flex-wrap gap-1 pt-0.5">
              {(mcp.tools ?? []).map((t) => (
                <span key={t.name} className="rounded-full border border-white/10 bg-white/[0.04] px-1.5 py-px font-mono text-[9.5px] text-white/45" title={t.description}>
                  {t.name.replace(/^winkit_/, "")}
                </span>
              ))}
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

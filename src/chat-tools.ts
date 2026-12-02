import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { readExport, type Chat, type DateOrder, type Message } from "whatsapp-export-reader";

const cache = new Map<string, { mtimeMs: number; dateOrder: string; chat: Chat }>();

export function resolvePath(path: string): string {
  return resolve(path.startsWith("~/") ? homedir() + path.slice(1) : path);
}

/** Parses an export once and reuses it until the file changes. */
export async function loadChat(path: string, dateOrder: DateOrder | "auto" = "auto"): Promise<Chat> {
  const full = resolvePath(path);
  const { mtimeMs } = await stat(full);
  const hit = cache.get(full);
  if (hit && hit.mtimeMs === mtimeMs && hit.dateOrder === dateOrder) return hit.chat;
  const chat = await readExport(full, { dateOrder });
  cache.set(full, { mtimeMs, dateOrder, chat });
  return chat;
}

/** One message per line, with its index so an answer can point back to it. */
export function formatMessage(m: Message): string {
  const when = m.timestamp.replace("T", " ").slice(0, 16);
  let body = m.text;
  if (m.attachment) {
    const label = m.attachment.kind === "voice" ? "voice message" : m.attachment.kind;
    body = `[${label}: ${m.attachment.name}${m.attachment.inExport ? "" : ", not in export"}]${m.text ? " " + m.text : ""}`;
  } else if (m.omittedMedia) {
    body = `[${m.omittedMedia} omitted by the export]`;
  }
  const who = m.system || !m.sender ? "(notice)" : `${m.sender}:`;
  return `#${m.index} ${when} ${who} ${body.replace(/\n/g, " / ")}`;
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function summary(chat: Chat): string {
  const people = chat.participants.map((p) => `${p} (${chat.messages.filter((m) => m.sender === p && !m.system).length})`);
  const kinds = new Map<string, number>();
  let missing = 0;
  for (const m of chat.messages) {
    if (!m.attachment) continue;
    kinds.set(m.attachment.kind, (kinds.get(m.attachment.kind) ?? 0) + 1);
    if (!m.attachment.inExport) missing++;
  }
  const first = chat.messages[0]?.timestamp.slice(0, 10);
  const last = chat.messages[chat.messages.length - 1]?.timestamp.slice(0, 10);
  const lines = [
    `Chat: ${chat.title ?? "(no title in export)"}`,
    `Exported from: ${chat.platform === "ios" ? "iPhone" : "Android"}`,
    `Period: ${first} to ${last}`,
    `Messages: ${chat.messages.length}`,
    `Participants: ${people.join(", ") || "(none)"}`,
    `Attachments: ${[...kinds].map(([k, n]) => `${n} ${k}`).join(", ") || "none"}${missing ? ` (${missing} referenced but not in the export)` : ""}`,
    `Date order: ${chat.dateOrder}`,
  ];
  if (chat.warnings.length) lines.push(`Notes: ${chat.warnings.join(" ")}`);
  return lines.join("\n");
}

export interface MessageFilter {
  from_date?: string;
  to_date?: string;
  sender?: string;
  offset?: number;
  limit?: number;
}

export function selectMessages(chat: Chat, f: MessageFilter): { lines: string[]; total: number } {
  const sender = f.sender ? fold(f.sender) : null;
  const matched = chat.messages.filter((m) => {
    const day = m.timestamp.slice(0, 10);
    if (f.from_date && day < f.from_date) return false;
    if (f.to_date && day > f.to_date) return false;
    if (sender && !(m.sender && fold(m.sender).includes(sender))) return false;
    return true;
  });
  const offset = f.offset ?? 0;
  const limit = f.limit ?? 200;
  return { lines: matched.slice(offset, offset + limit).map(formatMessage), total: matched.length };
}

export function search(chat: Chat, query: string, sender: string | undefined, limit: number): { lines: string[]; total: number } {
  const q = fold(query);
  const who = sender ? fold(sender) : null;
  const hits = chat.messages.filter((m) => {
    if (who && !(m.sender && fold(m.sender).includes(who))) return false;
    return fold(`${m.text} ${m.attachment?.name ?? ""}`).includes(q);
  });
  return { lines: hits.slice(0, limit).map(formatMessage), total: hits.length };
}

export function attachments(chat: Chat, kind: string | undefined, limit: number): { lines: string[]; total: number } {
  const list = chat.messages.filter((m) => m.attachment && (!kind || m.attachment.kind === kind));
  const lines = list.slice(0, limit).map((m) => {
    const a = m.attachment!;
    const size = a.size !== undefined ? `, ${a.size} bytes` : "";
    return `#${m.index} ${m.timestamp.replace("T", " ").slice(0, 16)} ${m.sender ?? "(notice)"}: ${a.name} (${a.kind}${a.inExport ? size : ", not in export"})`;
  });
  return { lines, total: list.length };
}

export function stats(chat: Chat): string {
  const people = chat.messages.filter((m) => m.sender && !m.system);
  const bySender = new Map<string, { messages: number; voice: number; media: number }>();
  const byMonth = new Map<string, number>();
  const byDay = new Map<string, number>();
  for (const m of people) {
    const s = bySender.get(m.sender!) ?? { messages: 0, voice: 0, media: 0 };
    s.messages++;
    if (m.attachment?.kind === "voice") s.voice++;
    else if (m.attachment) s.media++;
    bySender.set(m.sender!, s);
    byMonth.set(m.timestamp.slice(0, 7), (byMonth.get(m.timestamp.slice(0, 7)) ?? 0) + 1);
    byDay.set(m.timestamp.slice(0, 10), (byDay.get(m.timestamp.slice(0, 10)) ?? 0) + 1);
  }
  const busiest = [...byDay].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return [
    "Messages by person:",
    ...[...bySender].map(([p, s]) => `- ${p}: ${s.messages} messages, ${s.voice} voice messages, ${s.media} other attachments`),
    "",
    "Messages by month:",
    ...[...byMonth].map(([month, n]) => `- ${month}: ${n}`),
    "",
    "Busiest days:",
    ...busiest.map(([day, n]) => `- ${day}: ${n}`),
  ].join("\n");
}

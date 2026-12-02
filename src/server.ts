import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readMedia } from "whatsapp-export-reader";
import { z } from "zod";
import { attachments, loadChat, resolvePath, search, selectMessages, stats, summary } from "./chat-tools.js";

const VERSION = "0.1.1";

const path = z.string().describe("Path to the WhatsApp export: the .zip from Export chat, or the .txt");
const dateOrder = z
  .enum(["auto", "dmy", "mdy", "ymd"])
  .optional()
  .describe("Date order of the export. Leave as auto unless open_export reported a guess that looks wrong");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const page = (lines: string[], total: number, shown: string) =>
  text(lines.length ? `${shown} (${lines.length} of ${total}):\n${lines.join("\n")}` : `No messages matched (0 of ${total}).`);

export function createServer(): McpServer {
  const server = new McpServer({ name: "whatsapp-export", version: VERSION });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    "open_export",
    {
      title: "Open a WhatsApp export",
      description:
        "Read a WhatsApp chat export and summarise it: participants and their message counts, period, attachments and anything unusual about the file. Call this first.",
      inputSchema: { path, date_order: dateOrder },
      annotations: readOnly,
    },
    async ({ path, date_order }) => text(summary(await loadChat(path, date_order))),
  );

  server.registerTool(
    "get_messages",
    {
      title: "Read messages",
      description:
        "Return messages in chronological order, optionally between two dates and/or from one sender, one per line as `#index YYYY-MM-DD HH:MM Sender: text`. Use it to read a period in full; use search_messages to find a word. The first line says how many matched, so page with offset and limit until all are read.",
      inputSchema: {
        path,
        from_date: day.optional().describe("First day to include, YYYY-MM-DD"),
        to_date: day.optional().describe("Last day to include, YYYY-MM-DD"),
        sender: z.string().optional().describe("Only messages from this person (partial name, case and accents ignored)"),
        offset: z.number().int().min(0).optional().describe("Number of matching messages to skip, for paging. Default 0"),
        limit: z.number().int().min(1).max(1000).optional().describe("Most messages to return. Default 200"),
        date_order: dateOrder,
      },
      annotations: readOnly,
    },
    async ({ path, date_order, ...filter }) => {
      const { lines, total } = selectMessages(await loadChat(path, date_order), filter);
      return page(lines, total, "Messages");
    },
  );

  server.registerTool(
    "search_messages",
    {
      title: "Search messages",
      description:
        "Find messages whose text or attachment name contains a word or phrase, ignoring case and accents, optionally from one sender. Returns matches as `#index YYYY-MM-DD HH:MM Sender: text`; read the surrounding messages with get_messages on that date to see replies.",
      inputSchema: {
        path,
        query: z.string().min(1).describe("Word or phrase to look for, matched as a substring"),
        sender: z.string().optional().describe("Only messages from this person (partial name, case and accents ignored)"),
        limit: z.number().int().min(1).max(500).optional().describe("Most matches to return. Default 50"),
        date_order: dateOrder,
      },
      annotations: readOnly,
    },
    async ({ path, query, sender, limit, date_order }) => {
      const { lines, total } = search(await loadChat(path, date_order), query, sender, limit ?? 50);
      return page(lines, total, `Messages containing "${query}"`);
    },
  );

  server.registerTool(
    "list_attachments",
    {
      title: "List attachments",
      description:
        "List the photos, voice messages, videos, documents and other files the chat refers to, with message index, time, sender, size, and whether the export contains the file. Use it before save_attachment to get exact file names.",
      inputSchema: {
        path,
        kind: z
          .enum(["voice", "audio", "image", "video", "sticker", "document", "contact", "other"])
          .optional()
          .describe("Only this kind of file. voice = voice messages; audio = other audio files"),
        limit: z.number().int().min(1).max(2000).optional().describe("Most attachments to return. Default 500"),
        date_order: dateOrder,
      },
      annotations: readOnly,
    },
    async ({ path, kind, limit, date_order }) => {
      const { lines, total } = attachments(await loadChat(path, date_order), kind, limit ?? 500);
      return page(lines, total, "Attachments");
    },
  );

  server.registerTool(
    "chat_stats",
    {
      title: "Chat statistics",
      description:
        "Count the chat's activity: messages, voice messages and other attachments per person, messages per month, and the five busiest days. WhatsApp notices are excluded. Use it for questions about who wrote how much or when the chat was most active; it returns counts only, never message text.",
      inputSchema: { path, date_order: dateOrder },
      annotations: readOnly,
    },
    async ({ path, date_order }) => text(stats(await loadChat(path, date_order))),
  );

  server.registerTool(
    "save_attachment",
    {
      title: "Save an attachment",
      description:
        "Copy one file out of a .zip export (a photo, a voice message .opus, a document) into a folder on disk, by the exact name list_attachments gives. Overwrites a file of the same name in that folder. Returns the saved path, or an error if the export does not contain the file.",
      inputSchema: {
        path,
        name: z.string().describe("File name as listed by list_attachments"),
        output_dir: z.string().describe("Folder to save into; created if missing"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ path, name, output_dir }) => {
      const bytes = await readMedia(resolvePath(path), name);
      if (!bytes) return { ...text(`The export does not contain ${name}.`), isError: true };
      const dir = resolvePath(output_dir);
      await mkdir(dir, { recursive: true });
      const target = join(dir, basename(name));
      await writeFile(target, bytes);
      return text(`Saved ${bytes.length} bytes to ${target}`);
    },
  );

  return server;
}

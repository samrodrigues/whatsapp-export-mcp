import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readMedia } from "whatsapp-export-reader";
import { z } from "zod";
import { attachments, loadChat, resolvePath, search, selectMessages, stats, summary } from "./chat-tools.js";

const VERSION = "0.1.0";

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
        "Return messages in order, optionally between two dates and from one sender. Each line starts with #index so answers can cite the exact message. Page with offset and limit.",
      inputSchema: {
        path,
        from_date: day.optional().describe("First day to include, YYYY-MM-DD"),
        to_date: day.optional().describe("Last day to include, YYYY-MM-DD"),
        sender: z.string().optional().describe("Only messages from this person (partial name, case and accents ignored)"),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(1000).optional().describe("Default 200"),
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
      description: "Find messages containing a word or phrase (case and accents ignored), optionally from one sender.",
      inputSchema: {
        path,
        query: z.string().min(1),
        sender: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional().describe("Default 50"),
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
        "List the photos, voice messages, videos, documents and other files the chat refers to, with who sent them, when, and whether the export contains them.",
      inputSchema: {
        path,
        kind: z.enum(["voice", "audio", "image", "video", "sticker", "document", "contact", "other"]).optional(),
        limit: z.number().int().min(1).max(2000).optional().describe("Default 500"),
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
      description: "Messages, voice messages and other attachments per person, messages per month, and the busiest days.",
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
        "Copy one file out of the export (a photo, a voice message .opus, a document) into a folder, by the name the chat uses for it. Returns the saved path.",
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

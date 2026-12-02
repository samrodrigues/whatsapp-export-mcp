import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import yazl from "yazl";
import { createServer } from "../src/server.js";

const CHAT = [
  "1/5/24, 9:41 AM - Messages and calls are end-to-end encrypted.",
  "1/5/24, 9:41 AM - Ana Souza: Did you get the contract?",
  "1/5/24, 9:43 AM - Bruno Lima: IMG-20240105-WA0003.jpg (file attached)",
  "page 2 is the signature",
  "1/5/24, 12:10 PM - Ana Souza: PTT-20240105-WA0004.opus (file attached)",
  "1/13/24, 8:00 PM - Bruno Lima: Reunião amanhã às 10",
  "2/20/24, 7:15 AM - Ana Souza: PTT-20240220-WA0009.opus (file attached)",
].join("\n");

function zip(files: Record<string, string | Buffer>): Promise<Buffer> {
  const z = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) z.addBuffer(Buffer.from(content), name);
  z.end();
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    z.outputStream.on("data", (c: Buffer) => chunks.push(c));
    z.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

let client: Client;
let dir: string;
let exportPath: string;

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: result.content[0].text, isError: result.isError };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "wa-mcp-"));
  exportPath = join(dir, "export.zip");
  await writeFile(
    exportPath,
    await zip({
      "WhatsApp Chat with Ana Souza.txt": CHAT,
      "IMG-20240105-WA0003.jpg": "jpeg-bytes",
      "PTT-20240105-WA0004.opus": "opus-bytes",
    }),
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
});

describe("whatsapp-export MCP server", () => {
  it("lists its tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["chat_stats", "get_messages", "list_attachments", "open_export", "save_attachment", "search_messages"],
    );
  });

  it("summarises an export", async () => {
    const { text } = await call("open_export", { path: exportPath });
    expect(text).toContain("Chat: WhatsApp Chat with Ana Souza");
    expect(text).toContain("Period: 2024-01-05 to 2024-02-20");
    expect(text).toContain("Participants: Ana Souza (3), Bruno Lima (2)");
    expect(text).toContain("2 voice");
    expect(text).toContain("(1 referenced but not in the export)");
  });

  it("returns messages in a date range with citable indexes", async () => {
    const { text } = await call("get_messages", { path: exportPath, from_date: "2024-01-06", to_date: "2024-01-31" });
    expect(text).toBe("Messages (1 of 1):\n#4 2024-01-13 20:00 Bruno Lima: Reunião amanhã às 10");
  });

  it("searches ignoring case and accents", async () => {
    const { text } = await call("search_messages", { path: exportPath, query: "REUNIAO" });
    expect(text).toContain("#4 2024-01-13 20:00 Bruno Lima: Reunião amanhã às 10");
  });

  it("lists voice messages and says which are missing", async () => {
    const { text } = await call("list_attachments", { path: exportPath, kind: "voice" });
    expect(text).toContain("PTT-20240105-WA0004.opus (voice, 10 bytes)");
    expect(text).toContain("PTT-20240220-WA0009.opus (voice, not in export)");
  });

  it("counts per person and per month", async () => {
    const { text } = await call("chat_stats", { path: exportPath });
    expect(text).toContain("- Ana Souza: 3 messages, 2 voice messages, 0 other attachments");
    expect(text).toContain("- 2024-01: 4");
  });

  it("saves an attachment, and reports one the export lacks", async () => {
    const out = join(dir, "media");
    const saved = await call("save_attachment", { path: exportPath, name: "IMG-20240105-WA0003.jpg", output_dir: out });
    expect(saved.text).toContain("Saved 10 bytes");
    expect(await readFile(join(out, "IMG-20240105-WA0003.jpg"), "utf8")).toBe("jpeg-bytes");

    const missing = await call("save_attachment", { path: exportPath, name: "PTT-20240220-WA0009.opus", output_dir: out });
    expect(missing.isError).toBe(true);
  });

  it("reports a file that is not a WhatsApp export as a tool error", async () => {
    const notes = join(dir, "notes.txt");
    await writeFile(notes, "shopping list\nmilk");
    const result = await call("open_export", { path: notes });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/No WhatsApp message lines/);
  });
});

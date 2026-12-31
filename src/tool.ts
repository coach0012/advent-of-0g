// Door VI: a cash book tool. Entries are remembered between sessions.
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type OpenAI from "openai";
import { MODEL, createClient, loadConfig, systemMessage } from "./lib/client.js";
import { appendJsonl, logTurn, readLog } from "./lib/log.js";

const BOOK = "data/cashbook.jsonl";
type Entry = { type: "in" | "out"; amount: number; note: string; date: string };

const tools: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "cash_book",
      description: "Record money in or out in the user's cash book, or show the entries and balance.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "show"] },
          type: { type: "string", enum: ["in", "out"] },
          amount: { type: "number" },
          note: { type: "string" },
        },
        required: ["action"],
      },
    },
  },
];

function readBook(): Entry[] {
  if (!existsSync(BOOK)) return [];
  return readFileSync(BOOK, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Entry);
}

function runTool(name: string, rawArgs: string): string {
  if (name !== "cash_book") return JSON.stringify({ ok: false, error: `unknown tool ${name}` });
  const a = JSON.parse(rawArgs || "{}") as Partial<Entry> & { action?: string };
  if (a.action === "add") {
    const amount = Number(a.amount);
    if ((a.type !== "in" && a.type !== "out") || !(amount > 0)) {
      return JSON.stringify({ ok: false, error: "add needs type (in or out) and a positive amount" });
    }
    appendJsonl(BOOK, { type: a.type, amount, note: a.note ?? "", date: new Date().toISOString().slice(0, 10) });
  }
  const entries = readBook();
  const balance = entries.reduce((sum, e) => sum + (e.type === "in" ? e.amount : -e.amount), 0);
  return JSON.stringify({ ok: true, balance, entries: entries.slice(-20) });
}

const config = loadConfig();
const client = createClient(config);
const messages: OpenAI.ChatCompletionMessageParam[] = [
  {
    role: "system",
    content: `${systemMessage(config)} You keep my cash book. Always use the cash_book tool to record or check money, and give the balance it returns. Amounts are in RWF unless I say otherwise.`,
  },
  ...readLog().slice(-10).map(({ role, content }) => ({ role, content })),
];

async function turn(text: string): Promise<void> {
  messages.push({ role: "user", content: text });
  logTurn("user", text);
  // The model may call the tool a few times before it answers in words.
  for (let step = 0; step < 5; step++) {
    const res = await client.chat.completions.create({ model: MODEL, messages, tools });
    const msg = res.choices[0]?.message;
    if (!msg) return;
    messages.push(msg);
    const calls = msg.tool_calls ?? [];
    if (!calls.length) {
      console.log(`${config.name}: ${msg.content ?? ""}\n`);
      logTurn("assistant", msg.content ?? "");
      return;
    }
    for (const call of calls) {
      if (call.type !== "function") continue;
      const result = runTool(call.function.name, call.function.arguments);
      console.log(`  [tool] ${call.function.name}(${call.function.arguments}) -> ${result}`);
      messages.push({ role: "tool", tool_call_id: call.id, content: result });
    }
  }
}

console.log(`${config.name}'s cash book. Type /exit to stop.\n`);
const rl = createInterface({ input: stdin, output: stdout });
while (true) {
  let text: string;
  try {
    text = (await rl.question("You: ")).trim();
  } catch {
    break;
  }
  if (!text) continue;
  if (text === "/exit" || text === "/quit") break;
  try {
    await turn(text);
  } catch (err) {
    console.error(`[error] ${(err as Error).message}`);
  }
}
rl.close();

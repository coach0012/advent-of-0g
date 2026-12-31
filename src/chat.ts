// Doors I and II: a streamed chat that picks up where you left off.
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type OpenAI from "openai";
import { MODEL, createClient, loadConfig, systemMessage } from "./lib/client.js";
import { LOG_PATH, logTurn, readLog } from "./lib/log.js";

const RESUME_TURNS = 20;
const HELP = "Commands: /history, /log, /help, /exit";

const config = loadConfig();
const client = createClient(config);

const past = readLog().slice(-RESUME_TURNS);
const messages: OpenAI.ChatCompletionMessageParam[] = [
  {
    role: "system",
    content: `${systemMessage(config)} You are my build buddy. Keep track of my projects, answer briefly, and suggest one small next step when I am working on something.`,
  },
  ...past.map(({ role, content }) => ({ role, content })),
];

console.log(`🎁 ${config.name}'s Workshop on ${MODEL}`);
console.log(past.length ? `Picking up your last ${past.length} turns.` : "Fresh start.");
console.log(`${HELP}\n`);

const rl = createInterface({ input: stdin, output: stdout });
rl.on("SIGINT", () => {
  rl.close();
  process.exit(0);
});

while (true) {
  let text: string;
  try {
    text = (await rl.question("You: ")).trim();
  } catch {
    break; // input closed
  }
  if (!text) continue;
  if (text === "/exit" || text === "/quit") break;

  if (text.startsWith("/")) {
    if (text === "/log") {
      console.log(`${readLog().length} turns saved in ${LOG_PATH}\n`);
    } else if (text === "/history") {
      for (const t of readLog().slice(-6)) console.log(`${t.role === "user" ? "You" : config.name}: ${t.content}`);
      console.log();
    } else {
      console.log(`${HELP}\n`);
    }
    continue; // commands are not sent or logged
  }

  messages.push({ role: "user", content: text });

  stdout.write(`${config.name}: `);
  let reply = "";
  try {
    const stream = await client.chat.completions.create({ model: MODEL, messages, stream: true });
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content ?? "";
      reply += delta;
      stdout.write(delta);
    }
  } catch (err) {
    console.error(`\n[error] ${(err as Error).message}`);
    messages.pop();
    continue;
  }
  stdout.write("\n\n");

  messages.push({ role: "assistant", content: reply });
  logTurn("user", text); // log only turns that got a reply
  logTurn("assistant", reply);
}

rl.close();

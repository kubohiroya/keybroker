import { createBroker, openLedger } from "./server.mjs";
const e = process.env;
process.umask(0o077);
const db = openLedger(e.WS40_LEDGER_PATH || "ws40-event.sqlite");
const server = createBroker({
  db,
  apiKey: e.OPENAI_API_KEY,
  origins: (e.WS40_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  eventLimit: Number(e.WS40_EVENT_LIMIT),
});
server.listen(Number(e.PORT || 8091), "127.0.0.1");
server.once("listening", () =>
  console.log("WS40 image broker listening on loopback"),
);

import { writeFileSync } from "node:fs";
import {
  createBroker,
  issueCodes,
  memoryLedger,
  openSqliteLedger,
} from "./server.mjs";

const e = process.env;
process.umask(0o077);
const mode = e.WS40_STORAGE ?? "memory";
if (mode !== "memory" && mode !== "sqlite") {
  throw Error("WS40_STORAGE must be memory or sqlite");
}
const ledger =
  mode === "sqlite"
    ? await openSqliteLedger(e.WS40_LEDGER_PATH || "ws40-event.sqlite")
    : memoryLedger();
const server = createBroker({
  ledger,
  apiKey: e.OPENAI_API_KEY,
  origins: (e.WS40_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  eventLimit: Number(e.WS40_EVENT_LIMIT),
});
const codes =
  mode === "memory"
    ? issueCodes(ledger, {
        count: Number(e.WS40_CODE_COUNT ?? 24),
        limit: Number(e.WS40_USES_PER_CODE ?? 6),
        hours: Number(e.WS40_VALID_HOURS ?? 4),
      })
    : null;
const codePath = e.WS40_CODES_PATH || "ws40.codes";
server.once("listening", () => {
  if (codes) {
    try {
      writeFileSync(codePath, codes.join("\n") + "\n", {
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      console.error(
        error.code === "EEXIST"
          ? "WS40 codes file already exists. To start a new session, review the remaining budget and specify a fresh WS40_CODES_PATH."
          : "Cannot write the private WS40 codes file.",
      );
      process.exitCode = 1;
      server.close();
      return;
    }
  }
  console.log("WS40 image broker listening on loopback (" + mode + ")");
});
server.listen(Number(e.PORT || 8091), "127.0.0.1");

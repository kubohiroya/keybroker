import { issueCodes, openSqliteLedger } from "./server.mjs";

if (process.env.WS40_STORAGE !== "sqlite") {
  throw Error(
    "In memory mode main.mjs issues the codes on startup. Set WS40_STORAGE=sqlite to issue persistent codes.",
  );
}
const [count, limit, hours] = process.argv.slice(2).map(Number);
process.umask(0o077);
const ledger = await openSqliteLedger(
  process.env.WS40_LEDGER_PATH || "ws40-event.sqlite",
);
try {
  for (const code of issueCodes(ledger, { count, limit, hours }))
    console.log(code);
} finally {
  ledger.close();
}

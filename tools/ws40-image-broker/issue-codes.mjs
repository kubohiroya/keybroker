import { issueCode, openLedger } from "./server.mjs";
const [countString, limitString, hoursString] = process.argv.slice(2);
const count = Number(countString),
  limit = Number(limitString),
  hours = Number(hoursString);
if (
  !Number.isInteger(count) ||
  count < 1 ||
  count > 300 ||
  !Number.isInteger(hours) ||
  hours < 1 ||
  hours > 24
) {
  throw Error(
    "Usage: node issue-codes.mjs COUNT USES_PER_CODE [1–32] VALID_HOURS [1–24]",
  );
}
process.umask(0o077);
const db = openLedger(process.env.WS40_LEDGER_PATH || "ws40-event.sqlite");
for (let i = 0; i < count; i++)
  console.log(issueCode(db, { expires: Date.now() + hours * 3600000, limit }));
db.close();

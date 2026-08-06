import "dotenv/config";
import { getSheetsClient, getSheetId } from "../src/lib/sheets/client";

const REAL = process.env.GOOGLE_PRIVATE_KEY!;
const VARIANTS: [string, string][] = [
  ["as-is (escaped \n)", REAL],
  ["wrapped in double quotes", `"${REAL}"`],
  ["wrapped in single quotes", `'${REAL}'`],
  ["doubly escaped", REAL.replace(/\n/g, "\\n")],
  ["real newlines", REAL.replace(/\n/g, "\n")],
  ["with carriage returns", REAL.replace(/\n/g, "\r\n")],
  ["base64 of PEM", Buffer.from(REAL.replace(/\n/g, "\n"), "utf8").toString("base64")],
];

async function main() {
  for (const [label, value] of VARIANTS) {
    process.env.GOOGLE_PRIVATE_KEY = value;
    try {
      const sheets = getSheetsClient();
      await sheets.spreadsheets.values.get({ spreadsheetId: getSheetId(), range: "Product!A1:A1" });
      console.log(`PASS  ${label}`);
    } catch (e) {
      console.log(`FAIL  ${label} -> ${(e as Error).message.slice(0, 90)}`);
    }
  }
  process.env.GOOGLE_PRIVATE_KEY = REAL;
}
main();

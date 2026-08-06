import { google } from "googleapis";

/**
 * Repairs a PEM private key that has been through a hosting panel.
 *
 * The admin Sync button failed on the server with
 * `error:1E08010C:DECODER routines::unsupported` — OpenSSL 3 refusing to parse
 * the key. The key itself is fine; what reaches the process is not. A PEM
 * survives a .env file, a panel form field and a JSON round trip only if
 * nothing touches its newlines, and something always does:
 *
 *  - the panel stores the value with its surrounding quotes included, so the
 *    text handed to OpenSSL starts with `"` instead of `-----BEGIN`;
 *  - newlines arrive escaped as a literal backslash-n, sometimes doubled by a
 *    second round of escaping;
 *  - Windows-style carriage returns get mixed in;
 *  - the closing newline is dropped, which some OpenSSL builds reject.
 *
 * Each of those produces the same unhelpful DECODER error, so all of them are
 * normalised here rather than relying on whoever pastes the key next.
 */
function normalizePrivateKey(raw: string): string {
  let key = raw.trim();

  // Strip wrapping quotes the panel may have stored as part of the value.
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1);
  }

  // A key that is not PEM at all is assumed base64-encoded, which is a common
  // way to get one through a form that mangles newlines.
  if (!key.includes("-----BEGIN")) {
    try {
      const decoded = Buffer.from(key, "base64").toString("utf8");
      if (decoded.includes("-----BEGIN")) key = decoded;
    } catch {
      // not base64 — fall through and let the error below be the real one
    }
  }

  key = key
    .replace(/\\\\n/g, "\n") // doubly-escaped
    .replace(/\\n/g, "\n") // singly-escaped
    .replace(/\r/g, "")
    .trim();

  // OpenSSL wants the trailing newline after the footer.
  return `${key}\n`;
}

function loadCredentials() {
  // Preferred: two short env vars (more reliable to paste into hosting panels
  // than one ~2800-char blob, which silently failed to save on Hostinger).
  const clientEmail = process.env.GOOGLE_CLIENT_EMAIL;
  const privateKey = process.env.GOOGLE_PRIVATE_KEY;
  if (clientEmail && privateKey) {
    const key = normalizePrivateKey(privateKey);
    if (!key.includes("-----BEGIN")) {
      throw new Error(
        "GOOGLE_PRIVATE_KEY does not look like a PEM key — it should start with -----BEGIN PRIVATE KEY-----",
      );
    }
    return { client_email: clientEmail.trim().replace(/^["']|["']$/g, ""), private_key: key };
  }

  // Fallback: single JSON blob (raw or base64-encoded), kept for local dev / .env use.
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    throw new Error(
      "Google Sheets credentials are not set (need GOOGLE_CLIENT_EMAIL + GOOGLE_PRIVATE_KEY, or GOOGLE_SERVICE_ACCOUNT_JSON)",
    );
  }
  const jsonText = raw.trim().startsWith("{")
    ? raw
    : Buffer.from(raw, "base64").toString("utf8");
  return JSON.parse(jsonText);
}

export function getSheetsClient() {
  const credentials = loadCredentials();
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return google.sheets({ version: "v4", auth });
}

export function getSheetId() {
  const id = process.env.GOOGLE_SHEET_ID;
  if (!id) throw new Error("GOOGLE_SHEET_ID is not set");
  return id;
}

export const PRODUCT_SHEET_TAB = "Product";

// The sheet is owned and edited by the client, so its column layout is not
// ours to assume — it has already differed from what the code expected once
// (the code was written for a 15-column A-O layout while the live sheet was
// 11 columns, which silently mapped Affiliate_Link into imageUrl, "TRUE"
// into affiliateUrl, and read DB_ID from an empty column so every sync
// duplicated all rows instead of updating them).
//
// Columns are therefore resolved by HEADER NAME at sync time (see
// buildColumnMap in sync.ts), not by fixed index. These ranges are
// deliberately wide so added columns are picked up automatically.
export const PRODUCT_SHEET_RANGE = `${PRODUCT_SHEET_TAB}!A2:Z2000`;
export const PRODUCT_SHEET_HEADER_RANGE = `${PRODUCT_SHEET_TAB}!A1:Z1`;

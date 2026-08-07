import { NextResponse } from "next/server";
import { pullProductsFromSheet } from "@/lib/sheets/sync";

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get("authorization");
    
    // Check if the request is authorized via WEBHOOK_SECRET (for Apps Script or a standard Linux cron)
    const validTokens = [
      `Bearer ${process.env.WEBHOOK_SECRET}`
    ].filter(token => token !== "Bearer undefined" && token !== "Bearer ");

    if (!authHeader || !validTokens.includes(authHeader)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Google Sheets is the single source of truth; we exclusively pull from it.
    const result = await pullProductsFromSheet();
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    console.error("[webhooks:sheets-sync]", error);
    const message = error instanceof Error ? error.message : "Sync failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  return POST(request);
}

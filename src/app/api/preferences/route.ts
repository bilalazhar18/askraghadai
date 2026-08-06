import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { sanitizePreferences } from "@/lib/auth/preferences";
import { findUserById, saveUserPreferences } from "@/lib/auth/user-store";

/**
 * Saves what the shopper told the assistant, for a shopper who is already
 * signed in.
 *
 * The signed-out path does not come here — it goes through /api/auth/register,
 * which writes the account and the preferences in one statement so that a
 * shopper who registered in order to keep them cannot end up with an account
 * and nothing saved.
 */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const preferences = sanitizePreferences((body as { preferences?: unknown })?.preferences);
  if (!preferences) {
    return NextResponse.json({ error: "Nothing to save" }, { status: 400 });
  }

  try {
    await saveUserPreferences(session.userId, preferences);
    return NextResponse.json({ ok: true, preferences });
  } catch (error) {
    console.error("[preferences]", error);
    return NextResponse.json({ error: "Could not save preferences" }, { status: 503 });
  }
}

/** What is currently saved, for the account settings screen. */
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ preferences: null });

  try {
    const user = await findUserById(session.userId);
    return NextResponse.json({ preferences: user?.preferences ?? null });
  } catch {
    return NextResponse.json({ preferences: null });
  }
}

"use client";

import { useState } from "react";
import { useAuth } from "@/components/providers/AuthProvider";
import type { ShopperPreferences } from "@/lib/auth/preferences";

/**
 * The closing prompt at the end of a completed set.
 *
 * Shown only after the assistant has actually built something — a bundle of
 * two or more partners — because that is the one moment the offer is worth
 * anything to the shopper: they have a plan in front of them and something to
 * keep. Offering it after a single card, or after a clarifying question, is
 * how a prompt becomes furniture people dismiss without reading.
 *
 * A signed-in shopper saves in one tap. A signed-out one gets two fields, and
 * registering saves the preferences in the same request that creates the
 * account, so it is never possible to end up registered with nothing kept.
 */
export function SavePreferencesPrompt({
  preferences,
  locale,
}: {
  preferences: ShopperPreferences;
  locale: "en" | "ar";
}) {
  const { user, refresh } = useAuth();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const t = (en: string, ar: string) => (locale === "ar" ? ar : en);

  if (dismissed) return null;

  if (state === "saved") {
    return (
      <div className="mt-3 rounded-xl border border-[#c9a962]/50 bg-[#faf6ef] px-4 py-3 text-sm text-[#2c6e55]">
        {t(
          "Saved. Next time you visit, I'll pick up where we left off.",
          "تم الحفظ. في زيارتك القادمة سأكمل من حيث توقفنا.",
        )}
      </div>
    );
  }

  const saveForSignedIn = async () => {
    setState("saving");
    setError(null);
    try {
      const res = await fetch("/api/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferences }),
      });
      if (!res.ok) throw new Error("save failed");
      setState("saved");
    } catch {
      setState("idle");
      setError(t("Couldn't save just now. Please try again.", "تعذّر الحفظ الآن. حاول مرة أخرى."));
    }
  };

  const registerAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("saving");
    setError(null);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, preferences }),
      });
      const data = await res.json();
      if (!res.ok) {
        // The server's message is the useful one here — "email already
        // registered" and "password too short" need different actions from
        // the shopper, and a single generic line would hide which it was.
        throw new Error(data.error ?? "register failed");
      }
      await refresh();
      setState("saved");
    } catch (err) {
      setState("idle");
      setError(err instanceof Error ? err.message : t("Something went wrong.", "حدث خطأ ما."));
    }
  };

  return (
    // Direction follows the prompt's own language, not the page's.
    // The chat container is RTL whenever the interface is Arabic, so English
    // wording inside it was laid out right-to-left and the full stop jumped to
    // the start of the next line — the same defect as the Arabic bullets in
    // Milestone 1, in the other direction.
    <div
      dir={locale === "ar" ? "rtl" : "ltr"}
      className="mt-3 rounded-xl border border-[#d4c4a0]/70 bg-[#faf6ef] px-4 py-3"
    >
      <p className="text-sm text-[#23302b]">
        {t(
          "Want me to remember this? I'll keep what you're shopping for and your budget, so your next visit starts from here.",
          "تحبّ أن أتذكّر هذا؟ سأحتفظ بما تبحث عنه وبميزانيتك، لتبدأ زيارتك القادمة من هنا.",
        )}
      </p>

      {user ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={saveForSignedIn}
            disabled={state === "saving"}
            className="rounded-full bg-gradient-to-b from-[#2c6e55] to-[#1f5240] px-4 py-1.5 text-xs font-medium text-white disabled:opacity-60"
          >
            {state === "saving" ? t("Saving…", "جارٍ الحفظ…") : t("Save my preferences", "احفظ تفضيلاتي")}
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="rounded-full border border-[#d4c4a0] px-4 py-1.5 text-xs text-[#6d7d75]"
          >
            {t("Not now", "ليس الآن")}
          </button>
        </div>
      ) : open ? (
        <form onSubmit={registerAndSave} className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t("Your email", "بريدك الإلكتروني")}
            className="min-w-[190px] flex-1 rounded-full border border-[#d4c4a0] bg-white px-3 py-1.5 text-xs"
            dir="ltr"
          />
          <input
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("Password (8+ characters)", "كلمة المرور (٨ أحرف فأكثر)")}
            className="min-w-[190px] flex-1 rounded-full border border-[#d4c4a0] bg-white px-3 py-1.5 text-xs"
            dir="ltr"
          />
          <button
            type="submit"
            disabled={state === "saving"}
            className="rounded-full bg-gradient-to-b from-[#2c6e55] to-[#1f5240] px-4 py-1.5 text-xs font-medium text-white disabled:opacity-60"
          >
            {state === "saving" ? t("Saving…", "جارٍ الحفظ…") : t("Save & create account", "احفظ وأنشئ الحساب")}
          </button>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-full bg-gradient-to-b from-[#2c6e55] to-[#1f5240] px-4 py-1.5 text-xs font-medium text-white"
          >
            {t("Save my preferences", "احفظ تفضيلاتي")}
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="rounded-full border border-[#d4c4a0] px-4 py-1.5 text-xs text-[#6d7d75]"
          >
            {t("Not now", "ليس الآن")}
          </button>
        </div>
      )}

      {error && <p className="mt-2 text-xs text-[#b4443c]">{error}</p>}
    </div>
  );
}

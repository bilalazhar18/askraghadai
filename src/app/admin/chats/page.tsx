"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useApp } from "@/components/providers/AppProviders";

type ConversationSummary = {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  preview: string;
};

export default function AdminChatsPage() {
  const { messages, locale } = useApp();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [fetching, setFetching] = useState(true);
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    // Quick auth check similar to dashboard
    fetch("/api/admin/products")
      .then((r) => setAllowed(r.ok))
      .catch(() => setAllowed(false));
  }, []);

  useEffect(() => {
    if (allowed !== true) return;
    fetch("/api/admin/chats")
      .then((r) => (r.ok ? r.json() : { conversations: [] }))
      .then((d) => setConversations(d.conversations ?? []))
      .finally(() => setFetching(false));
  }, [allowed]);

  const deleteChat = async (id: string) => {
    if (!confirm(messages.admin?.confirmDelete ?? "Are you sure you want to delete this chat?")) return;
    setConversations((prev) => prev.filter((c) => c.id !== id));
    await fetch(`/api/admin/chats/${id}`, { method: "DELETE" });
  };

  if (allowed === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-[#7a8b82]">
        {messages.admin?.loading || "Loading..."}
      </div>
    );
  }

  if (!allowed) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <p className="text-[#7a8b82]">{messages.admin?.unauthorized || "Unauthorized"}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:px-8">
      <div className="mb-8">
        <h1 className="font-serif text-2xl tracking-wide text-[#2c3e35]">
          {messages.dashboard.conversations}
        </h1>
        <p className="mt-2 text-sm text-[#7a8b82]">
          {messages.admin?.aiChatsDesc || "View and manage AI conversation histories."}
        </p>
      </div>

      <section className="bg-white/60 border border-[#ddd0b8]/50 rounded-2xl p-6 shadow-sm">
        {fetching ? (
          <p className="luxury-muted text-center py-10">{messages.dashboard.loading}</p>
        ) : conversations.length === 0 ? (
          <div className="text-center py-10">
            <p className="luxury-muted">{messages.dashboard.empty}</p>
            <Link href="/chat" className="luxury-btn mt-6 inline-flex">
              {messages.hero.cta}
            </Link>
          </div>
        ) : (
          <ul className="space-y-4">
            {conversations.map((c) => (
              <li
                key={c.id}
                className="rounded-xl border border-[#ddd0b8]/60 bg-white px-5 py-5 transition hover:shadow-md hover:border-[#c9a962]/50"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-base font-semibold text-[#24332c]">{c.title}</p>
                    {c.preview && (
                      <p className="luxury-muted mt-2 line-clamp-2 text-sm leading-relaxed">{c.preview}</p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <span className="inline-block px-2.5 py-1 rounded-md bg-[#f3efe6] text-[#2c6e55] text-xs font-medium border border-[#ddd0b8]/60">
                      {c.messageCount} {messages.dashboard.messages}
                    </span>
                    <p className="mt-2 text-[11px] text-[#7a8b82]">
                      {new Date(c.updatedAt).toLocaleDateString(locale === "ar" ? "ar" : "en-US")}
                    </p>
                    <div className="mt-3 flex gap-3 justify-end items-center">
                      <Link href={`/admin/chats/${c.id}`} className="text-xs font-semibold text-[#2c6e55] hover:text-[#1f5240] transition">
                        {messages.admin?.view ?? "View"}
                      </Link>
                      <button onClick={() => deleteChat(c.id)} className="text-xs font-semibold text-red-500 hover:text-red-700 transition">
                        {messages.admin?.delete ?? "Delete"}
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useApp } from "@/components/providers/AppProviders";

type Stats = {
  users: number;
  products: number;
  messages: number;
  categoryCards: number;
  lastSyncAt: string | null;
};

export default function AdminPage() {
  const { messages, locale } = useApp();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");

  const loadStats = () => {
    fetch("/api/admin/stats")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setStats(d));
  };

  useEffect(() => {
    fetch("/api/admin/products")
      .then((r) => {
        setAllowed(r.ok);
        if (r.ok) loadStats();
      })
      .catch(() => setAllowed(false));
  }, []);

  const syncNow = async () => {
    setSyncing(true);
    setSyncMessage("");
    try {
      const res = await fetch("/api/admin/sheets-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "pull" }),
      });
      const data = await res.json();
      setSyncMessage(res.ok ? messages.admin.syncDone : data.error || messages.admin.syncFailed);
      if (res.ok) loadStats();
    } catch {
      setSyncMessage(messages.admin.syncFailed);
    } finally {
      setSyncing(false);
    }
  };

  if (allowed === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-[#7a8b82]">
        {messages.admin.loading}
      </div>
    );
  }

  if (!allowed) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <p className="text-[#7a8b82]">{messages.admin.unauthorized}</p>
        <Link href="/chat" className="luxury-btn mt-4 inline-flex">
          {messages.nav.chat}
        </Link>
      </div>
    );
  }

  const sections = [
    { href: "/admin/products", title: messages.admin.products, desc: messages.admin.productsDesc },
    { href: "/admin/category-cards", title: messages.admin.categoryCards, desc: messages.admin.categoryCardsDesc },
    { href: "/admin/content", title: messages.admin.content, desc: messages.admin.contentDesc },
    { href: "/admin/knowledge", title: messages.admin.knowledge, desc: messages.admin.knowledgeDesc },
    { href: "/admin/faq", title: messages.admin.faq, desc: messages.admin.faqDesc },
    { href: "/admin/users", title: messages.admin.users, desc: messages.admin.usersDesc },
    { href: "/admin/contact", title: messages.admin.contactInbox, desc: messages.admin.contactInboxDesc },
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 md:px-8">
      <div className="flex flex-wrap items-start justify-between gap-4 bg-white/60 p-6 rounded-2xl border border-[#ddd0b8]/50 shadow-sm">
        <div>
          <h1 className="font-serif text-2xl tracking-wide text-[#2c3e35]">{messages.admin.title}</h1>
          <p className="mt-2 text-sm text-[#7a8b82]">{messages.admin.subtitle}</p>
        </div>
        <div className="text-end">
          <button type="button" onClick={syncNow} disabled={syncing} className="luxury-btn py-2 px-6">
            {syncing ? messages.admin.syncing : messages.admin.syncNow}
          </button>
          {syncMessage && <p className="mt-2 text-xs text-[#2c6e55]">{syncMessage}</p>}
        </div>
      </div>

      {stats && (
        <div className="mt-8">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#7a8b82] mb-4">
            {messages.admin.overview}
          </h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Link href="/admin/users" className="block transition hover:-translate-y-1">
              <StatCard label={messages.admin.statUsers} value={stats.users} />
            </Link>
            <Link href="/admin/products" className="block transition hover:-translate-y-1">
              <StatCard label={messages.admin.statProducts} value={stats.products} />
            </Link>
            <Link href="/admin/contact" className="block transition hover:-translate-y-1">
              <StatCard label={messages.admin.statMessages} value={stats.messages} />
            </Link>
            <Link href="/admin/category-cards" className="block transition hover:-translate-y-1">
              <StatCard label={messages.admin.statCategories} value={stats.categoryCards} />
            </Link>
          </div>
          {stats.lastSyncAt && (
            <p className="mt-4 text-xs text-[#7a8b82]">
              {new Date(stats.lastSyncAt).toLocaleString(locale === "ar" ? "ar" : "en-US")}
            </p>
          )}
        </div>
      )}

      <div className="mt-10">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[#7a8b82] mb-4">
          Quick Links
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sections.map((s) => (
            <Link key={s.href} href={s.href} className="luxury-card block p-6 transition hover:shadow-md hover:border-[#c9a962]/50 group">
              <h2 className="font-semibold text-[#2c3e35] group-hover:text-[#2c6e55] transition-colors">{s.title}</h2>
              <p className="mt-2 text-sm text-[#7a8b82]">{s.desc}</p>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-white/80 border border-[#ddd0b8]/60 rounded-xl p-5 text-center shadow-sm hover:shadow-md transition-shadow">
      <p className="text-3xl font-serif text-[#2c3e35]">{value}</p>
      <p className="mt-2 text-xs font-medium text-[#7a8b82]">{label}</p>
    </div>
  );
}

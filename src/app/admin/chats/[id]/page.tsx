"use client";

import { useEffect, useState, use } from "react";
import Link from "next/link";
import { useApp } from "@/components/providers/AppProviders";
import { MarkdownContent } from "@/lib/markdown/render";

type ChatDetails = {
  id: string;
  title: string;
  createdAt: string;
  user: { name: string | null; email: string };
  messages: { id: string; role: string; content: string; createdAt: string }[];
};

export default function AdminChatView(props: { params: Promise<{ id: string }> }) {
  const params = use(props.params);
  const id = params.id;
  
  const { locale } = useApp();
  const [chat, setChat] = useState<ChatDetails | null>(null);
  const [fetching, setFetching] = useState(true);
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/admin/products")
      .then((r) => setAllowed(r.ok))
      .catch(() => setAllowed(false));
  }, []);

  useEffect(() => {
    if (allowed !== true) return;
    fetch(`/api/admin/chats/${id}`)
      .then((r) => r.ok ? r.json() : null)
      .then((d) => setChat(d))
      .finally(() => setFetching(false));
  }, [allowed, id]);

  if (allowed === null || fetching) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-[#7a8b82]">
        Loading...
      </div>
    );
  }

  if (!allowed || !chat) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <p className="text-[#7a8b82]">Unauthorized or Not Found</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:px-8">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <Link href="/admin/chats" className="text-sm text-[#c9a962] hover:underline mb-2 inline-block">&larr; Back to Chats</Link>
          <h1 className="font-serif text-2xl tracking-wide text-[#2c3e35]">
            {chat.title ?? "Conversation"}
          </h1>
          <p className="mt-2 text-sm text-[#7a8b82]">
            User: {chat.user?.name || "Unknown"} ({chat.user?.email || "Unknown"})
          </p>
        </div>
      </div>

      <div className="space-y-6">
        {chat.messages.map((m) => (
          <div key={m.id} className={`p-4 rounded-xl ${m.role === "user" ? "bg-[#f3efe6] ml-8" : "bg-white border border-[#ddd0b8]/50 mr-8"}`}>
            <p className="text-xs font-semibold text-[#7a8b82] uppercase mb-2">{m.role}</p>
            <MarkdownContent content={m.content} dir={locale === "ar" ? "rtl" : "ltr"} />
          </div>
        ))}
      </div>
    </div>
  );
}

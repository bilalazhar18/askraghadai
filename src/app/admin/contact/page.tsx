"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useApp } from "@/components/providers/AppProviders";

type ContactRow = {
  id: string;
  name: string;
  email: string;
  message: string;
  isRead: boolean;
  createdAt: string;
};

export default function AdminContactInboxPage() {
  const { messages, locale } = useApp();
  const [rows, setRows] = useState<ContactRow[]>([]);
  const [deletingMessage, setDeletingMessage] = useState<ContactRow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  useEffect(() => {
    fetchMessages();
  }, []);

  const fetchMessages = () => {
    fetch("/api/admin/contact-messages")
      .then((r) => r.json())
      .then((d) => setRows(d.messages ?? []))
      .catch(() => setRows([]));
  };

  const handleToggleRead = async (msg: ContactRow) => {
    setTogglingId(msg.id);
    try {
      const res = await fetch(`/api/admin/contact-messages/${msg.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isRead: !msg.isRead }),
      });
      if (res.ok) {
        setRows((prev) =>
          prev.map((r) => (r.id === msg.id ? { ...r, isRead: !r.isRead } : r))
        );
      }
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deletingMessage) return;
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/admin/contact-messages/${deletingMessage.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setDeletingMessage(null);
        fetchMessages();
      }
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <div className="mx-auto max-w-4xl px-4 py-8 md:px-8">
        <div className="mb-6">
          <h1 className="font-serif text-2xl tracking-wide text-[#2c3e35]">{messages.admin.contactInbox}</h1>
          <p className="mt-1 text-sm text-[#7a8b82]">{messages.admin.contactInboxDesc}</p>
        </div>

        {rows.length === 0 ? (
          <p className="mt-8 text-center text-sm text-[#7a8b82]">{messages.admin.noMessages}</p>
        ) : (
          <ul className="space-y-4">
            {rows.map((m) => (
              <li
                key={m.id}
                className={`relative rounded-xl border p-5 transition-all ${
                  m.isRead
                    ? "bg-white/60 border-[#ddd0b8]/50"
                    : "bg-white border-[#c9a962]/60 shadow-sm"
                }`}
              >
                {!m.isRead && (
                  <div className="absolute top-0 right-0 m-4 w-2.5 h-2.5 rounded-full bg-[#c9a962]" title="Unread" />
                )}
                
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="flex-1">
                    <div className="flex flex-wrap items-baseline gap-3">
                      <p className={`text-lg ${m.isRead ? "font-medium text-[#2c3e35]" : "font-bold text-[#1a2520]"}`}>
                        {m.name}
                      </p>
                      <p className="text-xs text-[#7a8b82]">
                        {new Date(m.createdAt).toLocaleString(locale === "ar" ? "ar" : "en-US")}
                      </p>
                    </div>
                    <p className="text-sm font-medium text-[#2c6e55] mt-1" dir="ltr">
                      {m.email}
                    </p>
                    <div className={`mt-4 p-4 rounded-lg bg-[#faf6ef] text-sm leading-relaxed ${m.isRead ? "text-[#7a8b82]" : "text-[#2c3e35]"}`}>
                      {m.message}
                    </div>
                  </div>
                  
                  <div className="flex items-center sm:flex-col gap-2 shrink-0">
                    <button
                      onClick={() => handleToggleRead(m)}
                      disabled={togglingId === m.id}
                      className={`flex-1 sm:flex-none px-4 py-2 rounded-lg text-xs font-medium transition-colors border ${
                        m.isRead
                          ? "border-[#ddd0b8] text-[#7a8b82] hover:bg-white"
                          : "border-[#c9a962] text-[#c9a962] hover:bg-[#c9a962]/10"
                      }`}
                    >
                      {togglingId === m.id ? "..." : (m.isRead ? "Mark Unread" : "Mark Read")}
                    </button>
                    <button
                      onClick={() => setDeletingMessage(m)}
                      className="flex-1 sm:flex-none px-4 py-2 rounded-lg border border-red-200 text-red-500 text-xs font-medium hover:bg-red-50 transition-colors"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Delete Modal */}
      {deletingMessage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-xl font-serif text-red-600 mb-2">Delete Message</h2>
            <p className="text-[#7a8b82] text-sm mb-6">
              Are you sure you want to delete the message from <strong>{deletingMessage.name}</strong>? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeletingMessage(null)}
                className="px-4 py-2 text-sm text-[#7a8b82] hover:text-[#2c3e35]"
                disabled={isDeleting}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting}
                className="px-6 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 transition-colors"
              >
                {isDeleting ? "Deleting..." : "Delete Message"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

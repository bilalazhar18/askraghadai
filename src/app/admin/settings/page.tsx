"use client";

import { useApp } from "@/components/providers/AppProviders";
import { ChangePasswordForm } from "@/components/auth/ChangePasswordForm";

export default function AdminSettingsPage() {
  const { messages } = useApp();

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 md:px-8">
      <div className="mb-8">
        <h1 className="font-serif text-2xl tracking-wide text-[#2c3e35]">
          {messages.admin?.personalSettings || "Personal Settings"}
        </h1>
        <p className="mt-2 text-sm text-[#7a8b82]">
          {messages.admin?.personalSettingsDesc || "Manage your account security and preferences."}
        </p>
      </div>
      
      <div className="luxury-card p-6 sm:p-8">
        <ChangePasswordForm />
      </div>
    </div>
  );
}

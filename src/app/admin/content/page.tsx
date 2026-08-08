"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useApp } from "@/components/providers/AppProviders";
import { getMessagesSync } from "@/lib/i18n/get-messages";
import { DEFAULT_SUPPORT_EMAIL } from "@/lib/settings/constants";

function buildFields() {
  const en = getMessagesSync("en");
  const ar = getMessagesSync("ar");
  return [
    // Homepage
    { key: "hero.title", section: "heroSection", tab: "Homepage", label: "Title / Tagline", defaultEn: en.hero.taglineShort, defaultAr: ar.hero.taglineShort },
    { key: "hero.subtitle", section: "heroSection", tab: "Homepage", label: "Subtitle", defaultEn: en.hero.subtitle, defaultAr: ar.hero.subtitle, multiline: true },
    { key: "hero.domain", section: "heroSection", tab: "Homepage", label: "Domain Tagline", defaultEn: en.hero.domain, defaultAr: ar.hero.domain },
    { key: "hero.searchPlaceholder", section: "heroSection", tab: "Homepage", label: "Search Placeholder", defaultEn: en.hero.searchPlaceholder, defaultAr: ar.hero.searchPlaceholder },
    { key: "hero.searchButton", section: "heroSection", tab: "Homepage", label: "Search Button", defaultEn: en.hero.searchButton, defaultAr: ar.hero.searchButton },
    { key: "cards.title", section: "heroSection", tab: "Homepage", label: "Cards Section Title", defaultEn: en.cards.title, defaultAr: ar.cards.title },
    { key: "cards.subtitle", section: "heroSection", tab: "Homepage", label: "Cards Section Subtitle", defaultEn: en.cards.subtitle, defaultAr: ar.cards.subtitle, multiline: true },
    { key: "faq.title", section: "heroSection", tab: "Homepage", label: "FAQ Section Title", defaultEn: en.faq.title, defaultAr: ar.faq.title },
    { key: "faq.subtitle", section: "heroSection", tab: "Homepage", label: "FAQ Section Subtitle", defaultEn: en.faq.subtitle, defaultAr: ar.faq.subtitle, multiline: true },
    
    // About Us
    { key: "about.title", section: "aboutSection", tab: "About Us", label: "Section Title", defaultEn: en.about.title, defaultAr: ar.about.title },
    { key: "about.subtitle", section: "aboutSection", tab: "About Us", label: "Subtitle", defaultEn: en.about.subtitle, defaultAr: ar.about.subtitle, multiline: true },
    { key: "about.introTitle", section: "aboutSection", tab: "About Us", label: "Intro Title", defaultEn: en.about.introTitle, defaultAr: ar.about.introTitle },
    { key: "about.introBody", section: "aboutSection", tab: "About Us", label: "Intro text", defaultEn: en.about.introBody, defaultAr: ar.about.introBody, multiline: true },
    { key: "about.missionTitle", section: "aboutSection", tab: "About Us", label: "Mission Title", defaultEn: en.about.missionTitle, defaultAr: ar.about.missionTitle },
    { key: "about.missionBody", section: "aboutSection", tab: "About Us", label: "Mission text", defaultEn: en.about.missionBody, defaultAr: ar.about.missionBody, multiline: true },
    
    // Our Vision
    { key: "vision.title", section: "visionSection", tab: "Our Vision", label: "Section Title", defaultEn: en.vision.title, defaultAr: ar.vision.title },
    { key: "vision.subtitle", section: "visionSection", tab: "Our Vision", label: "Subtitle", defaultEn: en.vision.subtitle, defaultAr: ar.vision.subtitle, multiline: true },
    { key: "vision.leadTitle", section: "visionSection", tab: "Our Vision", label: "Block 1 title (Where we are heading)", defaultEn: en.vision.leadTitle, defaultAr: ar.vision.leadTitle },
    { key: "vision.leadBody", section: "visionSection", tab: "Our Vision", label: "Block 1 text (Where we are heading)", defaultEn: en.vision.leadBody, defaultAr: ar.vision.leadBody, multiline: true },
    { key: "vision.futureTitle", section: "visionSection", tab: "Our Vision", label: "Block 2 title (The experience we are building)", defaultEn: en.vision.futureTitle, defaultAr: ar.vision.futureTitle },
    { key: "vision.futureBody", section: "visionSection", tab: "Our Vision", label: "Block 2 text (The experience we are building)", defaultEn: en.vision.futureBody, defaultAr: ar.vision.futureBody, multiline: true },
    { key: "vision.promiseTitle", section: "visionSection", tab: "Our Vision", label: "Block 3 title (Our Promise)", defaultEn: en.vision.promiseTitle, defaultAr: ar.vision.promiseTitle },
    { key: "vision.promiseBody", section: "visionSection", tab: "Our Vision", label: "Block 3 text (Our Promise)", defaultEn: en.vision.promiseBody, defaultAr: ar.vision.promiseBody, multiline: true },
    
    // Contact Us
    { key: "contact.subtitle", section: "contactSection", tab: "Contact Us", label: "Subtitle", defaultEn: en.contact.subtitle, defaultAr: ar.contact.subtitle, multiline: true },
    
    // Legal Pages
    { key: "legal.privacy.title", section: "legalSection", tab: "Legal Pages", label: "Privacy Policy Title", defaultEn: en.legal.privacy.title, defaultAr: ar.legal.privacy.title },
    { key: "legal.privacy.body", section: "legalSection", tab: "Legal Pages", label: "Privacy Policy Body", defaultEn: en.legal.privacy.body, defaultAr: ar.legal.privacy.body, multiline: true },
    { key: "legal.terms.title", section: "legalSection", tab: "Legal Pages", label: "Terms of Service Title", defaultEn: en.legal.terms.title, defaultAr: ar.legal.terms.title },
    { key: "legal.terms.body", section: "legalSection", tab: "Legal Pages", label: "Terms of Service Body", defaultEn: en.legal.terms.body, defaultAr: ar.legal.terms.body, multiline: true },
    { key: "legal.disclaimer.title", section: "legalSection", tab: "Legal Pages", label: "Disclaimer Title", defaultEn: en.legal.disclaimer.title, defaultAr: ar.legal.disclaimer.title },
    { key: "legal.disclaimer.body", section: "legalSection", tab: "Legal Pages", label: "Disclaimer Body", defaultEn: en.legal.disclaimer.body, defaultAr: ar.legal.disclaimer.body, multiline: true },
  ];
}

const TABS = ["Homepage", "About Us", "Our Vision", "Contact Us", "Legal Pages"];

export default function AdminContentPage() {
  const { messages } = useApp();
  const [values, setValues] = useState<Record<string, string>>({});
  const [supportEmail, setSupportEmail] = useState(DEFAULT_SUPPORT_EMAIL);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState(TABS[0]);
  const fields = buildFields();

  useEffect(() => {
    fetch("/api/admin/settings")
      .then((r) => r.json())
      .then((d) => {
        const settings = d.settings ?? {};
        setValues(settings);
        if (settings["support.email"]) setSupportEmail(settings["support.email"]);
      })
      .catch(() => {});
  }, []);

  const set = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }));

  const save = async () => {
    setSaving(true);
    setSaved(false);
    await fetch("/api/admin/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values: { ...values, "support.email": supportEmail } }),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  };

  const currentFields = fields.filter(f => f.tab === activeTab);
  const currentSections = [...new Set(currentFields.map((f) => f.section))];

  return (
    <div className="flex flex-col min-h-screen relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-4 py-8 md:px-8">
        <div className="mb-8">
          <h1 className="font-serif text-2xl tracking-wide text-[#2c3e35]">{messages.admin.content}</h1>
          <p className="mt-1 text-sm text-[#7a8b82]">{messages.admin.contentDesc}</p>
        </div>

        {/* Tabs */}
        <div className="flex overflow-x-auto border-b border-[#ddd0b8] mb-8 hide-scrollbar">
          {TABS.map((tab) => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`whitespace-nowrap px-6 py-3 text-sm font-medium transition-colors border-b-2 ${
                activeTab === tab
                  ? "border-[#2c6e55] text-[#2c6e55]"
                  : "border-transparent text-[#7a8b82] hover:text-[#2c3e35] hover:border-[#ddd0b8]"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="space-y-8">
          {currentSections.map((section) => (
            <section key={section} className="bg-white/60 border border-[#ddd0b8]/50 rounded-2xl shadow-sm p-6 sm:p-8 space-y-6">
              <h2 className="text-lg font-serif text-[#2c3e35] border-b border-[#ddd0b8]/50 pb-2 mb-4">
                {messages.admin[section as keyof typeof messages.admin] || "Legal Pages"}
              </h2>
              {currentFields
                .filter((f) => f.section === section)
                .map((f) => (
                  <div key={f.key} className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-[#7a8b82] mb-1 uppercase tracking-wider">
                        {f.label} ({messages.admin.englishLabel})
                      </label>
                      {f.multiline ? (
                        <textarea
                          className="w-full rounded-lg border border-[#ddd0b8] px-4 py-3 text-sm focus:border-[#c9a962] focus:outline-none min-h-[120px] resize-y"
                          placeholder={f.defaultEn}
                          value={values[`${f.key}.en`] ?? ""}
                          onChange={(e) => set(`${f.key}.en`, e.target.value)}
                          dir="ltr"
                        />
                      ) : (
                        <input
                          className="w-full rounded-lg border border-[#ddd0b8] px-4 py-2 text-sm focus:border-[#c9a962] focus:outline-none"
                          placeholder={f.defaultEn}
                          value={values[`${f.key}.en`] ?? ""}
                          onChange={(e) => set(`${f.key}.en`, e.target.value)}
                          dir="ltr"
                        />
                      )}
                    </div>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-[#7a8b82] mb-1 uppercase tracking-wider">
                        {f.label} ({messages.admin.arabicLabel})
                      </label>
                      {f.multiline ? (
                        <textarea
                          className="w-full rounded-lg border border-[#ddd0b8] px-4 py-3 text-sm focus:border-[#c9a962] focus:outline-none min-h-[120px] resize-y"
                          placeholder={f.defaultAr}
                          value={values[`${f.key}.ar`] ?? ""}
                          onChange={(e) => set(`${f.key}.ar`, e.target.value)}
                          dir="rtl"
                        />
                      ) : (
                        <input
                          className="w-full rounded-lg border border-[#ddd0b8] px-4 py-2 text-sm focus:border-[#c9a962] focus:outline-none"
                          placeholder={f.defaultAr}
                          value={values[`${f.key}.ar`] ?? ""}
                          onChange={(e) => set(`${f.key}.ar`, e.target.value)}
                          dir="rtl"
                        />
                      )}
                    </div>
                  </div>
                ))}
            </section>
          ))}

          {activeTab === "Contact Us" && (
            <section className="bg-white/60 border border-[#ddd0b8]/50 rounded-2xl shadow-sm p-6 sm:p-8 space-y-4">
              <h2 className="text-lg font-serif text-[#2c3e35] border-b border-[#ddd0b8]/50 pb-2 mb-2">
                {messages.admin.contactSection} Settings
              </h2>
              <div>
                <label className="block text-xs font-medium text-[#7a8b82] mb-1 uppercase tracking-wider">
                  {messages.admin.supportEmailLabel}
                </label>
                <input
                  className="w-full max-w-md rounded-lg border border-[#ddd0b8] px-4 py-2 text-sm focus:border-[#c9a962] focus:outline-none"
                  type="email"
                  value={supportEmail}
                  onChange={(e) => setSupportEmail(e.target.value)}
                  dir="ltr"
                />
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Sticky Save Bar */}
      <div className="fixed bottom-0 left-0 right-0 z-40 md:left-64 bg-white/90 backdrop-blur-md border-t border-[#ddd0b8]/60 p-4 shadow-[0_-4px_10px_rgba(0,0,0,0.03)]">
        <div className="mx-auto max-w-5xl flex items-center justify-between px-4 md:px-8">
          <p className="text-sm font-medium text-[#7a8b82]">
            {saved ? <span className="text-[#2c6e55]">✓ {messages.admin.contentSaved}</span> : "Don't forget to save your changes"}
          </p>
          <button 
            type="button" 
            onClick={save} 
            disabled={saving} 
            className="luxury-btn px-8 py-2.5 shadow-sm"
          >
            {saving ? messages.admin.syncing : messages.admin.saveContent}
          </button>
        </div>
      </div>
    </div>
  );
}

"use client";

import { useApp } from "@/components/providers/AppProviders";

export function AboutVisionSection() {
  const { messages, dir } = useApp();

  return (
    <section className="luxury-section bg-[#fdfaf5] px-4">
      <div className="mx-auto max-w-5xl space-y-16">
        
        {/* About Us Block */}
        <div className="space-y-6 md:space-y-8">
          <div className="text-center">
            <h2 className="luxury-heading-section text-3xl md:text-4xl">{messages.about.title}</h2>
            <p className="mx-auto mt-4 max-w-3xl text-lg text-gray-700 md:text-xl font-medium">
              {messages.about.subtitle}
            </p>
          </div>
          
          <div className="grid gap-8 md:grid-cols-2 lg:gap-12 mt-8">
            <div className="luxury-card p-6 shadow-sm hover:shadow-md transition-shadow">
              <h3 className="font-serif text-2xl font-semibold text-[#1f4140] mb-3">{messages.about.introTitle}</h3>
              <p className="text-[#3d4f45] leading-relaxed whitespace-pre-wrap">{messages.about.introBody}</p>
            </div>
            <div className="luxury-card p-6 shadow-sm hover:shadow-md transition-shadow">
              <h3 className="font-serif text-2xl font-semibold text-[#1f4140] mb-3">{messages.about.missionTitle}</h3>
              <p className="text-[#3d4f45] leading-relaxed whitespace-pre-wrap">{messages.about.missionBody}</p>
            </div>
          </div>
        </div>

        {/* Vision Block */}
        <div className="space-y-6 md:space-y-8 pt-8 border-t border-[rgba(201,169,98,0.3)]">
          <div className="text-center">
            <h2 className="luxury-heading-section text-3xl md:text-4xl">{messages.vision.title}</h2>
            <p className="mx-auto mt-4 max-w-3xl text-lg text-gray-700 md:text-xl font-medium">
              {messages.vision.subtitle}
            </p>
          </div>
          
          <div className="grid gap-8 md:grid-cols-3 lg:gap-8 mt-8">
            <div className="luxury-card p-6 shadow-sm hover:shadow-md transition-shadow">
              <h3 className="font-serif text-xl font-semibold text-[#1f4140] mb-3">{messages.vision.leadTitle}</h3>
              <p className="text-[#3d4f45] text-sm leading-relaxed whitespace-pre-wrap">{messages.vision.leadBody}</p>
            </div>
            <div className="luxury-card p-6 shadow-sm hover:shadow-md transition-shadow bg-gradient-to-br from-[#ffffff] to-[#faf6ef]">
              <h3 className="font-serif text-xl font-semibold text-[#c9a962] mb-3">{messages.vision.futureTitle}</h3>
              <p className="text-[#3d4f45] text-sm leading-relaxed whitespace-pre-wrap">{messages.vision.futureBody}</p>
            </div>
            <div className="luxury-card p-6 shadow-sm hover:shadow-md transition-shadow">
              <h3 className="font-serif text-xl font-semibold text-[#1f4140] mb-3">{messages.vision.promiseTitle}</h3>
              <p className="text-[#3d4f45] text-sm leading-relaxed whitespace-pre-wrap">{messages.vision.promiseBody}</p>
            </div>
          </div>
        </div>

      </div>
    </section>
  );
}

import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { LanguageToggle } from "@/components/layout/LanguageToggle";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen bg-[#f3efe6]">
      <AdminSidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <header className="flex h-16 items-center justify-end px-4 border-b border-[#ddd0b8] bg-[#faf6ef] md:px-8">
          <LanguageToggle />
        </header>
        <main className="flex-1 overflow-x-hidden overflow-y-auto bg-[#f3efe6]">
          {children}
        </main>
      </div>
    </div>
  );
}

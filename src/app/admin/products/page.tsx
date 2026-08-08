"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useApp } from "@/components/providers/AppProviders";

type Product = {
  id: string;
  category: string;
  nameEn: string;
  nameAr: string;
  price: number | null;
  currency: string;
  imageUrl: string | null;
  active: boolean;
};

export default function AdminProductsPage() {
  const { messages, locale } = useApp();
  const [products, setProducts] = useState<Product[]>([]);
  const [error, setError] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  const load = () => {
    fetch("/api/admin/products")
      .then((r) => r.json())
      .then((d) => setProducts(d.products ?? []))
      .catch(() => setError(messages.admin.unauthorized));
  };

  useEffect(() => {
    load();
  }, [messages.admin.unauthorized]);

  const handleDeleteAll = async () => {
    if (!confirm(locale === "ar" ? "هل أنت متأكد أنك تريد حذف جميع المنتجات نهائياً؟ هذا الإجراء لا يمكن التراجع عنه." : "Are you sure you want to permanently delete all products? This action cannot be undone.")) return;
    setIsDeleting(true);
    try {
      const res = await fetch("/api/admin/products", { method: "DELETE" });
      if (res.ok) {
        setProducts([]);
      } else {
        setError("Failed to delete products");
      }
    } catch (e) {
      setError("Error deleting products");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <div className="luxury-page mx-auto max-w-4xl px-4 py-10">
        <Link href="/admin" className="text-sm text-[#2c6e55] hover:underline">
          ← {messages.admin.title}
        </Link>
        <h1 className="mt-4 font-serif text-2xl text-[#2c3e35]">{messages.admin.products}</h1>

        <section className="mt-6 luxury-card p-6">
          <h2 className="font-medium text-[#2c3e35]">{messages.admin.sheetSync}</h2>
          <p className="mt-1 text-sm text-[#7a8b82]">
            {locale === "ar" 
              ? "يتم إدارة جميع المنتجات حصرياً من خلال جدول بيانات Google. ستنعكس أي تعديلات تقوم بها هناك تلقائياً بفضل الربط المباشر." 
              : "All products are managed exclusively via the Google Sheet. Any changes made there are automatically synced via webhook."}
          </p>
          {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        </section>

        <div className="mt-8 flex items-center justify-between">
          <p className="text-xs text-[#7a8b82]">
            {locale === "ar"
              ? `${products.filter((p) => p.active).length} منتج ظاهر · ${products.filter((p) => !p.active).length} مخفي`
              : `${products.filter((p) => p.active).length} live · ${products.filter((p) => !p.active).length} hidden`}
          </p>
          <button
            onClick={handleDeleteAll}
            disabled={isDeleting || products.length === 0}
            className="rounded-md bg-red-50 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-100 disabled:opacity-50"
          >
            {isDeleting ? "..." : (locale === "ar" ? "حذف الكل" : "Delete All Products")}
          </button>
        </div>

        <ul className="mt-3 space-y-3">
          {products.map((p) => (
            <li
              key={p.id}
              className={`luxury-card flex items-center justify-between gap-4 p-4 ${
                p.active ? "" : "opacity-60"
              }`}
            >
              <div>
                <p className="flex items-center gap-2 font-medium text-[#2c3e35]">
                  {locale === "ar" ? p.nameAr : p.nameEn}
                  {!p.active && (
                    <span className="shrink-0 rounded-full bg-[#f3ece0] px-2 py-0.5 text-[10px] font-medium text-[#a05a4a]">
                      {locale === "ar" ? "مخفي" : "Hidden"}
                    </span>
                  )}
                </p>
                <p className="text-xs text-[#7a8b82]">
                  {p.category}
                  {p.price != null ? ` · ${p.price} ${p.currency}` : ""}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useApp } from "@/components/providers/AppProviders";

type Product = {
  id: string;
  category: string;
  nameEn: string;
  nameAr: string;
  storeName: string;
  brand: string;
  buyUrl: string;
  active: boolean;
};

export default function AdminProductsPage() {
  const { messages, dir } = useApp();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchProducts();
  }, []);

  async function fetchProducts() {
    try {
      const res = await fetch("/api/admin/products");
      const data = await res.json();
      if (data.products) setProducts(data.products);
    } catch (error) {
      console.error(error);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 md:px-8">
      {/* Header */}
      <div className="mb-8 flex items-center justify-between">
        <div>
          <Link href="/admin" className="text-sm text-[#7a8b82] hover:text-[#2c6e55] mb-2 inline-block">
            {dir === "rtl" ? "← العودة للوحة القيادة" : "← Back to Dashboard"}
          </Link>
          <h1 className="font-serif text-3xl text-[#2c3e35]">{messages.admin.products}</h1>
        </div>
      </div>

      <div className="mb-4 p-4 rounded-xl bg-blue-50 border border-blue-100 text-sm text-blue-800 shadow-sm">
        <strong className="font-medium">Note:</strong> This list is synchronized with your Google Sheet. Products can only be added, edited, or deleted from the Google Sheet directly.
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#ddd0b8] bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#f9f8f6] text-[#7a8b82]">
              <tr>
                <th className="px-6 py-4 font-medium">Product</th>
                <th className="px-6 py-4 font-medium">Category</th>
                <th className="px-6 py-4 font-medium">Store</th>
                <th className="px-6 py-4 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ddd0b8]/50">
              {loading ? (
                <tr>
                  <td colSpan={4} className="px-6 py-8 text-center text-[#7a8b82]">
                    Loading...
                  </td>
                </tr>
              ) : products.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-6 py-8 text-center text-[#7a8b82]">
                    No products found. Add them via Google Sheets.
                  </td>
                </tr>
              ) : (
                products.map((p) => (
                  <tr key={p.id} className="hover:bg-[#fcfbf9] transition-colors">
                    <td className="px-6 py-4">
                      <div className="font-medium text-[#2c3e35]">{dir === "rtl" ? p.nameAr : p.nameEn}</div>
                      <div className="text-xs text-[#7a8b82] mt-0.5">{p.brand}</div>
                    </td>
                    <td className="px-6 py-4">
                      <span className="inline-flex items-center rounded-full bg-[#f3efe6] px-2.5 py-0.5 text-xs font-medium text-[#4f5f56]">
                        {p.category}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-[#4f5f56]">{p.storeName}</td>
                    <td className="px-6 py-4">
                      {p.active ? (
                        <span className="inline-flex items-center rounded-full bg-green-50 px-2 py-1 text-xs font-medium text-green-700 ring-1 ring-inset ring-green-600/20">
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-gray-50 px-2 py-1 text-xs font-medium text-gray-600 ring-1 ring-inset ring-gray-500/10">
                          Inactive
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

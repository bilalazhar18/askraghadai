"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useApp } from "@/components/providers/AppProviders";

type UserRow = {
  id: string;
  name: string | null;
  email: string;
  role: string;
  createdAt: string;
};

export default function AdminUsersPage() {
  const { messages, locale } = useApp();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [searchTerm, setSearchTerm] = useState("");
  
  // Modal state
  const [editingUser, setEditingUser] = useState<UserRow | null>(null);
  const [editForm, setEditForm] = useState({ name: "", role: "" });
  const [isUpdating, setIsUpdating] = useState(false);
  
  const [deletingUser, setDeletingUser] = useState<UserRow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    fetchUsers();
  }, []);

  const fetchUsers = () => {
    fetch("/api/admin/users")
      .then((r) => r.json())
      .then((d) => setUsers(d.users ?? []))
      .catch(() => setUsers([]));
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setIsUpdating(true);
    try {
      const res = await fetch(`/api/admin/users/${editingUser.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editForm),
      });
      if (res.ok) {
        setEditingUser(null);
        fetchUsers();
      }
    } finally {
      setIsUpdating(false);
    }
  };

  const handleDelete = async () => {
    if (!deletingUser) return;
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/admin/users/${deletingUser.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setDeletingUser(null);
        fetchUsers();
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const filteredUsers = users.filter((u) => 
    (u.name && u.name.toLowerCase().includes(searchTerm.toLowerCase())) ||
    u.email.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <>
      <div className="mx-auto max-w-5xl px-4 py-8 md:px-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="font-serif text-2xl tracking-wide text-[#2c3e35]">{messages.admin.users}</h1>
            <p className="mt-1 text-sm text-[#7a8b82]">{messages.admin.usersDesc}</p>
          </div>
          <div className="w-full sm:w-72 relative">
            <input
              type="text"
              placeholder={locale === "ar" ? "ابحث بالاسم أو البريد..." : "Search by name or email..."}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full rounded-lg border border-[#ddd0b8] bg-white px-4 py-2 text-sm text-[#2c3e35] focus:border-[#c9a962] focus:outline-none focus:ring-1 focus:ring-[#c9a962]"
            />
          </div>
        </div>

        {users.length === 0 ? (
          <p className="mt-8 text-sm text-[#7a8b82] text-center">{messages.admin.noUsers}</p>
        ) : (
          <div className="overflow-x-auto bg-white/60 border border-[#ddd0b8]/50 shadow-sm rounded-xl">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="border-b border-[#ddd0b8]/50 bg-[#faf6ef] text-xs uppercase tracking-wider text-[#7a8b82]">
                  <th className="px-5 py-4 text-start font-medium">{messages.admin.userName}</th>
                  <th className="px-5 py-4 text-start font-medium">{messages.admin.userEmail}</th>
                  <th className="px-5 py-4 text-start font-medium">Role</th>
                  <th className="px-5 py-4 text-start font-medium">{messages.admin.userJoined}</th>
                  <th className="px-5 py-4 text-center font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ddd0b8]/30">
                {filteredUsers.length > 0 ? (
                  filteredUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-white/80 transition-colors">
                      <td className="px-5 py-4 text-[#2c3e35] font-medium">{u.name || "—"}</td>
                      <td className="px-5 py-4 text-[#7a8b82]" dir="ltr">{u.email}</td>
                      <td className="px-5 py-4 text-[#7a8b82]">
                        <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-[#f3efe6] text-[#2c6e55]">
                          {u.role}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-[#7a8b82]">
                        {new Date(u.createdAt).toLocaleDateString(locale === "ar" ? "ar" : "en-US")}
                      </td>
                      <td className="px-5 py-4 text-center">
                        <div className="flex items-center justify-center gap-3">
                          <button
                            onClick={() => {
                              setEditingUser(u);
                              setEditForm({ name: u.name || "", role: u.role });
                            }}
                            className="text-[#c9a962] hover:text-[#b0924e] transition-colors"
                            title="Edit"
                          >
                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                            </svg>
                          </button>
                          <button
                            onClick={() => setDeletingUser(u)}
                            className="text-red-400 hover:text-red-600 transition-colors"
                            title="Delete"
                          >
                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-[#7a8b82]">
                      No users found matching "{searchTerm}".
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Edit Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-xl font-serif text-[#2c3e35] mb-4">Edit User</h2>
            <form onSubmit={handleUpdate} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-[#7a8b82] mb-1">Name</label>
                <input
                  type="text"
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full rounded-lg border border-[#ddd0b8] px-4 py-2 focus:border-[#c9a962] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-[#7a8b82] mb-1">Role</label>
                <select
                  value={editForm.role}
                  onChange={(e) => setEditForm({ ...editForm, role: e.target.value })}
                  className="w-full rounded-lg border border-[#ddd0b8] px-4 py-2 focus:border-[#c9a962] focus:outline-none bg-white"
                >
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div className="flex justify-end gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2 text-sm text-[#7a8b82] hover:text-[#2c3e35]"
                  disabled={isUpdating}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdating}
                  className="luxury-btn py-2 px-6"
                >
                  {isUpdating ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Modal */}
      {deletingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-xl font-serif text-red-600 mb-2">Delete User</h2>
            <p className="text-[#7a8b82] text-sm mb-6">
              Are you sure you want to delete <strong>{deletingUser.email}</strong>? This action cannot be undone.
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeletingUser(null)}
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
                {isDeleting ? "Deleting..." : "Delete User"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

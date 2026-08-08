import { prisma } from "@/lib/db/prisma";

let contactMessageSchemaPromise: Promise<void> | null = null;

export function isContactMessageSchemaError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";
  const message = error instanceof Error ? error.message : String(error);

  return (
    code === "P2022" ||
    (message.includes("contactMessage") && message.includes("column")) ||
    (message.includes("ContactMessage") && message.includes("column"))
  );
}

export async function ensureContactMessageSchema(): Promise<void> {
  contactMessageSchemaPromise ??= createOrUpdateContactMessageSchema().catch((error) => {
    contactMessageSchemaPromise = null;
    throw error;
  });

  return contactMessageSchemaPromise;
}

async function createOrUpdateContactMessageSchema(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ContactMessage" (
      "id" TEXT PRIMARY KEY,
      "name" TEXT NOT NULL DEFAULT '',
      "email" TEXT NOT NULL DEFAULT '',
      "message" TEXT NOT NULL DEFAULT '',
      "isRead" BOOLEAN NOT NULL DEFAULT false,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await prisma.$executeRawUnsafe(`ALTER TABLE "ContactMessage" ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ContactMessage" ADD COLUMN IF NOT EXISTS "email" TEXT NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ContactMessage" ADD COLUMN IF NOT EXISTS "message" TEXT NOT NULL DEFAULT ''`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ContactMessage" ADD COLUMN IF NOT EXISTS "isRead" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ContactMessage" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`);
}

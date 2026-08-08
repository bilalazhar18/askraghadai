import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/auth/admin";
import { prisma } from "@/lib/db/prisma";

export async function GET(request: Request, props: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = await props.params;
  const { id } = params;

  try {
    const chat = await prisma.conversation.findUnique({
      where: { id },
      include: {
        messages: {
          orderBy: { createdAt: "asc" },
        },
        user: { select: { email: true, name: true } }
      },
    });

    if (!chat) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(chat);
  } catch (error) {
    return NextResponse.json({ error: "Could not load chat" }, { status: 500 });
  }
}

export async function DELETE(request: Request, props: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = await props.params;
  const { id } = params;

  try {
    await prisma.conversation.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: "Could not delete chat" }, { status: 500 });
  }
}

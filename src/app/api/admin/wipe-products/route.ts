import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const secret = searchParams.get("secret");

    // Protect the route using the webhook secret so random people can't wipe your DB
    if (secret !== process.env.WEBHOOK_SECRET) {
      return NextResponse.json({ error: "Unauthorized. Please provide the correct secret." }, { status: 401 });
    }

    // Delete all products
    const deleted = await prisma.product.deleteMany({});

    return NextResponse.json({
      success: true,
      message: `Successfully deleted all ${deleted.count} products from the database.`,
    });
  } catch (error) {
    console.error("Error wiping products:", error);
    return NextResponse.json({ error: "Failed to wipe products" }, { status: 500 });
  }
}

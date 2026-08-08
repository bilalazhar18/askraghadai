import { NextResponse } from "next/server";
import { COOKIE_NAME } from "@/lib/auth/session";

function getPublicUrl(request: Request, path: string) {
  const headers = request.headers;
  const forwardedHost = headers.get("x-forwarded-host");
  const forwardedProto = headers.get("x-forwarded-proto") ?? "https";
  const host = forwardedHost ?? headers.get("host");

  if (host && !host.startsWith("0.0.0.0") && !host.startsWith("localhost")) {
    return new URL(path, `${forwardedProto}://${host}`);
  }

  const configuredUrl = process.env.NEXT_PUBLIC_SITE_URL ?? process.env.APP_URL;
  if (configuredUrl) return new URL(path, configuredUrl);

  return new URL(path, request.url);
}

function logoutResponse(request: Request) {
  const accept = request.headers.get("accept") ?? "";
  const response = accept.includes("text/html")
    ? NextResponse.redirect(getPublicUrl(request, "/login"), { status: 303 })
    : NextResponse.json({ ok: true });

  response.cookies.set(COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });

  return response;
}

export async function GET(request: Request) {
  return logoutResponse(request);
}

export async function POST(request: Request) {
  return logoutResponse(request);
}

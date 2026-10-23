import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

const SESSION_COOKIE = "sheria_session"

/**
 * Optimistic auth gate only — every protected route handler re-verifies the
 * session against the DB (this proxy can just check cookie presence).
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl
  const hasSession = request.cookies.has(SESSION_COOKIE)

  if (!hasSession && (pathname.startsWith("/chat") || pathname.startsWith("/admin"))) {
    const loginUrl = new URL("/login", request.url)
    if (pathname !== "/chat") loginUrl.searchParams.set("next", pathname + search)
    return NextResponse.redirect(loginUrl)
  }

  if (hasSession && (pathname === "/login" || pathname === "/signup")) {
    return NextResponse.redirect(new URL("/chat", request.url))
  }

  return NextResponse.next()
}

export const config = {
  matcher: ["/chat/:path*", "/admin/:path*", "/login", "/signup"],
}

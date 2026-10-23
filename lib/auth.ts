import { createHash, randomBytes } from "node:crypto"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import bcrypt from "bcryptjs"
import { getSql } from "@/lib/db"

export const SESSION_COOKIE = "sheria_session"
const SESSION_TTL_DAYS = 30

export type SessionUser = {
  id: string
  email: string
  role: "user" | "admin"
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12)
}

export async function verifyPassword(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash)
}

/** Always do *some* bcrypt work even when the user doesn't exist (timing safety). */
const DUMMY_HASH = "$2a$12$C6UzMDM.H6dfI/f/IKcEe.6jImN7EoV1BCbdvXBCr1cNOnoDDpVAm"

export async function checkCredentials(
  email: string,
  password: string,
  passwordHash: string | null,
): Promise<boolean> {
  if (!passwordHash) {
    await bcrypt.compare(password, DUMMY_HASH)
    return false
  }
  return bcrypt.compare(password, passwordHash)
}

/** Creates a DB session row and sets the httpOnly session cookie. */
export async function createSession(userId: string): Promise<void> {
  const sql = getSql()
  const token = randomBytes(32).toString("hex")
  const tokenHash = hashToken(token)
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000)

  await sql`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${userId}, ${tokenHash}, ${expiresAt})
  `

  const store = await cookies()
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  })
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const store = await cookies()
  const token = store.get(SESSION_COOKIE)?.value
  if (!token) return null

  const sql = getSql()
  const rows = await sql`
    SELECT u.id, u.email, u.role
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${hashToken(token)}
      AND s.expires_at > now()
    LIMIT 1
  `
  const row = rows[0]
  if (!row) return null
  return { id: row.id as string, email: row.email as string, role: row.role as "user" | "admin" }
}

export async function destroyCurrentSession(): Promise<void> {
  const store = await cookies()
  const token = store.get(SESSION_COOKIE)?.value
  if (token) {
    const sql = getSql()
    await sql`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}` 
  }
  store.delete(SESSION_COOKIE)
}

/** Server-component guard: redirects to /login when unauthenticated. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser()
  if (!user) redirect("/login")
  return user
}

/** Server-component guard for /admin/*: non-admins get kicked to /chat. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser()
  if (user.role !== "admin") redirect("/chat")
  return user
}

/** Route-handler guards return 401/403 responses instead of redirecting. */
export async function requireUserApi(): Promise<
  { user: SessionUser; error: null } | { user: null; error: Response }
> {
  const user = await getCurrentUser()
  if (!user) {
    return {
      user: null,
      error: Response.json({ error: "Sign in to continue" }, { status: 401 }),
    }
  }
  return { user, error: null }
}

export async function requireAdminApi(): Promise<
  { user: SessionUser; error: null } | { user: null; error: Response }
> {
  const result = await requireUserApi()
  if (result.error) return result
  if (result.user.role !== "admin") {
    return { user: null, error: Response.json({ error: "Admins only" }, { status: 403 }) }
  }
  return result
}

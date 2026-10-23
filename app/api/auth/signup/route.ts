import { getSql } from "@/lib/db"
import { createSession, hashPassword } from "@/lib/auth"
import { signupSchema } from "@/lib/validation"

export async function POST(request: Request) {
  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 })
  }

  const parsed = signupSchema.safeParse(payload)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid signup details" },
      { status: 400 },
    )
  }
  const { email, password } = parsed.data
  const sql = getSql()

  const existing = await sql`
    SELECT id FROM users WHERE email = ${email.toLowerCase()} LIMIT 1
  `
  if (existing.length > 0) {
    return Response.json({ error: "An account with that email already exists" }, { status: 409 })
  }

  const passwordHash = await hashPassword(password)

  try {
    const [user] = await sql`
      INSERT INTO users (email, password_hash, role)
      VALUES (${email.toLowerCase()}, ${passwordHash}, 'user')
      RETURNING id, email, role
    `
    await createSession(user.id as string)

    return Response.json({
      user: { id: user.id, email: user.email, role: user.role },
    })
  } catch (error) {
    console.error("[signup]", error)
    return Response.json({ error: "Could not create your account" }, { status: 500 })
  }
}

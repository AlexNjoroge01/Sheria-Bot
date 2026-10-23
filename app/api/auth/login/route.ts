import { getSql } from "@/lib/db"
import { checkCredentials, createSession } from "@/lib/auth"
import { loginSchema } from "@/lib/validation"

export async function POST(request: Request) {
  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 })
  }

  const parsed = loginSchema.safeParse(payload)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid login details" },
      { status: 400 },
    )
  }
  const { email, password } = parsed.data
  const sql = getSql()

  const rows = await sql`
    SELECT id, email, role, password_hash
    FROM users
    WHERE email = ${email.toLowerCase()}
    LIMIT 1
  `
  const user = rows[0]
  const ok = await checkCredentials(email, password, (user?.password_hash as string) ?? null)
  if (!ok) {
    // Same message for unknown email and wrong password.
    return Response.json({ error: "Wrong email or password" }, { status: 401 })
  }

  await createSession(user!.id as string)
  return Response.json({
    user: { id: user!.id, email: user!.email, role: user!.role },
  })
}

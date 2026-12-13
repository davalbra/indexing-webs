import { cookies } from "next/headers"
import { database } from "./database.ts"
import { settings, unseal } from "./security.ts"

export const sessionName = "indexa_session"
export const oauthName = "indexa_oauth"
export const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: settings()?.origin.startsWith("https://"),
  sameSite: "lax" as const,
  path: "/",
  maxAge,
})

export async function session() {
  const session = unseal<{ subject: string; expires: number }>(
    "session",
    (await cookies()).get(sessionName)?.value,
  )
  if (!session?.subject || session.expires <= Date.now()) return null
  const { rowCount } = await database().query(
    "SELECT 1 FROM google_connection WHERE subject=$1 AND encrypted_token IS NOT NULL",
    [session.subject],
  )
  return rowCount ? session.subject : null
}

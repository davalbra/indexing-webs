import { NextResponse, type NextRequest } from "next/server"
import { GoogleConsole, GoogleError } from "@/server/google"
import { settings, seal, unseal } from "@/server/security"
import { database, saveConnection } from "@/server/database"
import { cookieOptions, oauthName, sessionName } from "@/server/session"

export async function GET(request: NextRequest) {
  const config = settings()
  if (!config) return new Response("Conexión sin configurar.", { status: 503 })
  const redirect = (value: string) => {
    const response = NextResponse.redirect(config.origin + "/?google=" + value, 303)
    response.headers.set("Cache-Control", "no-store")
    response.cookies.delete(oauthName)
    return response
  }
  const state = unseal<{ state: string; verifier: string; expires: number }>(
    "oauth",
    request.cookies.get(oauthName)?.value,
  )
  if (!state || state.expires < Date.now()) return redirect("expired")
  try {
    const { refreshToken, subject } = await new GoogleConsole(config).finish(
      request.nextUrl.searchParams,
      { ...state, redirectUri: config.redirectUri },
      config.owner,
    )
    await saveConnection(database(), subject, refreshToken)
    const response = redirect("ok")
    const ttl = 7 * 24 * 3600
    response.cookies.set(
      sessionName,
      seal("session", { subject, expires: Date.now() + ttl * 1000 }),
      cookieOptions(ttl),
    )
    return response
  } catch (error) {
    if (error instanceof GoogleError) return redirect(error.code === "permission" ? "denied" : "failed")
    return redirect("database")
  }
}

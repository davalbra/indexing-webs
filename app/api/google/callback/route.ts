import { NextResponse, type NextRequest } from "next/server"
import { GoogleConsole, GoogleError } from "@/server/google"
import { settings, seal, unseal } from "@/server/security"
import { database, saveConnection } from "@/server/database"
import { cookieOptions, oauthName, sessionName } from "@/server/session"

export async function GET(request: NextRequest) {
  const config = settings()
  if (!config) return new Response("Conexión sin configurar.", { status: 503 })
  const state = unseal<{ state: string; verifier: string; siteId?: number; expires: number }>(
    "oauth",
    request.cookies.get(oauthName)?.value,
  )
  const redirect = (value: string) => {
    const target = new URL(config.origin)
    target.searchParams.set("google", value)
    if (state?.siteId) target.searchParams.set("site", String(state.siteId))
    const response = NextResponse.redirect(target, 303)
    response.headers.set("Cache-Control", "no-store")
    response.cookies.delete(oauthName)
    return response
  }
  if (!state || state.expires < Date.now()) return redirect("expired")
  const params = request.nextUrl.searchParams
  if (
    params.getAll("state").length === 1 &&
    params.get("state") === state.state &&
    params.get("error") === "access_denied"
  )
    return redirect("cancelled")
  try {
    const { refreshToken, subject } = await new GoogleConsole(config).finish(
      params,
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

import { session } from "@/server/session"
import { settings } from "@/server/security"
import { database, listPages, summary } from "@/server/database"
import { Dashboard } from "@/components/dashboard"
import { Setup } from "@/components/setup"
import { calendarDay, initialQuery, total } from "@/shared/model"

export const dynamic = "force-dynamic"

export default async function Page({ searchParams }: { searchParams: Promise<{ site?: string }> }) {
  const configured = !!settings()
  if (!configured || !(await session())) return <Setup configured={configured} />
  const id = Number((await searchParams).site)
  const db = database()
  const initial = await summary(db, Number.isSafeInteger(id) ? id : undefined)
  const pages =
    initial.site && total(initial.counts) ? await listPages(db, initial.site.id, initialQuery) : undefined
  return <Dashboard initial={initial} initialPages={pages} today={calendarDay(new Date())} />
}

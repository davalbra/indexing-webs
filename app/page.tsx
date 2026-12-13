import { session } from "@/server/session"
import { settings } from "@/server/security"
import { database, summary } from "@/server/database"
import { Dashboard } from "@/components/dashboard"
import { Setup } from "@/components/setup"
import { calendarDay } from "@/shared/model"

export const dynamic = "force-dynamic"

export default async function Page() {
  const configured = !!settings()
  if (!configured || !(await session())) return <Setup configured={configured} />
  return <Dashboard initial={await summary(database())} today={calendarDay(new Date())} />
}

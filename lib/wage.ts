import { prisma } from '@/lib/db'

/** Lohnhistorie je MA, aufsteigend nach Gültig-ab. Tage als "yyyy-MM-dd" (Europe/Berlin). */
export type WageHistoryMap = Map<string, { validFrom: string; hourlyRate: number }[]>

export async function loadWageHistory(): Promise<WageHistoryMap> {
  const rows = await prisma.wageHistory.findMany({ orderBy: { validFrom: 'asc' } })
  const map: WageHistoryMap = new Map()
  for (const r of rows) {
    const list = map.get(r.userId) ?? []
    list.push({ validFrom: r.validFrom, hourlyRate: r.hourlyRate })
    map.set(r.userId, list)
  }
  return map
}

/** Stundenlohn, der am Tag `day` galt. Vor dem ersten Eintrag gilt der erste; ohne Historie `fallback`. */
export function rateAt(history: WageHistoryMap, userId: string, day: string, fallback: number): number {
  const list = history.get(userId)
  if (!list || list.length === 0) return fallback
  let rate = list[0].hourlyRate
  for (const e of list) {
    if (e.validFrom <= day) rate = e.hourlyRate
    else break
  }
  return rate
}

/** Trägt einen Lohnsatz ein (gleicher Tag = überschreiben) und zieht User.hourlyRate auf den neuesten Satz nach. */
export async function recordWage(userId: string, hourlyRate: number, validFrom: string, note?: string | null) {
  await prisma.wageHistory.upsert({
    where: { userId_validFrom: { userId, validFrom } },
    create: { userId, validFrom, hourlyRate, note: note || null },
    update: { hourlyRate, note: note || null },
  })
  await syncUserRate(userId)
}

/** User.hourlyRate = Satz des Eintrags mit dem spätesten Gültig-ab (Anzeige-/Fallback-Wert). */
export async function syncUserRate(userId: string) {
  const latest = await prisma.wageHistory.findFirst({ where: { userId }, orderBy: { validFrom: 'desc' } })
  if (latest) await prisma.user.update({ where: { id: userId }, data: { hourlyRate: latest.hourlyRate } })
}

/**
 * Stundenlohn im Formular geändert: ab heute neuer Satz. Hat der MA noch keine Historie,
 * wird zuerst der bisherige Satz als Startwert festgehalten – sonst würde der neue Satz rückwirkend gelten.
 */
export async function recordWageChange(userId: string, previousRate: number, newRate: number) {
  if (newRate <= 0 || newRate === previousRate) return
  if (previousRate > 0 && (await prisma.wageHistory.count({ where: { userId } })) === 0) {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { startDate: true } })
    const start = (u?.startDate ?? new Date('2025-01-01')).toISOString().slice(0, 10)
    await prisma.wageHistory.create({ data: { userId, validFrom: start, hourlyRate: previousRate, note: 'Bisheriger Lohn' } })
  }
  await recordWage(userId, newRate, new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date()))
}

import { loadWageHistory, rateAt } from '@/lib/wage'
import { format, startOfWeek, endOfWeek, startOfMonth, endOfMonth, addMonths, setDate, startOfDay, endOfDay, parseISO, getISOWeek, getMonth, getYear } from 'date-fns'
import { de } from 'date-fns/locale'
import { prisma } from '@/lib/db'
import { calcLaborCost, getTrafficLight } from '@/lib/calculations'
import { shiftDurationHours } from '@/lib/timeUtils'
import { formatBerlin, computeDaysUserHours, daysInRangeInclusive, type DayUserHours } from '@/lib/dayHours'
import CostsFilter from '@/components/admin/CostsFilter'
import BudgetProgress from '@/components/admin/BudgetProgress'
import { budgetLocationIds, budgetScopeLabel } from '@/lib/budgetScope'

type Props = {
  searchParams: Promise<{ from?: string; to?: string; period?: string; locationId?: string; alle?: string }>
}

export default async function CostsPage({ searchParams }: Props) {
  const sp = await searchParams
  const period = sp.period || 'month'
  const includeLeft = sp.alle === '1'
  const now = new Date()

  let from: Date, to: Date
  let budgetLabelDate: Date = now
  if (period === 'week') {
    from = startOfWeek(now, { weekStartsOn: 1 })
    to = endOfWeek(now, { weekStartsOn: 1 })
    budgetLabelDate = from
  } else if (period === 'nextmonth') {
    const next = addMonths(now, 1)
    from = startOfMonth(next)
    to = endOfMonth(next)
    budgetLabelDate = next
  } else if (period === 'billing') {
    // Abrechnungszeitraum: 21. des Vormonats bis 20. des (Melde-)Monats
    const day = now.getDate()
    const endMonth = day <= 20 ? now : addMonths(now, 1)
    from = startOfDay(setDate(addMonths(endMonth, -1), 21))
    to = endOfDay(setDate(endMonth, 20))
    budgetLabelDate = endMonth
  } else if (period === 'custom' && sp.from && sp.to) {
    from = parseISO(sp.from)
    to = parseISO(sp.to)
    budgetLabelDate = from
  } else {
    from = startOfMonth(now)
    to = endOfMonth(now)
    budgetLabelDate = now
  }

  const showBudget = period === 'week' || period === 'month' || period === 'nextmonth' || period === 'billing'
  const budgetPeriod: 'WEEKLY' | 'MONTHLY' = period === 'week' ? 'WEEKLY' : 'MONTHLY'
  const budgetYear = getYear(budgetLabelDate)
  const budgetWeekOrMonth = period === 'week' ? getISOWeek(from) : getMonth(budgetLabelDate) + 1

  const days = daysInRangeInclusive(formatBerlin(from, 'yyyy-MM-dd'), formatBerlin(to, 'yyyy-MM-dd'))

  const [actualUserHours, shifts, users, locations, budget, budgetUserHours] = await Promise.all([
    computeDaysUserHours(days, sp.locationId || undefined),
    prisma.shift.findMany({
      where: {
        date: { gte: from, lte: to },
        status: { not: 'CANCELLED' },
        userId: { not: null },
        ...(sp.locationId ? { locationId: sp.locationId } : {}),
      },
      select: { userId: true, date: true, startTime: true, endTime: true, locationId: true },
    }),
    // Alle MA laden – auch ausgeschiedene haben im Zeitraum Kosten verursacht.
    // Ob sie in der Tabelle erscheinen, entscheidet der Schalter (includeLeft);
    // das Budget zählt sie immer mit.
    prisma.user.findMany({ orderBy: { name: 'asc' } }),
    prisma.location.findMany({ orderBy: { sortOrder: 'asc' } }),
    showBudget
      ? prisma.budget.findUnique({
          where: {
            period_year_weekOrMonth: {
              period: budgetPeriod,
              year: budgetYear,
              weekOrMonth: budgetWeekOrMonth,
            },
          },
        })
      : Promise.resolve(null),
    // Budget zählt unabhängig vom Standort-Filter nur Nicht-Event-Standorte
    // (lib/budgetScope.ts) – gleiche Zahl wie der Balken im Dienstplan.
    showBudget
      ? prisma.location
          .findMany({ select: { id: true, name: true } })
          .then((locs) => computeDaysUserHours(days, budgetLocationIds(locs)))
      : Promise.resolve({} as DayUserHours),
  ])

  type UserStats = {
    name: string
    left: boolean
    plannedHours: number
    plannedCost: number
    hours: number
    cost: number
    light: 'green' | 'yellow' | 'red'
  }
  const byUser: Record<string, UserStats> = {}
  for (const user of users) {
    const left = !!user.endDate && user.endDate < now
    byUser[user.id] = { name: user.name, left, plannedHours: 0, plannedCost: 0, hours: 0, cost: 0, light: 'green' }
  }
  const rateById = new Map(users.map((u) => [u.id, { rate: u.hourlyRate, overhead: u.overheadPercent }]))
  const wageHistory = await loadWageHistory()
  const rateOn = (userId: string, day: string, fallback: number) => rateAt(wageHistory, userId, day, fallback)
  // Ist-Stunden aus derselben kanonischen Quelle wie Dienstplan/Freigabe/Export
  // (lib/dayHours.ts) – Stempel + Fallback für unbestempelte beendete Schichten,
  // Pausenabzüge bereits eingerechnet. Sonst laufen die Zahlen zwischen den
  // Seiten auseinander.
  for (const [day, dayHours] of Object.entries(actualUserHours)) {
    for (const [userId, hours] of Object.entries(dayHours)) {
      const rates = rateById.get(userId)
      if (!byUser[userId] || !rates) continue
      byUser[userId].hours += hours
      byUser[userId].cost += calcLaborCost(hours, rateOn(userId, day, rates.rate), rates.overhead)
    }
  }
  for (const s of shifts) {
    if (!s.userId || !byUser[s.userId]) continue
    const h = shiftDurationHours(s.startTime, s.endTime)
    const r = rateById.get(s.userId)
    byUser[s.userId].plannedHours += h
    if (r) byUser[s.userId].plannedCost += calcLaborCost(h, rateOn(s.userId, s.date.toISOString().slice(0, 10), r.rate), r.overhead)
  }
  for (const [id, stats] of Object.entries(byUser)) {
    const user = users.find((u) => u.id === id)
    // Ampel auf Basis der höheren Belastung (Plan oder Ist) – beim Planen zählt der Plan.
    stats.light = getTrafficLight(Math.max(stats.plannedHours, stats.hours), user?.maxHoursMonth)
  }

  // Ausgeschiedene nur mit Schalter – und dann nur, wenn sie im Zeitraum
  // überhaupt Stunden hatten (sonst Liste voller Nullzeilen).
  const allStats = Object.values(byUser)
  const hasActivity = (u: UserStats) => u.plannedHours > 0 || u.hours > 0
  const rows = allStats.filter((u) => !u.left || (includeLeft && hasActivity(u)))
  const hiddenLeft = includeLeft ? [] : allStats.filter((u) => u.left && hasActivity(u))
  const hiddenLeftCost = hiddenLeft.reduce((s, u) => s + u.cost, 0)

  const totalPlannedHours = rows.reduce((s, u) => s + u.plannedHours, 0)
  const totalPlannedCost = rows.reduce((s, u) => s + u.plannedCost, 0)
  const totalHours = rows.reduce((s, u) => s + u.hours, 0)
  const totalCost = rows.reduce((s, u) => s + u.cost, 0)
  // Budget-Werte: nur Standorte ohne Event (Plan-Schichten des Zeitraums laden wir
  // ohne Filter nach, falls oben auf einen Standort gefiltert ist).
  const budgetLocIds = new Set(budgetLocationIds(locations))
  const budgetScope = budgetScopeLabel(locations)
  let budgetHours = 0
  let budgetCost = 0
  for (const [day, dayHours] of Object.entries(budgetUserHours)) {
    for (const [userId, hours] of Object.entries(dayHours)) {
      const r = rateById.get(userId)
      if (!r || !byUser[userId]) continue
      budgetHours += hours
      budgetCost += calcLaborCost(hours, rateOn(userId, day, r.rate), r.overhead)
    }
  }
  const budgetPlanShifts = !showBudget
    ? []
    : sp.locationId
      ? await prisma.shift.findMany({
          where: { date: { gte: from, lte: to }, status: { not: 'CANCELLED' }, userId: { not: null } },
          select: { userId: true, date: true, startTime: true, endTime: true, locationId: true },
        })
      : shifts
  let budgetPlannedHours = 0
  let budgetPlannedCost = 0
  for (const s of budgetPlanShifts) {
    if (!s.userId || !byUser[s.userId] || !budgetLocIds.has(s.locationId)) continue
    const h = shiftDurationHours(s.startTime, s.endTime)
    const r = rateById.get(s.userId)
    budgetPlannedHours += h
    if (r) budgetPlannedCost += calcLaborCost(h, rateOn(s.userId, s.date.toISOString().slice(0, 10), r.rate), r.overhead)
  }
  const lightDot = { green: 'bg-green-500', yellow: 'bg-yellow-500', red: 'bg-red-500' }

  return (
    <div className="p-6">
      <h1 className="text-xl font-semibold text-gray-900 mb-6">Lohnkosten</h1>

      <CostsFilter
        locations={locations.map((l) => ({ id: l.id, name: l.name }))}
        defaults={{
          period,
          from: sp.from || format(from, 'yyyy-MM-dd'),
          to: sp.to || format(to, 'yyyy-MM-dd'),
          locationId: sp.locationId || '',
          includeLeft,
        }}
      />

      <p className="text-sm text-gray-500 mb-4">
        {format(from, 'd. MMM', { locale: de })} – {format(to, 'd. MMM yyyy', { locale: de })}
        {hiddenLeft.length > 0 && (
          <span className="text-amber-700">
            {' · '}
            {hiddenLeft.length} ausgeschiedene{hiddenLeft.length === 1 ? 'r' : ''} MA mit{' '}
            {hiddenLeftCost.toFixed(2)} € Ist-Kosten nicht enthalten
          </span>
        )}
      </p>

      {showBudget && (
        <BudgetProgress
          budget={budget}
          actualHours={budgetHours}
          actualEuros={budgetCost}
          plannedHours={budgetPlannedHours}
          plannedEuros={budgetPlannedCost}
          scopeLabel={budgetScope}
          period={budgetPeriod}
          year={budgetYear}
          weekOrMonth={budgetWeekOrMonth}
        />
      )}

      <div className="grid grid-cols-2 gap-4 mb-6">
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
          <div className="text-xs text-gray-500 mb-1">Stunden</div>
          <div className="flex items-baseline gap-4">
            <div>
              <div className="text-2xl font-semibold text-gray-900">{totalPlannedHours.toFixed(1)}h</div>
              <div className="text-xs text-gray-400">geplant</div>
            </div>
            <div className="text-gray-300">/</div>
            <div>
              <div className="text-2xl font-semibold text-gray-900">{totalHours.toFixed(1)}h</div>
              <div className="text-xs text-gray-400">Ist</div>
            </div>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
          <div className="text-xs text-gray-500 mb-1">Lohnkosten</div>
          <div className="flex items-baseline gap-4">
            <div>
              <div className="text-2xl font-semibold text-gray-900">{totalPlannedCost.toFixed(2)} €</div>
              <div className="text-xs text-gray-400">geplant</div>
            </div>
            <div className="text-gray-300">/</div>
            <div>
              <div className="text-2xl font-semibold text-gray-900">{totalCost.toFixed(2)} €</div>
              <div className="text-xs text-gray-400">Ist</div>
            </div>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <table className="w-full">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="text-left text-xs font-medium text-gray-500 px-4 py-3">Mitarbeiter</th>
              <th className="text-right text-xs font-medium text-gray-500 px-4 py-3">Plan-Std</th>
              <th className="text-right text-xs font-medium text-gray-500 px-4 py-3">Ist-Std</th>
              <th className="text-right text-xs font-medium text-gray-500 px-4 py-3">Plan-Kosten</th>
              <th className="text-right text-xs font-medium text-gray-500 px-4 py-3">Ist-Kosten</th>
              <th className="text-center text-xs font-medium text-gray-500 px-4 py-3">Ampel</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.map((u) => (
              <tr key={u.name} className="hover:bg-gray-50/50">
                <td className="px-4 py-3 text-sm font-medium text-gray-900">
                  {u.name}
                  {u.left && (
                    <span className="ml-2 inline-block rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
                      ausgeschieden
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-sm text-gray-700 text-right">{u.plannedHours.toFixed(2)}h</td>
                <td className="px-4 py-3 text-sm text-gray-700 text-right">{u.hours.toFixed(2)}h</td>
                <td className="px-4 py-3 text-sm text-gray-700 text-right">{u.plannedCost.toFixed(2)} €</td>
                <td className="px-4 py-3 text-sm font-medium text-gray-900 text-right">{u.cost.toFixed(2)} €</td>
                <td className="px-4 py-3 text-center">
                  <span
                    className={`inline-block w-2.5 h-2.5 rounded-full ${lightDot[u.light]}`}
                    title={u.light === 'green' ? 'Im grünen Bereich' : u.light === 'yellow' ? 'Nahe dem Limit' : 'Limit überschritten'}
                  />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-gray-200 bg-gray-50">
            <tr>
              <td className="px-4 py-3 text-sm font-semibold text-gray-900">Gesamt</td>
              <td className="px-4 py-3 text-sm font-semibold text-gray-900 text-right">{totalPlannedHours.toFixed(2)}h</td>
              <td className="px-4 py-3 text-sm font-semibold text-gray-900 text-right">{totalHours.toFixed(2)}h</td>
              <td className="px-4 py-3 text-sm font-semibold text-gray-900 text-right">{totalPlannedCost.toFixed(2)} €</td>
              <td className="px-4 py-3 text-sm font-semibold text-gray-900 text-right">{totalCost.toFixed(2)} €</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}

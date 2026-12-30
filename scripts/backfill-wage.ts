import 'dotenv/config'
import { PrismaClient } from '../app/generated/prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) })
async function main() {
  const users = await db.user.findMany({ where: { role: 'EMPLOYEE', hourlyRate: { gt: 0 } } })
  const now = new Date()
  for (const u of users) {
    if ((await db.wageHistory.count({ where: { userId: u.id } })) > 0) continue
    const start = (u.startDate ?? new Date('2025-01-01')).toISOString().slice(0, 10)
    await db.wageHistory.create({ data: { userId: u.id, validFrom: start, hourlyRate: u.hourlyRate, note: 'Bisheriger Lohn' } })
    const left = !!u.endDate && u.endDate < now
    if (u.hourlyRate === 14 && !left) {
      await db.wageHistory.create({ data: { userId: u.id, validFrom: '2027-01-01', hourlyRate: 14.6, note: 'Mindestlohn 2027' } })
      await db.user.update({ where: { id: u.id }, data: { hourlyRate: 14.6 } })
      console.log('→ 14,60 ab 01.01.2027:', u.name)
    } else console.log('Start-Eintrag:', u.name, u.hourlyRate)
  }
}
main().then(() => process.exit()).catch((e) => { console.error(e); process.exit(1) })

'use server'

import { revalidatePath } from 'next/cache'
import { prisma } from '@/lib/db'
import { getSession } from '@/app/actions/auth'
import { isAdmin } from '@/lib/session'
import { recordWage, syncUserRate } from '@/lib/wage'

export async function addWageEntry(userId: string, formData: FormData): Promise<{ error?: string }> {
  const session = await getSession()
  if (!session || !isAdmin(session.role)) return { error: 'Keine Berechtigung' }
  const validFrom = String(formData.get('validFrom') ?? '')
  const rate = parseFloat(String(formData.get('hourlyRate') ?? '').replace(',', '.'))
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validFrom)) return { error: 'Bitte ein Datum angeben' }
  if (!(rate > 0)) return { error: 'Bitte einen Stundenlohn angeben' }
  await recordWage(userId, rate, validFrom, String(formData.get('note') ?? '').trim())
  revalidatePath(`/admin/employees/${userId}`)
  return {}
}

export async function deleteWageEntry(id: string): Promise<{ error?: string }> {
  const session = await getSession()
  if (!session || !isAdmin(session.role)) return { error: 'Keine Berechtigung' }
  const e = await prisma.wageHistory.findUnique({ where: { id } })
  if (!e) return {}
  const count = await prisma.wageHistory.count({ where: { userId: e.userId } })
  if (count <= 1) return { error: 'Der letzte Eintrag kann nicht gelöscht werden' }
  await prisma.wageHistory.delete({ where: { id } })
  await syncUserRate(e.userId)
  revalidatePath(`/admin/employees/${e.userId}`)
  return {}
}

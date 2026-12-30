'use client'

import { useState, useTransition } from 'react'
import { addWageEntry, deleteWageEntry } from '@/app/actions/wage'

export type WageEntry = { id: string; validFrom: string; hourlyRate: number; note: string | null }

const fmtDate = (d: string) => d.split('-').reverse().join('.')
const fmtRate = (n: number) => `${n.toFixed(2).replace('.', ',')} €`

export default function WageHistoryCard({ userId, entries, today }: { userId: string; entries: WageEntry[]; today: string }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const sorted = [...entries].sort((a, b) => b.validFrom.localeCompare(a.validFrom))
  // aktuell gültig = neuester Eintrag mit validFrom <= heute
  const currentId = sorted.find((e) => e.validFrom <= today)?.id

  function run(fn: () => Promise<{ error?: string }>) {
    setError('')
    start(async () => {
      const res = await fn()
      if (res.error) setError(res.error)
      else setOpen(false)
    })
  }

  return (
    <section className="mb-6 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-gray-900">Lohnhistorie</h2>
        <button onClick={() => setOpen((o) => !o)} className="min-h-11 px-3 text-sm font-medium text-indigo-600 hover:text-indigo-800">
          {open ? 'Abbrechen' : '+ Lohnänderung'}
        </button>
      </div>

      {open && (
        <form
          action={(fd) => run(() => addWageEntry(userId, fd))}
          className="mt-2 mb-4 grid gap-2 sm:grid-cols-[auto_auto_1fr_auto] items-end"
        >
          <label className="text-xs text-gray-600">Gültig ab
            <input type="date" name="validFrom" required className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          </label>
          <label className="text-xs text-gray-600">Stundenlohn (€)
            <input type="number" name="hourlyRate" step="0.01" min="0" required className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          </label>
          <label className="text-xs text-gray-600">Notiz (z. B. Mindestlohn, Beförderung)
            <input type="text" name="note" className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          </label>
          <button disabled={pending} className="min-h-11 rounded-lg bg-gray-900 px-4 text-sm font-medium text-white disabled:opacity-50">
            Speichern
          </button>
        </form>
      )}
      {error && <p className="mt-1 text-sm text-red-600">{error}</p>}

      <ul className="mt-2 divide-y divide-gray-100">
        {sorted.map((e) => (
          <li key={e.id} className="flex items-center gap-3 py-2 text-sm">
            <span className="w-24 shrink-0 text-gray-500">{fmtDate(e.validFrom)}</span>
            <span className="font-medium text-gray-900">{fmtRate(e.hourlyRate)}</span>
            {e.id === currentId && <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-700">aktuell</span>}
            {e.validFrom > today && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-700">geplant</span>}
            <span className="min-w-0 flex-1 truncate text-gray-500">{e.note}</span>
            {sorted.length > 1 && (
              <button
                disabled={pending}
                onClick={() => confirm('Eintrag löschen?') && run(() => deleteWageEntry(e.id))}
                className="min-h-11 px-2 text-gray-400 hover:text-red-600"
                aria-label="Eintrag löschen"
              >
                ×
              </button>
            )}
          </li>
        ))}
        {sorted.length === 0 && <li className="py-2 text-sm text-gray-500">Noch kein Eintrag – bei der nächsten Lohnänderung wird die Historie angelegt.</li>}
      </ul>
    </section>
  )
}

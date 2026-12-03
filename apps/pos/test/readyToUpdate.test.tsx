import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

/**
 * "Ready to update?" in the app: core's checks, plus whether this machine has a
 * recent backup, and the card on Settings, Help that asks on a button.
 */

const backups: { date: string; kind: 'daily' | 'safety' }[] = []
vi.mock('../src/core/backup', () => ({
  describeBackups: async () => backups.map((b) => ({ name: `shop-${b.date}-1000.zip`, size: 1, time: '10:00', format: 'zip', ...b })),
}))
vi.mock('@shopos/core', async (real) => ({
  ...(await real<typeof import('@shopos/core')>()),
  readyToUpdate: async () => ({
    ready: true, at: '2026-12-04T10:00:00Z',
    items: [{ key: 'database', level: 'ok', says: 'The database is sound.' }, { key: 'sync', level: 'stop', says: 'Not caught up with Back counter.' }],
  }),
}))
vi.mock('../src/core/CoreProvider', () => ({ useCore: () => ({ db: {} }) }))

const { appReadiness, readinessBrief } = await import('../src/core/readiness')
const { ReadyToUpdateCard } = await import('../src/pages/settings/ReadyToUpdateCard')

const NOW = new Date('2026-12-04T12:00:00')
afterEach(() => { backups.length = 0; cleanup() })

describe('the backup check', () => {
  it('is happy with one from today or yesterday', async () => {
    backups.push({ date: '2026-12-03', kind: 'daily' })
    const r = await appReadiness({} as never, NOW)
    expect(r.items.find((i) => i.key === 'backup')).toEqual({ key: 'backup', level: 'ok', says: 'A backup was taken yesterday.' })
  })

  it('warns when the newest is older, or there is none, and ignores the copies an update keeps', async () => {
    backups.push({ date: '2026-11-20', kind: 'daily' }, { date: '2026-12-04', kind: 'safety' })
    expect((await appReadiness({} as never, NOW)).items.find((i) => i.key === 'backup')?.says)
      .toBe('The newest backup is from 2026-11-20. Take one in Settings, Backups first.')
    backups.length = 0
    expect((await appReadiness({} as never, NOW)).items.find((i) => i.key === 'backup')?.level).toBe('warn')
  })

  it('counts a stop from core, so the till is not ready, and the brief names it', async () => {
    backups.push({ date: '2026-12-04', kind: 'daily' })
    const r = await appReadiness({} as never, NOW)
    expect(r.ready).toBe(false)
    expect(readinessBrief(r)).toEqual({ ready: false, stops: ['sync'], warns: [], at: '2026-12-04T10:00:00Z' })
  })
})

describe('the card', () => {
  it('asks nothing until Check now, then says what stops', async () => {
    backups.push({ date: '2026-12-04', kind: 'daily' })
    render(<ReadyToUpdateCard />)
    expect(screen.getByText('Ready to update?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
    await waitFor(() => expect(screen.getByText('Not ready to update: 1 to sort out first')).toBeTruthy())
    expect(screen.getByText('Not caught up with Back counter.')).toBeTruthy()
  })
})

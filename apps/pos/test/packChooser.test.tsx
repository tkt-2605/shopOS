import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { FEATURES_OFF } from '@shopos/core'
import { resetModalStack } from '../src/core/modalStack'

/**
 * "What kind of shop" on Settings, Features: a pack sets the switches as that
 * kind of shop usually has them, after saying which will move, and only those.
 */

const core = vi.hoisted(() => ({ features: {} as Record<string, boolean>, set: [] as [string, boolean][] }))
vi.mock('../src/core/CoreProvider', () => ({
  useCore: () => ({
    features: core.features,
    setFeatureFlag: async (key: string, on: boolean) => { core.set.push([key, on]); core.features = { ...core.features, [key]: on } },
  }),
}))

const { PackChooser } = await import('../src/pages/settings/PackChooser')

afterEach(() => { cleanup(); resetModalStack(); core.set = [] })

describe('the pack chooser', () => {
  it('says a new shop is Simple', () => {
    core.features = { ...FEATURES_OFF }
    render(<PackChooser />)
    expect(screen.getByText('What kind of shop: Simple')).toBeTruthy()
  })

  it('says what Pharmacy will switch on before it does, and switches only those', async () => {
    core.features = { ...FEATURES_OFF }
    render(<PackChooser />)
    fireEvent.click(screen.getByRole('button', { name: 'Pharmacy' }))
    const question = await screen.findByText(/^Set this shop up as Pharmacy\?/)
    expect(question.textContent).toContain('Batch numbers and expiry dates')
    expect(core.set).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Yes, go ahead' }))
    await waitFor(() => expect(core.set.map(([k]) => k).sort()).toEqual(['batchExpiry', 'uniqueBarcode', 'uniquePhone', 'unitPrices']))
    expect(core.set.every(([, on]) => on)).toBe(true)
  })

  it('changes nothing when the person says no', async () => {
    core.features = { ...FEATURES_OFF }
    render(<PackChooser />)
    fireEvent.click(screen.getByRole('button', { name: 'Wholesale' }))
    await screen.findByText(/^Set this shop up as Wholesale\?/)
    fireEvent.click(screen.getByRole('button', { name: 'No, leave it' }))
    await waitFor(() => expect(screen.queryByText(/^Set this shop up as/)).toBeNull())
    expect(core.set).toEqual([])
  })

  it('calls a shop with one switch changed by hand Custom', () => {
    core.features = { ...FEATURES_OFF, batchExpiry: true }
    render(<PackChooser />)
    expect(screen.getByText('What kind of shop: Custom')).toBeTruthy()
  })
})

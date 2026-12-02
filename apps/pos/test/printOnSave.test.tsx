import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

/**
 * A till that does not print every bill.
 *
 * Some counters have no printer, and some shops hand most customers no paper.
 * For them a receipt that prints itself is a roll of paper in the bin, so each
 * computer can turn printing on save off and print from the Bill complete
 * window instead. This holds the setting, the window and the switch together;
 * `counterFlow.test.tsx` holds the counter to it end to end.
 */

const machine = new Map<string, string>()
const printed: string[] = []

vi.mock('../src/core/device', () => ({
  deviceSetting: (key: string) => machine.get(key) ?? null,
  setDeviceSetting: async (key: string, value: string | null) => {
    if (value === null || value === '') machine.delete(key)
    else machine.set(key, value)
    return true
  },
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => (cmd === 'list_printers' ? ['Counter thermal'] : null),
}))
vi.mock('../src/core/print', async (real) => ({
  ...(await real<typeof import('../src/core/print')>()),
  printBill: async (_db: unknown, billId: string) => { printed.push(billId); return { ok: true } },
}))
vi.mock('../src/core/CoreProvider', () => ({ useCore: () => ({ db: {} }) }))

const { printsOnSave, setPrintsOnSave, PRINT_ON_SAVE } = await import('../src/core/print')
const { DoneDialog } = await import('../src/pages/billing/DoneDialog')
const { PrinterSection } = await import('../src/pages/settings/DeviceSections')

const bill = { billId: 'bill-1', docNo: 'C1-0042', total: 34000, points: 0 }

function done() {
  return render(
    <DoneDialog done={bill} printMsg={null} onPrintMsg={() => {}} onSheet={() => {}} onNewBill={() => {}} onClose={() => {}} />,
  )
}

beforeEach(() => { machine.clear(); printed.length = 0 })
afterEach(() => { cleanup() })

describe('the print-on-save setting', () => {
  it('is on for a till that has never been asked, as every till was before', () => {
    expect(printsOnSave()).toBe(true)
  })

  it('is kept by this computer as off, and forgotten again when turned back on', async () => {
    await setPrintsOnSave(false)
    expect(machine.get(PRINT_ON_SAVE)).toBe('off')
    expect(printsOnSave()).toBe(false)

    await setPrintsOnSave(true)
    expect(machine.has(PRINT_ON_SAVE)).toBe(false)
    expect(printsOnSave()).toBe(true)
  })
})

describe('the Bill complete window', () => {
  it('offers to print again when the receipt already went to the printer', () => {
    done()
    expect(screen.getByRole('button', { name: /^Print again/ })).toBeTruthy()
    expect(screen.queryByText(/Saved without printing/)).toBeNull()
  })

  it('says the bill was not printed, and prints it once when Print bill is pressed', async () => {
    machine.set(PRINT_ON_SAVE, 'off')
    done()
    expect(screen.getByText(/Saved without printing/)).toBeTruthy()
    expect(printed).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: /^Print bill/ }))
    await waitFor(() => expect(printed).toEqual(['bill-1']))
  })
})

describe('the switch on the Printer settings', () => {
  it('starts on, and turning it off makes the next bill wait for the button', async () => {
    render(<PrinterSection />)
    const sw = screen.getByLabelText(/Print each bill as soon as it is paid/) as HTMLInputElement
    expect(sw.checked).toBe(true)

    fireEvent.click(sw)
    await waitFor(() => expect(machine.get(PRINT_ON_SAVE)).toBe('off'))
    expect(sw.checked).toBe(false)
    cleanup()

    done()
    expect(screen.getByRole('button', { name: /^Print bill/ })).toBeTruthy()
  })
})

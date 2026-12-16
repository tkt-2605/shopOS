import { MAX_TABS } from '../../core/useBillTabs'
import { useShortcuts } from '../../core/useShortcuts'

/**
 * The counter's keys, so a bill can be taken without the mouse:
 *
 *   scan → F2 customer → F12 payment → Enter cash, F6 UPI, F7 Card/NEFT,
 *   F8 credit, F9 split → P print, Enter new bill
 *
 * F4, from anywhere, is back to the scan box; so is Enter in a quantity box,
 * and a scan made there goes on the bill (`ui/qtyBox.ts`).
 *
 * The keys inside the payment sheet and the Bill complete window belong to
 * those dialogs (`Modal`'s `keys`). The ones here are the page's, and every one
 * stands down while a dialog is open -- the payment sheet used to be reachable
 * with F12 from inside the customer picker, and Ctrl+W would cancel the bill
 * behind whatever was on screen. Only bound keys are advertised on screen.
 */
export function useBillingKeys({ pay, pickCustomer, newTab, closeTab, selectTab, focusScan }: {
  /** Opens the payment sheet, if the bill can be paid for now. */
  pay: () => void
  pickCustomer: () => void
  newTab: () => void
  closeTab: () => void
  /** The nth open bill, counting from zero. */
  selectTab: (index: number) => void
  focusScan: () => void
}): void {
  useShortcuts([
    // Allowed while typing: the cashier is usually in the scan or quantity box
    // when the customer is named or is ready to pay.
    { key: 'F2', whileTyping: true, run: pickCustomer },
    { key: 'F12', whileTyping: true, run: pay },
    // From a quantity or rate box, where `/` would be typed: 17 Dec.
    { key: 'F4', whileTyping: true, run: focusScan },
    { key: 't', ctrl: true, whileTyping: true, run: newTab },
    { key: 'w', ctrl: true, whileTyping: true, run: closeTab },
    ...Array.from({ length: MAX_TABS }, (_, i) => ({
      key: String(i + 1), ctrl: true, whileTyping: true, run: () => selectTab(i),
    })),
    // Not while typing: a cashier searching for "Tuf 1/2" is not asking to jump
    // back to the scan box.
    { key: '/', run: focusScan },
  ])
}

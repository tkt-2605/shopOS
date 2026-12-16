/*
 * What changed in each version, in the words of the people who use it.
 *
 * Shown once on each till after it updates (`ui/WhatsNew.tsx`), never after a
 * fresh install. `tools/release.ts check` refuses to tag a version that has no
 * entry here, so a release cannot go out without saying what it does.
 *
 * Written for a shopkeeper: what they will notice and what to do differently,
 * not what the code does. Three to six points; the first is the one that
 * matters most.
 */

export interface ReleaseNote {
  /** One line: the headline of this release. */
  title: string
  points: string[]
}

export const RELEASE_NOTES: Record<string, ReleaseNote> = {
  '0.9.6': {
    title: 'Scan the next packet straight from a quantity box',
    points: [
      'Coming from 0.8.4 or earlier: update every till the same day, the main till first. Until all of them run 0.9, a till that has updated and one that has not do not sync with each other. Each goes on billing, and they catch up once both are updated. Tills on 0.9.0 keep syncing with this version.',
      'Billing, Stock In, quotations and orders: after typing a quantity, just scan the next packet. It goes on, the quantity you typed stays, and the cursor is back in the scan box. No clicking.',
      'Enter after typing a quantity takes you back to the scan box.',
      'F4 jumps to the scan box from anywhere, even from inside a quantity or rate box.',
    ],
  },
  '0.9.5': {
    title: 'Packs at two prices are billed and shown at their own price',
    points: [
      'Coming from 0.8.4 or earlier: update every till the same day, the main till first. Until all of them run 0.9, a till that has updated and one that has not do not sync with each other. Each goes on billing, and they catch up once both are updated. Tills on 0.9.0 keep syncing with this version.',
      'An item on the shelf at two prices (138 pens at ₹10 and 50 at ₹12): a bill line that asks for more than its price holds now says so, with a Split by price button, and the bill cannot be paid until it is split. Before, all of them could go at the lower price.',
      'Items and the item page show every price and how many are at each. On the item’s Stock tab, under Prices on the shelf, you can change what a price sells at, or move packs to another price, for example packs found printed at a new MRP. A write-off in Stock In asks which price the packs came from.',
      'A barcode scanned into a quantity box no longer stops Billing with “This screen could not be drawn”. The quantity stays as it was.',
      'Scanning works in more places: the stock count jumps to the item and back for the next scan, a price list asks which item when a code is on two, and Stock In’s past entries and an online order’s Add an item find an item by any of its barcodes.',
      'Two counters working apart now agree once they sync: refunds onto a customer’s account no longer share a credit note number, and an advance spent on the same bill at both comes out the same on every till.',
    ],
  },
  '0.9.2': {
    title: 'Import straight from Excel, with Tamil names kept',
    points: [
      'Coming from 0.8.4 or earlier: update every till the same day, the main till first. Until all of them run 0.9, a till that has updated and one that has not do not sync with each other. Each goes on billing, and they catch up once both are updated. Tills on 0.9.0 keep syncing with this version.',
      'Import from Excel or CSV: pick your Excel file (.xlsx) itself for items, customers, suppliers and special prices. Tamil names come in as written. A CSV that Excel has already turned into "????" is refused, with what to do instead.',
      'Save as PDF on a statement or a report now shows Tamil names, not question marks.',
      'Labels: Novajet 40L sheets (39 × 35 mm) and a label printer roll two across (47 × 32 mm; set the printer’s paper to 97 × 32 mm). Novajet 65L labels now sit where the maker’s sheet puts them. Print a test sheet first.',
      'Get help: Download AnyDesk opens its page, four steps say what to press, and Send on WhatsApp sends support your AnyDesk number with your support code.',
      'Also new in 0.9: Tamil names print on the receipt printer; Cheque and Bank transfer have their own buttons when taking payment; if ShopOS is stuck in the background, starting it again offers to end the stuck copy.',
    ],
  },
  '0.9.1': {
    title: 'Two more label sizes, and help from support over AnyDesk',
    points: [
      'Coming from 0.8.4 or earlier: update every till the same day, the main till first. Until all of them run 0.9, a till that has updated and one that has not do not sync with each other. Each goes on billing, and they catch up once both are updated. Tills on 0.9.0 keep syncing with this version.',
      'Labels: Novajet 40L sheets (39 × 35 mm) and a label printer roll two across (47 × 32 mm; set the printer’s paper to 97 × 32 mm). Novajet 65L labels now sit where the maker’s sheet puts them. Print a test sheet first.',
      'Get help: Download AnyDesk opens its page, four steps say what to press, and Send on WhatsApp sends support your AnyDesk number with your support code.',
      'Also new in 0.9: Tamil names print on the receipt printer; Cheque and Bank transfer have their own buttons when taking payment; Reports, Ledger picks whose ledger from one list, with Walk-in for bills that name no customer.',
      'If ShopOS is stuck in the background and will not open, starting it again offers to end the stuck copy.',
    ],
  },
  '0.9.0': {
    title: 'Tamil on the receipt printer, cheque and bank transfer at the counter',
    points: [
      'Update every till the same day, the main till first. Until all of them run 0.9.0, a till that has updated and one that has not do not sync with each other. Each goes on billing, and they catch up once both are updated.',
      'Item and customer names in Tamil now print on the receipt printer, on bills and statements, instead of ?????.',
      'Taking payment: Cheque and Bank transfer have their own buttons, and Card/NEFT is now Card. Both count under UPI and bank transfers in the books.',
      'Price labels with a barcode from the Items page. Novajet 65 sheets have their own choice, and “Line up with your sheet” moves the labels to fit your paper: print a test sheet first.',
      'Reports, Ledger: pick whose ledger from one list. Walk-in shows the bills that name no customer, and a customer shows their statement.',
      'If ShopOS is stuck in the background and will not open, starting it again offers to end the stuck copy.',
    ],
  },
  '0.8.5': {
    title: 'No more false “edit dropped” warnings between counters',
    points: [
      'Several counters: a counter that takes cash between syncs no longer shows “an edit is being dropped” on the Problems page for its own drawer. Nothing was ever lost; the warning was wrong.',
      'Update the main till first: the fix works once the main runs this version.',
      'On the main till, Sync, Catch up now: it now says the other tills come to it every 15 seconds, instead of “Nothing to sync with yet”.',
      'Tills on 0.8.4, 0.8.3, 0.8.2, 0.8.1, 0.8.0 and 0.7.0 keep syncing with this version while you update them one by one.',
    ],
  },
  '0.8.4': {
    title: 'Bill from the keyboard, and print only when asked',
    points: [
      'Billing without the mouse: F2 chooses the customer and F12 takes payment. On the payment screen Enter is cash, F6 UPI, F7 Card/NEFT, F8 credit and F9 split. When the bill is done, P prints it and Enter starts the next one. Each button shows its key.',
      'Settings, Printer: switch off “Print each bill as soon as it is paid” and bills are saved without printing. Press P or Print bill when the customer wants a receipt. Each counter chooses for itself.',
      'Items: a barcode scanned into the search box opens that item straight away, and typing in the box is quick again.',
      'A till started a second time at sign-in no longer flashes an empty window before closing.',
      'Tills on 0.8.3, 0.8.2, 0.8.1, 0.8.0 and 0.7.0 keep syncing with this version while you update them one by one.',
    ],
  },
  '0.8.3': {
    title: 'Card/NEFT on the payment screen',
    points: [
      'Taking payment: the Card button now reads Card/NEFT, so a bank transfer has an obvious place to be recorded. Split payment says the same. Nothing about how payments are saved or counted has changed.',
      'Editing a bill paid partly with loyalty points no longer gives the customer back points they had already spent.',
      'Several counters: when one counter cancels another counter’s bill while that counter keeps selling, both drawers now agree once they sync. Before, each kept only its own entries.',
      'If two counters cancel or edit the same bill while they cannot reach each other, the Problems page now says the money was handed back twice, and by how much.',
      'A bill that has not fully reached a counter from the others cannot be cancelled or edited there until it has: the counter says to sync first.',
      'Tills on 0.8.2, 0.8.1, 0.8.0 and 0.7.0 keep syncing with this version while you update them one by one.',
    ],
  },
  '0.8.2': {
    title: 'Edit a bill, and a safe copy of your backup with ShopOS support',
    points: [
      'Bills, open a bill, Edit bill (administrators only): it opens at the counter with the same items, prices, customer, notes and date, and anything can be changed, the date too. The old bill stays as it is until the corrected one is paid; then it is cancelled and the new one, with its own number, takes its place. Money already paid on it is set against the new bill.',
      'Each day’s backup is emailed, locked, to ShopOS support, so the shop’s books can be given back if this computer is lost. Settings, Backups: switch it off there if you do not want it.',
      'Names with ½, curly quotes or odd symbols, from a spreadsheet or typed, are saved as plain text (1/2), so the receipt printer prints them. Spreadsheets saved from Excel are read correctly.',
      'Pages such as Items, Pricing and Stock use the full width of a large screen. The History page no longer shows empty rows beside each change.',
      'Fixed: a cancelled cash payment or refund now comes off the drawer’s count; the statement after a return on a part-credit bill; write-offs larger than what is owed; one item on two lines selling past the stock limit; and the till starting twice at sign-in.',
      'Tills on 0.8.1, 0.8.0 and 0.7.0 keep syncing with this version while you update them one by one.',
    ],
  },
  '0.8.1': {
    title: 'Ticked bills on one long bill, or all their invoices in one print',
    points: [
      'Credit, a customer: tick their bills and press Print as one bill. Every item on those bills comes out on one long bill with one total. It is only for reference: no payment is taken, nothing is saved and no stock moves.',
      'Print all invoices opens the print window on each ticked bill’s own invoice, a bill to a page; choose Save as PDF there to keep a file. A window counts them while they are got ready, and Cancel stops it.',
      'A long footer on a PDF statement or report now wraps onto the next line instead of running into the page number.',
      'Tills on 0.8.0 and 0.7.0 keep syncing with this version while you update them one by one.',
    ],
  },
  '0.8.0': {
    title: 'Remove several items at once, and imports that understand boxes, loose pieces and costs',
    points: [
      'Items, Select: tick several items and press Remove. Items never sold, bought or counted are deleted and their barcodes are free again; items with bills or stock are taken out of use instead, and the screen says which before anything happens. Ticking a family ticks all its variants.',
      'Out-of-use items are no longer mixed in with the rest: choose Out of use beside the group to see them.',
      'Importing a file: a box and the loose pieces of the same item are told apart by the unit column, so loose pencils come in next to their boxes instead of being refused. An import never changes the unit an item is counted in.',
      'A cost in the file is now saved as the item\'s cost, for new and existing items. A price below cost is shown with the cost beside it, and the owner can tick to import it anyway.',
      'A variant of a family priced as one now gets the family\'s quantity breaks and special rates.',
      'Tills on 0.7.0 keep syncing with this version while you update them one by one.',
    ],
  },
  '0.7.0': {
    title: 'Split a payment, correct a document, and sell one item in several variants',
    points: [
      'Take payment, Split: part cash, part UPI, card or credit. Type the first part; the next box fills with what is left. On a return, what the bill still owes on credit comes off their khata first, and only the rest is handed back.',
      'A purchase, quotation or order can be corrected: Edit makes a corrected copy with a new number and cancels the old one. A purchase can be saved as a draft and finished later.',
      'An item opens as a page with tabs. Variants (an XO pen in blue, black and red) live on its Variants tab, can share one barcode and follow the item\'s price; a scan of that barcode asks which one.',
      'Cancelling a cash return now puts the money back in the drawer\'s expected cash, so the evening count matches.',
      'Reports and the day-end count are faster on a shop with many bills.',
      'Tills on 0.6.0 keep syncing with this version while you update them one by one.',
    ],
  },
  '0.6.0': {
    title: 'A credit limit of ₹0 now means no credit, and online orders grow up',
    points: [
      'A customer with a credit limit of ₹0 now gets no credit. Customers who were on ₹0 before were moved to No limit, so nobody is refused who was allowed yesterday. New customers start with no credit until you give them a limit or No limit.',
      'Online orders: send a changed order or a quotation back to the customer, see how much of each item other accepted orders already owe, and stop a customer ordering online or sign them out on every phone.',
      'Settings, Online orders says on a new main till what it is missing: the Cloudflare key, or photos that were added on another till.',
      'Ready for a bad day no longer counts a backup folder on this computer\'s own disk. Choose a pen drive, another disk, or a Drive or OneDrive folder.',
      'The shop email password is now kept locked to this computer. Nothing to do; it goes on working.',
      'Update every till in the shop to this version. Tills on 0.5.0 stop syncing with it until they are updated too.',
    ],
  },
  '0.5.0': {
    title: 'Online orders: customers order from their phone and collect at the counter',
    points: [
      'Settings, Online orders: turn it on, tick the categories to list, and give the storefront address and Google client id. Only the main till answers customers.',
      'Orders, Online: each new order shows what the customer saw, today\'s price and what is on the shelf. Accept makes it a sales order. Bill it at any counter when they come.',
      'Mark an order Packing or Ready, and use WhatsApp to tell the customer. Tick Phone checked with customer the first time you meet them.',
      'Items can have a photo for the storefront. Add it on the main till, under the item.',
      'Nothing changes at the counter if online orders stay off.',
    ],
  },
  '0.4.7': {
    title: 'Rename the unit an item is counted in',
    points: [
      'Editing an item now shows its Unit, with a Rename button beside it. Rename changes only the word, for example piece to pcs. Stock, prices and the books stay exactly as they were.',
      'The item\'s price list prices, quantity breaks and customers\' own prices move to the new word. Old bills keep the word they were written with.',
      'A held bill, an old quotation or an old price file that still says the old word goes on working.',
      'What an item is counted in cannot change. To sell it by the box as well, add the box under Units it also sells in.',
      'Update every till to this version before renaming any unit.',
    ],
  },
  '0.4.6': {
    title: 'One normal price per item, a plainer Special Prices, and box prices with their own MRP',
    points: [
      'An item has one normal price: its selling rate. If an item also had an older "price on the shop\'s list", Inventory asks you once which one to keep. Keeping the shop list price changes nothing for customers.',
      'Special Prices has two tabs. Price lists: pick a list, see who is on it, and add or change its items in place. One customer: as before. Export to CSV and Import from CSV move price lists and quantity breaks in and out of Excel.',
      'Box prices and MRP, in Settings, Features: a box can have the MRP printed on it and its own price, on the item\'s units. Off, a box is priced as its pieces, and box prices already saved are kept but not charged until it is turned back on.',
      'A box line on the bill now prints the box\'s MRP, not one piece\'s, so the customer\'s saving shows.',
      'Start without them now stays started on the main till. An export already open in Excel is saved beside it as (2) instead of failing.',
      'Update every till in the shop to this version. Tills on 0.4.5 stop syncing with it until they are updated too.',
    ],
  },
  '0.4.5': {
    title: 'Receive a purchase order as it actually came, and a signature on the A4 invoice',
    points: [
      'Receive into stock on a purchase order now opens Stock In with the order filled in. Change each quantity to what came, add batch, expiry, MRP and the supplier\'s bill number, and post. The order is marked off by what came, and the rest stays open.',
      'One item can come in two batches: add it again. An item the order did not ask for can go on the same bill.',
      'When the supplier is not sending the rest, open the order and press Close short. Give a reason; nothing is added to stock.',
      'Upload your signature in Settings, Shop, beside the logo. It prints on the Authorised signatory line of the A4 invoice on every till.',
      'Update every till in the shop to this version. Tills on 0.4.4 stop syncing with it until they are updated too.',
    ],
  },
  '0.4.4': {
    title: 'Quotation rates you can see, and the round off on every bill',
    points: [
      'On a quotation or sales order, a blank rate now shows, in light grey, the price it will be filled with: the customer\'s own price or price list, or the shelf rate. Type over it to quote something else.',
      'The Roughly total on a quotation uses those same prices.',
      'A bill opened from Bills now shows its Round off line, as the receipt does. Rounding is set in Settings, Tax & billing.',
    ],
  },
  '0.4.3': {
    title: 'Quicker HSN and GST, and prices typed with or without GST',
    points: [
      'Adding an item, type its name and the HSN and GST of items you already have with that name are offered: a new brand of scissors offers your other scissors. One click fills both.',
      'Type an HSN code and GST fills in at the rate your other items with that code carry. You can still change it.',
      'Selling rate and Cost price on an item each have an Excl. GST / Incl. GST switch, and the line under each box shows the same price the other way.',
    ],
  },
  '0.4.2': {
    title: 'Edit draft quotations, see every Stock In, and safer main till changes',
    points: [
      'A draft quotation, sales order or purchase order now has Edit: change it and press Save draft. It keeps its number until you issue it.',
      'Stock In has a Past entries tab: every purchase, opening stock, adjustment and wastage, with filters for dates, kind, supplier and a search box. Click one to see its lines.',
      'Changing which till is the main no longer leaves both tills waiting for each other, and a customer is never emailed the same invoice twice after the main changes.',
      'Other tills now lists each till by its counter name, and the line under a bill says when the main till will email it, or that the shop has no main till yet.',
      'A wrong Gmail app password now says so, with where to make a new one, instead of a connection error.',
      'A Stock In saved with no cost is no longer reported as missing from the books.',
    ],
  },
  '0.4.1': {
    title: 'The MRP on every line of the bill',
    points: [
      'The bill now has an MRP column beside the rate: the printed price for the unit being sold, or the batch\'s when you chose one.',
      'A rate above the MRP shows in red, so it can be fixed before the bill is paid.',
    ],
  },
  '0.4.0': {
    title: 'Cost prices, and nothing sold below cost by mistake',
    points: [
      'Nothing can be sold, or priced, below what it cost. A bill, an item\'s rate, a price list rate or a delivery\'s selling price under cost is stopped and says which item and by how much. The owner can go ahead anyway, and it is recorded.',
      'The bill discount can now be a percentage: switch between ₹ and % beside it. The totals warn while you type if the discount takes an item below cost.',
      'An item has a cost price, set when you add it, and Inventory shows each item\'s latest cost beside its rate. Stock In and purchase orders start each cost at the last price paid. An item with no GST is now one tick, No GST.',
      'Type a cost before GST or with GST: the Excl. GST / Incl. GST switch above the cost shows the same cost the other way, and the till remembers which you use.',
      'New in Settings, Features: One item per barcode. On, a barcode another item has is refused. Codes already on two items are listed there, with a button to take each off the item that should not have it.',
      'Reports to support now go by the shop\'s email instead of Telegram.',
    ],
  },
  '0.3.2': {
    title: 'Bills emailed to your customers, and simpler report settings',
    points: [
      'Tick "Email every bill to this customer" on a customer, and the main till emails them each bill as the A4 invoice in a PDF. The bill shows whether it went.',
      'The shop\'s email is now set up once, under Settings, Shop details, with a button that sends a test so you know it works.',
      'Send reports no longer asks for a bot token, a chat id or a mail server. It shows where reports go, has a send button for each, and lists anything still waiting and why.',
      'The "Short by" warnings that stayed on the tills after a sync are gone.',
    ],
  },
  '0.3.1': {
    title: 'Bills emailed to the customers you choose',
    points: [
      'Tick "Email every bill to this customer" on a customer, and the main till emails them each bill as the A4 invoice in a PDF.',
      'A bill shows whether it was emailed, and if it could not be, says why and has a Try again button.',
      'The "Short by" warnings that stayed on the tills after a sync are gone; they were counting a till\'s own changes coming back to it.',
      'A customer file with an email that is not one plain address is refused on that row, like a wrong GSTIN.',
    ],
  },
  '0.3.0': {
    title: 'One main till, and help when something goes wrong',
    points: [
      'One till is now the main till, and the other counters sync through it. Keep the main till switched on while the shop is open.',
      'A counter can change which counter it bills on only while the main till is on, so two tills can never give out the same bill number.',
      'When a till opens, it catches up with the main till first, and shows a short wait while it does.',
      'If something is done twice on two counters, such as a bill paid twice, Needs Attention now has a button to cancel the one that should not have happened.',
      'Get help, at the bottom of the menu, shows your support code and lets you message support on WhatsApp or let them see the screen.',
      'An owner can now send the shop\'s records to support, locked so only support can open them, and apply a fix support sends, from Settings, Help.',
    ],
  },
  '0.2.21': {
    title: 'Fixes for tills that were apart',
    points: [
      'A return entered on one counter before the sale reached it is no longer lost when the two meet again.',
      'Reports sent to Telegram now carry the shop\'s health for support, and never customer details.',
    ],
  },
}

export function notesFor(version: string): ReleaseNote | null {
  return RELEASE_NOTES[version] ?? null
}

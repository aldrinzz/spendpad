# LavishTracker

A one-screen daily spending tracker for two people. You add it to your phone's home screen from a web link. No Play Store, no App Store, nothing to pay for. Both phones share one Google Sheet, so you see the same numbers.

Open it and the keypad is already there: type the amount, tap **Card** or **UPI**, done.

## The rules

| What | Rule |
|---|---|
| **Daily limit** | A set amount a day, set in ⚙ Settings → Daily limit, for this month only or from next month on; it stays for every month after until a month sets a different one (empty = worked out from the month's money, at most the "Most per day" set there). Money you don't spend adds to tomorrow ("₹631 + ₹100"); overspending comes off tomorrow ("₹631 − ₹200"); it keeps adding up, and with a set limit the last day of the month carries into the 1st the same way (a worked-out month starts fresh instead). The month's money = whatever is left in the bank from last month + both salaries − the fixed costs − everything owed on the card. What a month can't cover comes out of the next month; anything beyond goes into the piggy bank. Today's amount sits inside a dial that drains as it's spent, going from green through amber to red; Bank balance, Card owed and the piggy bank sit beside it. Under them: the **Ask anything…** bar and **today's spends**, newest first (tap one to delete it or give it a note). |
| **Piggy bank** | What the month has beyond its daily limits goes into the piggy bank a day at a time (₹3,100 extra in a 31-day month is ₹100 each morning). It can't be edited, and spending never touches it: overspending comes off the next day instead. It stays in the bank, kept aside. On the month's **last day** the app asks: **use it next month** (then a spend can be paid from it with the **From piggy bank** chip after entering it; it never counts against the day, and next month's own piggy bank starts from ₹0) or **add it to next month's**. Whatever of it isn't spent goes back into the piggy bank. If nobody answers, it's added to next month's. The Piggy bank screen shows each month and what was chosen. |
| **Ask** | The **Ask anything…** bar under the dial. Type a question in your own words (typos are fine) or tap an example. **What you can spend:** "can I spend ₹2,000 on a trip in January?", "when can I spend ₹20,000?" (it says **No** when a month's daily limit would drop below ₹500; change that in Settings → Ask). **What you've spent:** any day, week or month ("what did we spend yesterday?", "how much on food this month?", "biggest spends this week", "who spent more?", "how much did I spend by card?", "how many days under the limit?"); kinds of spends are found in their notes. **Why a number is what it is:** today, the bank balance, the card, the piggy bank, a spread, next month's limit, each as a breakdown that adds up. **What's ahead:** when a spread is paid back, the piggy bank by a month, when you could afford something, the pace for the month, days left, payday, the next card bill. Also savings goals ("save ₹80,000 by June") and where you stand. It uses the app's own numbers, assuming each month sticks to its daily limit. It runs on the phone: no AI service, nothing sent anywhere, and it never changes your numbers. |
| **Start fresh** | The app counts from a starting point. ⚙ → **Start fresh** takes the numbers as they are right now: the bank balance (plus any of this month's fixed costs already paid, so the sum stays clear), all of this month's fixed costs (paid or not), this cycle's Card and UPI spends, any card bill not paid yet, and the daily limit. Tap **Start fresh from now** twice; both phones get it. Anything logged before that moment is taken as already inside these numbers. Your numbers live only in the Google Sheet and on the phones; the app's code has none of them. |
| **Credit card** | The cycle runs from the 19th to the 18th. Each bill is paid **the day it's generated (the 19th)**, so the Card tile shows "Pay on 19 Dec", and once the bill is out it says so until it's paid (the bank's own due date is still used for overdue warnings). The screen shows the **last bill** (minus payments you record), **this cycle** split into Card and UPI on card, and how much of the card limit is used, with a bar that fills up to the line to stay under (30% by default) and turns amber close to it, red past it. Both days can be changed. |
| **Bank balance** | Works like your bank account: combined salary + money in − Bank spends − card bill payments − fixed costs − the piggy bank so far (kept aside a day's share each morning, as it grows). **Money in or out** (Bank balance screen): money into the bank, like interest, is added to today's limit straight away; money taken out is recorded as a Bank spend for today. Card and UPI-on-card spends leave the bank only when you pay the card bill, so they come off then (never twice). |
| **Look and feel** | Fills the whole screen on iPhone (the status bar sits over the app). A slow colour glow behind everything; cards tilt and glow where you press them; keys ripple; a coin drops into the pig each morning; sparkles the first time you open the app after a day under the limit. All of it stays still if the phone is set to reduce motion. |
| **Who spent it** | Each phone remembers whose it is, so every entry is tagged automatically. Tap the name chip to switch. |

Every expense counts against the daily limit, whether it's paid by Card, UPI or Bank. Card bill payments don't.

## Setup

### 1. Create the shared Google Sheet (about 5 minutes, once)

1. Go to **sheets.new** in the Google account that should hold the data. Name the sheet `LavishTracker`.
2. **Extensions → Apps Script**. Delete what's there and paste in all of [`google-sheet/Code.gs`](google-sheet/Code.gs).
3. Near the top, change `'CHANGE-ME'` to a secret phrase only you two know (for example three random words). Save with ⌘S.
4. **Deploy → New deployment**. Click the gear next to "Select type" and choose **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Click **Deploy**.
5. Google asks you to authorise it. Choose your account, then on "Google hasn't verified this app" click **Advanced → Go to LavishTracker (unsafe) → Allow**. The warning appears for every personal script. This one only touches this sheet.
6. Copy the **Web app URL** (it ends in `/exec`). This is the **sync link**.
7. Optional check: open `<sync link>?key=<your phrase>` in a browser. You should see `{"ok":true,"entries":[],"settings":{}}`.

The sheet's **Entries** tab becomes a full log of every expense (date, amount, Card/UPI, who), which is handy for reviewing a month.

### 2. Install on both phones

Open the app link on the phone:

- **Android (Chrome):** ⋮ menu → **Add to Home screen** (or **Install app**).
- **iPhone (Safari):** Share button → **Add to Home Screen**.

Always open it from the home-screen icon. It runs full-screen and works without internet.

### 3. Each phone

1. ⚙ → under "This phone belongs to", pick whose phone it is.
2. Paste the **sync link** and the **sync key** (your secret phrase; it stays hidden as dots, tap **Show** to check it), then tap **Sync now**. Your names, salaries and everything else come from the Google Sheet. The status should change to "Synced just now".
3. On the very first phone, fill in ⚙ → names, salaries, fixed costs and **Start fresh** once; the other phone gets them through the sheet.

The dot on the ⚙ icon shows sync status: green means synced, amber means waiting (for example offline; it catches up automatically), red means a problem. Open ⚙ to see what's wrong.

## Good to know

- **Notes:** after tapping Card, UPI or Bank, a strip appears just above the keypad with **Undo** and quick notes (Petrol, Zomato/Swiggy → Breakfast/Lunch/Dinner, Zepto, Eggs, Milk, Vegetables, Fruits, Groceries). Tap one to attach it, tap **✎ Type** for your own, or just type the next amount to skip. Edit the list under ⚙ → Quick notes. Tap any of today's spends under the dial, or any past spend in the Daily limit screen, to add or change its note.
- **One hand:** every screen closes with the big **Done** button at the bottom or by swiping it down; ⚙ sits next to the keypad.
- **From next month's money:** the first chip in that strip, **From December** (always the month after the spend), moves the spend you just entered onto next month: it stays on the card bill (or out of the bank) and listed under its day, but it isn't added to that day's total or taken off this month's limit, and the Bank balance screen leaves it out. On the 1st, next month opens with it gone. Tap the chip again to put it back on today. It's offered only right after entering a spend.
- **Spread it:** when a spend takes the day over its limit, the strip offers **Spread it**. Tap it and the overspend is paid back over the following days instead of all coming off tomorrow: each day keeps ₹300 of its limit and the rest pays it back until it's cleared (₹5,000 on a ₹1,000 day: ₹0 left that day, then ₹300 a day for five days and ₹500 on the sixth). What's still owed at the end of the month is paid back from the next month's first days, and on into the month after if it takes longer (when that month has a set limit; otherwise it goes into that month's money). It's offered once the other phone has this version too, since an older one would leave a spread spend out of its numbers. The Daily limit screen shows how much is still to pay back.
- **Undo:** after logging, tap **Undo** in the strip. To remove one of today's spends, tap it under the dial and tap **Delete** (the message that follows has an Undo). For an older one, open the Daily limit screen (tap the dial), find the day, tap ✕ and then **Delete**.
- **Hold ⌫** to clear the whole amount you've typed.
- **Card bill payments:** tap **Card owed** → type the amount → **Paid**.
- **Privacy:** anyone with both the sync link *and* the key can read and change the data, so keep them between you two. The app's code contains none of your data.
- **Backup:** ⚙ → Download backup saves everything as a file. The Google Sheet is also a backup.
- **If you edit Code.gs later:** Deploy → Manage deployments → ✏️ → Version: **New version** → Deploy. The sync link stays the same.
- **App updates** reach the phones the second time the app is opened after an update.

## Files

| File | What it does |
|---|---|
| `index.html`, `styles.css`, `app.js` | The screen: keypad, tiles, detail sheets, sync |
| `budget.js` | All the rules above, as plain functions |
| `google-sheet/Code.gs` | The sync script that lives inside the Google Sheet |
| `sw.js`, `manifest.webmanifest`, `icons/` | Make it installable and usable offline |
| `ask.js` | Ask: reads a question and answers it with the rules in `budget.js` |

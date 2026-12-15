# Channel Manager mockups

Source file: `channel-manager.figcraft` (copy: `channel-manager.fig`, converted with `figcraft-cli convert`). One page holds the 11 frames and the chrome components. PNGs are exported at 2x. The stocktake file `stocktake.figcraft` was only read for style and was not changed.

## Navigation chrome

- Desktop (1440 wide): StayCrew left sidebar, 264 px, with the logo, "FIELD OPERATIONS" label and the nav. A 64 px top bar shows "Channel Manager" and the role chip (Frontdesk or Admin) with Sign out.
- Phone (390 wide): 56 px top bar (logo, role avatar) and a bottom tab bar.
- Frontdesk nav: Bookings, Calendar. Admin nav: Bookings, Calendar, Properties & OTAs, Accounts, Administration. Phone tabs for Admin show the first four.
- Components on the page: Sidebar Admin - Properties, Sidebar Admin - Accounts, Sidebar Frontdesk - Bookings, Sidebar Frontdesk - Calendar, Desktop top bar (Frontdesk, Admin), Top bar 390 (Frontdesk, Admin), Tab bar (Frontdesk Bookings, Frontdesk Calendar, Admin Properties, Admin Accounts). Some variants are instances of a base component with overrides.
- Badges, buttons, inputs, cards and rows are drawn as frames in the StayCrew style: `#f4f7fc` page, `#ffffff` cards, `#e2e8f0` borders, green-900 `#00513a` brand, green-800 `#006c49` primary and active nav, mint Confirmed/Open/Active, amber Modified/Blocked/Needs mapping, red Conflict/Stop sell/Sync error, blue Booked. Fonts: Plus Jakarta Sans (headings), Inter (body).

## Frames

| Frame | Viewport | File | Interactions and states |
| --- | --- | --- | --- |
| CM1 Bookings list | 1440 x 900 | `CM1-bookings-list-1440.png` | Frontdesk. Last synced pill, stats (Connected 1 of 3 properties, Arrivals 4, Conflicts 1), red simultaneous-OTA conflict banner with primary "Sync bookings now". Segmented tabs Upcoming (4) (active), Current stays (1), Check-outs (1), All (6). Second filter row: Property select, Status select (All statuses, Confirmed, Modified, Cancelled), Date range (Any dates, opens a custom range), Conflicts only switch (off) and guest or OTA code search. Rows: Liam Chen (Trip.com TRP-884120, Confirmed, AUD 585.00), Amelia Hart (Booking.com BDC-491022, Conflict, AUD 720.00, tinted row), Noah Patel (Airbnb HM9K2P4L, Modified, AUD 960.00), Chloe Wu (Booking.com BDC-488010, Cancelled, AUD 390.00, muted). Clicking a row opens CM2. Success state: the synced pill. |
| CM1 Bookings list | 390 x 1300 | `CM1-bookings-list-390.png` | Same content as stacked cards. Tabs wrap into a 2 x 2 group so no label is cut off. Status and Date range share one row, the Conflicts only switch has its own row. Tab bar fixed at the bottom on a real phone. |
| CM1 Bookings states | 390 x 844 | `CM1-bookings-states-390.png` | Three states on one frame. Loading/syncing: blue "Syncing bookings from Channex..." pill and skeleton cards. Empty: "No bookings match these filters" with Clear filters. Error: amber "Channex sync error" banner with Retry sync. |
| CM2 Booking detail | 1440 x 900 | `CM2-booking-detail-1440.png` | Liam Chen, Harbour View Studio, Trip.com TRP-884120. Check-in Fri 18 Dec, check-out Mon 21 Dec, 3 nights, 2 adults, arrival hour 15:00. Guest contact shown in full (email and phone captured before the Channex ack). Total AUD 585.00 with three nightly rows of AUD 195.00. Guest notes. Channex revision, received time and ACK time with an Acknowledged badge. Back link returns to CM1. |
| CM2 Booking detail | 390 x 1040 | `CM2-booking-detail-390.png` | Same cards in one column. |
| CM3 Calendar and ARI | 1440 x 960 | `CM3-calendar-ari-1440.png` | Frontdesk, Harbour View Studio, AUD, 15 to 28 Dec, 14 day tiles in two weeks. Open (Avail 1), Booked (Avail 0 plus Liam Chen · Trip.com, 18 to 20 Dec), Blocked (Maintenance: AC service, 17 Dec), Stop sell (Closed to OTA sale, 23 and 24 Dec). Each tile shows nightly rate and minimum stay (AUD 220 and 3n over 25 to 27 Dec). Controls: property select, Previous 14 days, Today, Next 14 days. Forms: Update rates & restrictions (From, To, rate, minimum stay, stop-sell switch off) and Block dates (start, end exclusive, type, label) with the active block list and Unblock. |
| CM3 Calendar and ARI | 390 x 1890 | `CM3-calendar-ari-390.png` | Agenda list of 14 day cards (no horizontal overflow), then both forms stacked. |
| CM4 Properties and OTAs | 1440 x 980 | `CM4-properties-ota-1440.png` | Admin only. Harbour View Studio Connected (Map OTAs, 365d Resync, Channex ids, webhook registered). Paddington Cottage Not connected (Connect to Channex, default AUD · Australia/Sydney). Bondi Loft 4 Sync error (red banner, Retry sync, 365d Resync). Channex Hosted Channels panel: one-time token badge and an iframe frame with the address `staging.channex.io/auth/exchange?app_mode=headless&redirect_to=/channels` showing Booking.com Active, Trip.com Active, Airbnb Needs mapping. |
| CM4 Properties and OTAs | 390 x 1260 | `CM4-properties-ota-390.png` | Same cards stacked, full-width buttons. |
| CM5 Frontdesk accounts | 1440 x 900 | `CM5-frontdesk-accounts-1440.png` | Admin only. List: fd-sydney, fd-nightshift. Create form with error state: username "fd-sydney" in a red field, "Username is already taken", Create account disabled until fixed. |
| CM5 Frontdesk accounts | 390 x 844 | `CM5-frontdesk-accounts-390.png` | Same list and form stacked. |

## Notes and assumptions

- Connected on CM1 counts only properties that are actually connected to Channex (1 of 3), matching CM4. Decided 16 December 2026.
- Booking detail opens as a side drawer on desktop and as a full screen on a phone (decided 16 December 2026). CM2-1440 is still drawn as a full page and needs redrawing as a drawer over CM1.
- The phone number on CM2 is a dummy (`+00 000 000 000`) and the email uses `example.com`. No real contact details are used.
- Example data: today is Tue 15 Dec 2026. Amelia Hart overlaps Liam Chen at Harbour View Studio, so her booking carries the conflict. The calendar tiles show only Liam's stay as Booked.
- Design audit: contrast and minimum text size findings were fixed (muted text darkened on tinted fills, 10 px text raised to 11 px). Remaining findings are off-grid spacing and radius values (14 px sidebar padding, 10 px and 12 px radii) kept to match the existing StayCrew app, as in the stocktake mockups. No overlap or clipping was reported.
- Icons follow the [UI icon standard](../../../guides/ui-icons.md): 24 px grid, outline, 1.8 stroke scaled to the drawn size, round caps, one colour from the text it sits next to. Each icon is a frame named `icon/<name>` holding one vector, so the build can match it by name.
- Nav and tab bar (20 px): Bookings `bed`, Calendar `calendar`, Properties & OTAs `channels`, Accounts `user`, Administration `shield`. Active items are white on green in the sidebar and green in the tab bar.
- Added for usability: status badges carry an icon and a word (Confirmed `check`, Conflict and Sync error and Needs mapping `alert`, Modified `edit`, Cancelled `close`, Not connected and Stop sell `ban`, Blocked `lock`, Booked `bed`, Open and Active `check`); `sync` on Sync bookings now, Retry sync and 365d Resync; `channels` on Map OTAs; `link` on Connect to Channex; `search` in the search field; `chevron-down` on every select; `calendar` in date fields; `back` on the Back link and Previous 14 days; `building` before property names; `mail`, `phone`, `user`, `clock`, `users` and `moon` on guest and stay rows; `tag` and `lock` on the two calendar form titles; `key` on the one-time token badge; `plus`, `close` and `lock` on form buttons; `alert` in banners.
- The registry in the standard holds the new shapes. The build copies them into `ICONS` in `public/shell.js` under the same names.

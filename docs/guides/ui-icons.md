# UI icon standard

Every StayCrew screen draws its icons the same way, so a feature built in a different session or by a different agent looks identical. This standard applies to mockups and to code.

## Source of truth

- The icon set is the `ICONS` object in [`public/shell.js`](../../public/shell.js). Pages call `StayCrew.icon(name, cls)`. Never paste inline SVG into a page.
- The registry below lists icons added for features after the first set. Implementation copies each entry into `ICONS` unchanged, using the same name. Mockups draw the same shapes.
- A new feature needs an icon that is not in `ICONS` or the registry: add it to the registry first (one row, same rules), then use it. Do not draw a one-off.

## Drawing rules

| Rule | Value |
| --- | --- |
| Canvas | 24 x 24 viewBox, shapes kept inside a 2 px margin |
| Style | Outline only. `fill="none"`, `stroke="currentColor"`, stroke width 1.8, round caps and joins |
| Solid fill | Only `star` (rating) uses a fill, through the `fill` class. No other filled icons |
| Colour | `currentColor` only. Never hard-code a colour in the icon |
| Alt text | Decorative: `aria-hidden="true"` (already set by `icon()`). The label next to it carries the meaning |
| Icon-only buttons | Need an `aria-label` and a 44 x 44 px touch target |
| Library | Do not import an icon font or an external icon pack |

## Sizes

| Where | Size | CSS |
| --- | --- | --- |
| Sidebar and phone tab bar | 20 px | `.side-nav .icon`, `.mobile-nav .icon` |
| Buttons, inputs, list rows, banners | 18 px | `.icon` default |
| Card titles | 20 px, green-800 | `.card-title .icon` |
| Pills, badges, chips | 12 to 14 px | `.pill .icon`, `.chip .icon` |
| Hero and empty states | 28 px | `.hero-icon .icon` |

## Colour and state

- Inactive nav: slate-500. Active nav: white on green-800. Same rule on desktop and phone.
- Status is never colour alone. Every status badge carries its icon and its word.
- Status icons: ok or done `check`, needs attention `alert`, error `close`, blocked `lock`, stopped `ban`, syncing `sync`.
- One concept, one icon, in every feature. Examples: people `users`, one person `user`, a property `building`, time `clock`, search `search`, back `back`, refresh `sync`.

## Where to add icons

Add an icon only where it helps a user find or understand something faster:

1. Navigation items. Always.
2. Primary and secondary buttons whose action has a clear symbol (sync, add, search).
3. Status badges and banners (see above).
4. Row facts that repeat and need quick scanning (guest count, nights, contact method).
5. Search and select inputs (a leading `search`, a trailing `chevron-down`).

Do not add decorative icons to headings, paragraphs or table headers, and do not put an icon on every button in a group.

## Registry

Names marked as "existing" are already in `ICONS` and are not repeated here. Existing icons used by Channel Manager: `building`, `user`, `users`, `shield`, `clock`, `link`, `check`, `lock`, `plus`, `chevron`, `info`, `logout`.

| Name | Meaning | Markup |
| --- | --- | --- |
| `bed` | Bookings, a stay | `<path d="M3 19V5"/><path d="M3 14h18v5"/><path d="M21 14v-2.5A2.5 2.5 0 0 0 18.5 9H11v5"/><circle cx="7" cy="11" r="1.8"/>` |
| `calendar` | Calendar, dates | `<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17"/><path d="M8 3v4M16 3v4"/>` |
| `channels` | OTA channels, a hub linked to channels | `<circle cx="12" cy="12" r="2.5"/><circle cx="5" cy="5.5" r="2"/><circle cx="19" cy="5.5" r="2"/><circle cx="12" cy="19.5" r="2"/><path d="M10.2 10.4 6.6 7M13.8 10.4 17.4 7M12 14.5V17.5"/>` |
| `sync` | Refresh, sync, retry | `<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 15.5"/><path d="M20 20v-4.5h-4.5"/>` |
| `alert` | Warning, conflict, needs attention | `<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.5h.01"/>` |
| `close` | Close, error, cancelled | `<path d="M6 6l12 12M18 6 6 18"/>` |
| `ban` | Stopped, not available, stop-sell | `<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>` |
| `search` | Search field | `<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>` |
| `chevron-down` | Select or expand | `<path d="m6 9 6 6 6-6"/>` |
| `back` | Back to the previous screen | `<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>` |
| `mail` | Email address | `<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="m4 8 8 6 8-6"/>` |
| `phone` | Phone contact | `<path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16 16 0 0 1 4.5 5.5a2 2 0 0 1 2-2z"/>` |
| `moon` | Nights of a stay | `<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>` |
| `edit` | Edit, modified | `<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>` |
| `tag` | Rate, price | `<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>` |
| `key` | Access, credentials | `<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3M14 9l2 2"/>` |

## Review checklist

- Every icon comes from `ICONS` or the registry, by name.
- Sizes match the table. No icon is smaller than 12 px.
- Every status shows an icon and a word.
- Icon-only controls have an `aria-label` and a 44 px target.
- A mockup uses the registry shapes and the same stroke width, so the build can match it.

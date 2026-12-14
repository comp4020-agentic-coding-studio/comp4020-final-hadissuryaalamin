# Stocktake: product requirements

**Status:** Approved by the client on 12 December 2026. Amended at the client's request on the same day (section 17).
**Date:** 12 December 2026

This PRD defines Stocktake as a new feature. It does not build on any earlier Stocktake design or code in this repository. A material change to these requirements needs the client's approval again.

## 1. Problem

The team keeps cleaning supplies, guest consumables, linen and property equipment in one store room. Each item has a target quantity, called its PAR level. Someone has to count what is there, work out what is short, split the shortages by supplier, and get the purchase approved.

The same shortage can be ordered twice if goods are already on the way, or missed if nobody knows that a delivery arrived incomplete. Stocktake turns each count into one order list per supplier and shows where each order is up to.

## 2. Objectives

- Turn each count into an order list without manual calculation.
- Take goods already on the way into account, so they are not ordered twice.
- Give Purchasing one current request per supplier to decide on.
- Let the Storekeeper see the status of every order.
- Let the Admin keep items, suppliers and PAR levels up to date without a developer.

## 3. Users

| Role | Responsibility in Stocktake |
| --- | --- |
| **Storekeeper** (new role) | Counts stock, follows order status and records deliveries |
| **Purchasing** (new role) | Approves or rejects order requests and places approved orders with suppliers |
| **Admin** | Maintains the Catalogue, controls High TO, creates accounts and can view everything |
| **Cleaner** | Has no access to Stocktake |

StayCrew currently has only Admin and Cleaner accounts. [Access control decision 0002](../../decisions/0002-access-control.md) rules out further roles, so it must be updated as part of this work.

## 4. Terms

| Term | Meaning |
| --- | --- |
| **Shelf** | Where items are kept for immediate use |
| **Storage** | Where items go when the shelf is full |
| **Stock** | Shelf plus storage |
| **PAR** | The target stock for an item, covering shelf and storage together |
| **Incoming** | Approved quantity that has not been received or closed |
| **Order day** | A day when a supplier's items can be ordered: every day for Capital Linen, Monday and Thursday for everyone else |
| **Short** | A recorded finding that less arrived than the supplier confirmed |
| **High TO** | High turnover: one switch that temporarily raises PAR for every item, using each item's own percentage |
| **Weekend cover** | An automatic weekly PAR increase for linen, because the team works every day but Capital Linen is closed on Saturday and Sunday |
| **Effective PAR** | The PAR used in the calculation, after any High TO and weekend cover increases |
| **PO number** | The reference of an order request, such as PO-0003 |
| **Prefilled value** | A quantity filled in from the item's last count, which the Storekeeper must edit or confirm before it counts |

## 5. User stories

- As a Storekeeper, I want to enter shelf and storage quantities separately, so I can count each place as I find it.
- As a Storekeeper, I want the order list worked out for me when I finish counting.
- As a Storekeeper, I want to see whether my request was approved and what is still on its way.
- As a Storekeeper, I want to record what arrived, including a partial delivery.
- As a Purchasing team member, I want one current request per supplier, so I don't approve the same shortage twice.
- As an Admin, I want to change an item, supplier or PAR level when something changes.
- As a Storekeeper, I want the last linen order delivered before the weekend to be larger automatically, so we have enough clean linen while Capital Linen is closed.
- As a Storekeeper, I want to see an item's photo and how its stock compares with its PAR while I count, so I know what I am counting and what will be ordered.
- As an Admin, I want to switch High TO on in a busy period and off again afterwards, and set an item to 0% when it should not rise.
- As an Admin, I want to add a photo to each item, so the team recognises it.
- As a Purchasing team member, I want each order request to have a PO number, so I can refer to it.

## 6. Main flow

```mermaid
flowchart LR
    COUNT[Storekeeper counts shelf and storage] --> LIST[Order list per supplier]
    LIST --> PENDING[Pending approval]
    PENDING -->|Purchasing approves| INCOMING[Incoming]
    PENDING -->|Purchasing rejects| REJECTED[Rejected]
    PENDING -->|New count submitted| REPLACED[Replaced]
    INCOMING -->|Everything received| RECEIVED[Received]
    INCOMING -->|Nothing more is coming| CLOSED[Closed]
```

Each item has a count frequency:

| Frequency | Counted on | Items |
| --- | --- | ---: |
| Daily | Every day | 25 |
| Twice weekly | Monday and Thursday | 37 |
| Weekly | Monday | 26 |
| Monthly | First Monday of the month | 144 |

This makes 25 items due on a normal day, 88 on most Mondays, 62 on Thursdays and all 232 on the first Monday of the month.

Items from Capital Linen can be ordered every day. Items from all other suppliers are ordered only from Monday and Thursday counts, even if they are counted daily.

A typical linen order runs like this:

1. **Morning:** the Storekeeper counts and submits. Purchasing approves the requests.
2. **Next morning:** the Storekeeper counts again. The approved goods have not arrived, so they are still incoming.
3. **Next afternoon:** the goods arrive, and the Storekeeper records them as received.
4. **The morning after:** the goods are part of the count.

**Linen** follows the same flow. Capital Linen is the linen provider. After approval, it usually visits the next day to deliver clean linen and collect soiled linen. Soiled linen is never counted as stock.

Capital Linen is closed on Saturday and Sunday. A request approved on Thursday arrives on Friday, but one approved on Friday arrives on Monday. Friday's delivery therefore has to last the weekend, so weekend cover applies to Thursday's count.

## 7. Order calculation

```text
Order quantity = Effective PAR − (Shelf + Storage) − Incoming
```

A zero or negative result means the item is not ordered.

Effective PAR = PAR × (1 + High TO % + weekend cover %), rounded up to a whole unit. The High TO percentage is the item's own percentage while the High TO switch is on, and 0 while it is off. An item set to 0% is not raised. Each percentage is 0 when it does not apply. When both apply, the percentages are added together.

High TO starts at 15% for every item, and weekend cover starts at 10%.

| Example | PAR | Effective PAR | Stock | Incoming | Order |
| --- | ---: | ---: | ---: | ---: | ---: |
| Shampoo, first count | 70 | 70 | 50 | 0 | 20 |
| Shampoo, next order day, first order still incoming | 70 | 70 | 45 | 20 | 5 |
| Bath Towel, normal | 145 | 145 | 120 | 0 | 25 |
| Bath Towel, High TO at 15% | 145 | 167 | 120 | 0 | 47 |
| Bath Towel, weekend cover at 10% | 145 | 160 | 120 | 0 | 40 |
| Bath Towel, both | 145 | 182 | 120 | 0 | 62 |

## 8. Functional requirements

Priority: **Must** is required for the first version. **Should** can be deferred if necessary.

### Access

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-01 | The Admin can create Storekeeper and Purchasing accounts. | Must |
| FR-02 | The server enforces the permissions in section 3 for every Stocktake action. | Must |

### Catalogue

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-03 | The Admin can add and edit items: name, category, count unit, PAR, supplier, purchase price, supplier reference, notes and a photo (FR-43). | Must |
| FR-04 | The Admin can add and edit suppliers: name, email, phone and website. | Must |
| FR-05 | The Admin can deactivate and reactivate items and suppliers. Records are not deleted, so past counts and orders stay readable. An inactive item is left out of new counts. | Must |
| FR-06 | The Catalogue starts with the 232 items and the suppliers in the supplied CSV files, as corrected in section 12. | Must |
| FR-07 | The Catalogue shows which items have no PAR, supplier or price. | Should |
| FR-43 | The Admin can upload, replace and remove one photo for each item. It appears with the item on count, order and Catalogue screens. An item without a photo shows a placeholder. Photos are kept until replaced or removed. The starting Catalogue has none. | Must |

### High TO

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-08 | One High TO switch in the Catalogue turns the increase on or off for all items at once. Each item has its own percentage, initially 15%, which the Admin can change. An item set to 0% is not raised. | Must |
| FR-09 | High TO stays on until the Admin switches it off. It does not change the saved PAR. | Must |
| FR-10 | A High TO or PAR change applies from the next submitted count. It does not change existing requests. | Must |
| FR-11 | Count and order screens show when High TO is on and the percentage applied to each item. Because it has no end date, the Catalogue also shows the date it was switched on. | Must |

### Weekend cover

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-33 | On a set day each week, initially Thursday, the calculation raises PAR automatically, initially by 10%, for items supplied by Capital Linen. Other days use the normal PAR, and the saved PAR does not change. | Must |
| FR-34 | The Admin can change the weekend cover day and percentage on the supplier's Catalogue record. | Must |
| FR-35 | Count and order screens show when weekend cover applies, with the percentage. | Must |

### Daily count

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-12 | Each count includes every active item due that day under the frequencies in section 6, grouped by category. | Must |
| FR-40 | The Admin can change an item's count frequency in the Catalogue. | Must |
| FR-41 | An item not counted on its due day stays due until it is counted. An item that was Short, dropped, rejected or reduced after approval is also due on its supplier's next order day, whatever its frequency. Otherwise a monthly item could stay short for a month. | Must |
| FR-42 | The Storekeeper can add an item that is not due to the current count, for example when it has run out early. | Must |
| FR-13 | The Storekeeper enters shelf and storage quantities separately, and Stocktake adds them together. | Must |
| FR-14 | Entries save as they are made, so the Storekeeper can stop and continue the count. | Must |
| FR-15 | Each item starts with its last counted shelf and storage values, marked "From last count". Goods received since that count are added to storage. An item counts as counted only when the Storekeeper edits a value or confirms the prefilled values. Until then it stays Not counted. An item never counted before starts empty, and a blank is never treated as zero. | Must |
| FR-16 | A count can be submitted only when every item due that day is counted. Stocktake lists the items still missing. Until the count is submitted, existing requests stay as they are. | Must |
| FR-17 | The Storekeeper records goods when they arrive, usually in the afternoon. If any orders are still incoming when a count starts, Stocktake shows a reminder to record anything that has already arrived. The reminder does not block the count. | Must |
| FR-18 | Past counts are viewable with their date, who submitted them and the quantities entered. | Should |
| FR-36 | Each count needs at least one photo of each of these areas before it can be submitted: right shelf, middle shelf, left shelf, back shelf 1, back shelf 2, storage right, storage left, storage back and unpacked. A correction made after that day's count is submitted needs no new photos. Count photos are kept for 90 days, then deleted. The count itself stays. | Must |
| FR-44 | While an item is open on the count screen, it shows the item photo, on hand (shelf plus storage), incoming, effective PAR, a progress bar towards PAR and the quantity that would be ordered. These update as the quantities change. They are a preview, and the order is worked out when the count is submitted. | Must |
| FR-45 | Before submission, Review count lists every item due with shelf, storage, on hand, incoming, PAR and a result: **OK** when nothing is needed, **Order N**, or **No supplier**. Each row can be edited. | Must |

### Order requests

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-19 | Submitting a count calculates order quantities using section 7 and creates one request for each supplier whose order day it is. | Must |
| FR-37 | Capital Linen can be ordered every day. All other suppliers, and items with no supplier, are ordered only on Monday and Thursday. | Must |
| FR-38 | The Admin can change each supplier's order days in the Catalogue. | Must |
| FR-39 | On a day that is not an order day, the Storekeeper sees the current shortages and the next order day, but no request is created. | Should |
| FR-20 | On a supplier's order day, a new count replaces the pending quantities of the items it includes. Pending quantities for other items stay as they are. Purchasing sees only the latest pending request for each supplier. On other days, its pending request stays as it is. Approved requests never change because of a count. | Must |
| FR-21 | An item without a PAR can be counted but is not ordered automatically. | Must |
| FR-22 | Shortages without a supplier appear under "No supplier". Purchasing can view them but cannot approve, drop or reject them. After the Admin assigns a supplier, they join that supplier's request on its next order day. | Must |
| FR-23 | An item without a price can still be ordered and is marked "No price". | Should |
| FR-46 | Each order request to a supplier has a PO number in the form PO-0001, numbered in sequence from the day it is created. It appears wherever the request does. A replaced request keeps its number and is labelled Replaced. The "No supplier" list is not an order, so it has no PO number. | Must |

### Approval

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-24 | Purchasing can approve a supplier request, drop individual items from it and approve the rest, or reject all of it. Dropping or rejecting requires a reason. | Must |
| FR-25 | Approval makes the requested quantities incoming. Purchasing then places the order with the supplier outside StayCrew. | Must |
| FR-26 | If a newer count replaces a request while Purchasing is viewing it, the old version cannot be approved. Purchasing is shown the new one. | Must |
| FR-27 | Linen requests need Purchasing approval like any other request. | Must |

A dropped or rejected shortage is requested again on the supplier's next order day if the item is still below its PAR.

### Deliveries and status

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-28 | The Storekeeper can record the quantity received for each item. That quantity moves from incoming to stock. Shelf and storage are split at the next count. | Must |
| FR-29 | If the received quantity is lower than the supplier-confirmed quantity, Stocktake records the difference as **Short**. If Purchasing recorded no change from the supplier, the approved quantity is used instead. Purchasing and the Admin can see the finding. A short quantity is no longer incoming, so it can be ordered again on the next order day. An item with no received quantity entered yet stays incoming. | Must |
| FR-30 | After approval, Purchasing can record a lower confirmed quantity for an item, including zero, when the supplier is short or out of stock. A reason is required, and an image can be attached as evidence. Incoming drops to the confirmed quantity straight away, without a second approval. The difference is treated as not coming, and it can be ordered again on the next order day. Purchasing can also close a remainder that never arrives. Otherwise an undelivered item would reduce future orders indefinitely. | Must |
| FR-31 | The Storekeeper, Purchasing and the Admin can see each request's status, dates, the requested, confirmed and received quantities, and any reasons and evidence images. | Must |

### Connections to other tools

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-32 | Counts, requests, approvals and deliveries are available as structured JSON operations. The web app uses them first, and Slack and Expenses can use them later without duplicating business rules. | Must |

## 9. Non-functional requirements

| ID | Requirement |
| --- | --- |
| NFR-01 | Counting works on a phone at 390 px wide without horizontal scrolling. |
| NFR-02 | If an entry cannot be saved, the Storekeeper can see that it is unsaved and retry without typing it again. |
| NFR-03 | Submitting, approving or receiving twice by accident does not create duplicate requests or quantities. |
| NFR-04 | Each submission, decision, delivery, closure and Catalogue change records who made it and when. |
| NFR-05 | All controls work by keyboard, have labels, and meet WCAG 2.2 AA contrast. Status is not shown by colour alone. |
| NFR-06 | The interface is in English, like the rest of StayCrew. |

## 10. Acceptance criteria

| ID | Criterion | Covers |
| --- | --- | --- |
| AC-01 | Each role can perform its own actions. The server refuses any other Stocktake action, including one sent without the web page. | FR-01, FR-02 |
| AC-02 | After setup, the Catalogue matches both files in section 12: 232 items with unique IDs, and 30 suppliers. | FR-06 |
| AC-03 | When the Admin changes an item's PAR, the next count uses it and existing requests stay the same. | FR-03, FR-10 |
| AC-04 | A deactivated item is missing from the next count and still readable in past orders. | FR-05 |
| AC-05 | All examples in section 7 give the quantities shown. | FR-08, FR-13, FR-19, FR-33 |
| AC-06 | Switching High TO off returns the next calculation to the saved PAR for every item. With it on, an item at 15% is raised and an item at 0% in the same category is not. Stock above PAR creates no order. | FR-08, FR-09 |
| AC-07 | After the Storekeeper leaves and reopens a part-finished count, every saved quantity is still there. | FR-14, NFR-02 |
| AC-08 | With one item not counted, the count cannot be submitted and that item is named. An item with prefilled values that was neither edited nor confirmed is not counted. An item that is not due does not block submission. Entering 0 for shelf and storage counts it. | FR-15, FR-16 |
| AC-09 | With 25 Bath Towel bundles pending from a count of 120, a new count of 115 the next day changes the pending quantity to 30. There is still one pending request for Capital Linen. | FR-20 |
| AC-10 | Approving a replaced request fails and shows the latest one. Only one version can become incoming. | FR-26, NFR-03 |
| AC-11 | An order has 10 Shampoo and 5 Conditioner. Receiving only the Shampoo leaves 5 Conditioner incoming. Receiving the Conditioner later marks the order Received. | FR-28, FR-29 |
| AC-12 | With 10 approved and 8 received, stock rises by 8, Short shows 2 and incoming is 0. With 10 approved, 8 confirmed and 8 received, nothing is marked Short. | FR-29 |
| AC-18 | When Purchasing confirms 8 of an approved 10, incoming becomes 8 and the Storekeeper sees 10 requested and 8 confirmed. With PAR 70 and stock still 60, a count on the next order day orders 2. Receiving the 8 marks the order Received. | FR-30, FR-31 |
| AC-13 | An item without a PAR creates no order. A shortage without a supplier appears under "No supplier" and cannot be approved. | FR-21, FR-22 |
| AC-14 | The Storekeeper can see a rejected request and its reason. | FR-24, FR-31 |
| AC-15 | A linen shortage goes to Capital Linen's request, needs approval, and becomes stock when received. | FR-27, FR-28 |
| AC-16 | A Storekeeper can complete and submit a 232-item count on a 390 px wide screen. | FR-12, NFR-01 |
| AC-17 | With weekend cover set to Thursday, a Thursday count raises PAR for Capital Linen items only. A Wednesday or Friday count uses their normal PAR. Changing the day moves the increase. | FR-33, FR-34, FR-35 |
| AC-19 | Dropping one item from a request of three, with a reason, makes the other two incoming. The Storekeeper sees the dropped item and its reason. | FR-24, FR-31 |
| AC-20 | Lowering an approved quantity without a reason is refused. With a reason and an image, both are visible on the order. | FR-30, FR-31 |
| AC-21 | A count with any area photo missing cannot be submitted, and the missing area is named. After submission, the photos can be opened from that count. | FR-18, FR-36 |
| AC-27 | A same-day correction can be submitted without photos. Photos more than 90 days old are deleted, and their count can still be opened. | FR-36 |
| AC-28 | Opening a count prefills each item from its last count, with received goods added to storage, and marks it "From last count". Confirming it, or editing a value, marks it counted. | FR-15 |
| AC-29 | An Admin uploads a photo for an item, and it appears on the count screen, the All items list and the Catalogue. Removing it brings back the placeholder. | FR-43 |
| AC-30 | The count preview for Biscuits with shelf 5, storage 10, no incoming and PAR 16 shows on hand 15, a progress bar at 15 of 16 and To order 1. | FR-44 |
| AC-31 | Review count shows OK for items that need nothing, Order N for shortages and No supplier for an item without one, and each row can be edited. | FR-45 |
| AC-32 | A new request gets the next PO number. After a newer count replaces it, the old request keeps its number and shows Replaced. | FR-46 |
| AC-22 | Starting a count with an order still incoming shows the reminder, and the Storekeeper can continue without recording a delivery. | FR-17 |
| AC-23 | With Pillow (ALS) and Bath Towel (Capital Linen) both short, a Tuesday count creates a request for Bath Towel only. A Thursday count creates requests for both. | FR-19, FR-37, FR-39 |
| AC-24 | On a normal Tuesday, Thursday, Monday and first Monday of the month, the count includes 25, 62, 88 and 232 items. | FR-12 |
| AC-25 | A monthly item received Short on Tuesday is due on Thursday if its supplier's next order day is Thursday. | FR-41 |
| AC-26 | Oven Cleaner is pending from Monday and is not in Thursday's count. After the Thursday count, its pending quantity is unchanged. | FR-20 |

## 11. Success measures

These measures judge whether the feature works after four weeks of use. They are not performance targets for staff.

- No shortage is ordered twice because an approved order was overlooked.
- The time taken per count is recorded, to show whether the count frequencies are practical.

## 12. Starting data

The initial Catalogue comes from [`items.csv`](data/items.csv) and [`suppliers.csv`](data/suppliers.csv). These are the client's files with the following agreed changes already made:

- Count frequencies are set for every item.
- **Capital Linen** is added as a supplier and assigned to the 17 linen items that had none. The other 8 items in the Capital Linen category keep their current suppliers.
- Tea Towels are counted in bundles of 50 pieces, with a PAR of 6 bundles.

In these files, 22 items still have no supplier, 12 have no PAR and 86 have no price. They can be loaded and completed later in the Catalogue.

## 13. Delivery approach

| Option | Trade-off | Decision |
| --- | --- | --- |
| Web first, Slack later | The full flow and calculation are proven before Slack uses them. The largest count needs 464 quantities, which is easier in a purpose-built screen. | **Chosen** |
| Web and Slack together | Slack is available immediately, but the first version is larger and slower to deliver. | Not chosen |

For busy periods, one switch was chosen over scheduled dates because it is simpler to use. The trade-off is that the Admin must remember to switch it off. FR-11 makes an active switch visible. Weekend cover is automatic because it repeats every week.

## 14. Out of scope for the first version

- Stocktake actions in Slack. This is the next phase.
- The Expenses feature. Purchasing uses a simple approval page in Stocktake until Expenses is available.
- Sending orders to suppliers automatically.
- Counting or recording soiled linen.
- A list of items to move from storage to shelf.
- Stock held at individual properties or in more than one store room.
- Extra quantities added manually to a single order.
- Uploading CSV files through the app.

## 15. Assumptions and constraints

- There is one store room.
- Quantities are whole numbers, and items are ordered in the unit they are counted in. Purchasing converts to supplier packs when ordering.
- Each account has one role. More than one person can hold the Storekeeper or Purchasing role, and Storekeepers share the same count.
- A day follows Sydney time.
- Goods received after a count are not split between shelf and storage, so they are added to the prefilled storage value. The Storekeeper corrects it when counting.
- The repository contains database migrations from an earlier Stocktake attempt. They do not define requirements here. The client has approved deleting the old Stocktake tables and their data wherever they exist. System design must identify exactly which tables those are, so that nothing else is removed.

## 16. Open questions

Questions 1 and 2 need answers before the feature goes live.

1. Are the count units right for items sold in packs? For example, Cleaning Rags has a PAR of 20 pieces, but its supplier link is for a pack of 20.
2. Is 10% enough linen to last from Friday's delivery to Monday's? The Admin can change it after the first few weekends.
3. Which suppliers and PAR levels should be used for the items still missing them?
4. How is stock counted and recorded today, and how long does it take? This would give a baseline for the time per count.

## 17. Changes after approval

The client asked for these changes on 12 December 2026, after reviewing the mockups. They are part of the approved scope.

1. **One High TO switch.** The switch is no longer per category. One switch turns High TO on or off for everything, and each item has its own percentage. An item that should not rise is set to 0%. (FR-08, FR-11)
2. **Item photos.** The Admin adds a photo to each item. (FR-43)
3. **Preview while counting.** The count screen shows the item photo, stock against PAR, a progress bar and the quantity that would be ordered. This replaces the earlier decision to hide PAR while counting. (FR-44)
4. **Prefilled counts.** Counts start from the last count and must be edited or confirmed. (FR-15)
5. **Review result.** Review count shows OK, Order N or No supplier for each item. (FR-45)
6. **PO numbers.** Order requests are numbered PO-0001 onwards. (FR-46)
7. **"No supplier" list.** Purchasing can only view it until the Admin assigns a supplier. (FR-22)

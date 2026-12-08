import { expect, it } from "vitest";
import { createConnection } from "../db/connection.ts";
import { createItem } from "./catalogue.ts";
import { saveCount, startSession } from "./sessions.ts";
import { shortfallFor } from "./shortfall.ts";

it("includes only active items of the session type with par and a positive shortfall", async () => {
  const db = createConnection(":memory:");
  db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'counter', 'hash', 'admin')");
  const { session } = await startSession(db, { type: "stock", userId: 1 });
  const paper = await createItem(db, { name: "Paper", category: "Cleaning", par: 40 });
  const mop = await createItem(db, { name: "Mop", category: "Cleaning", par: 3 });
  const soap = await createItem(db, { name: "Soap", category: "Cleaning", par: 2 });
  await createItem(db, { name: "Towels", category: "Capital Linen", par: 10 });
  await createItem(db, { name: "Retired", category: "Cleaning", par: 10, active: false });
  const foam = await createItem(db, { name: "Foam", category: "Cleaning" });
  await saveCount(db, session.id, paper.id, 38);
  await saveCount(db, session.id, soap.id, 5);
  await saveCount(db, session.id, foam.id, 1);
  expect(await shortfallFor(db, session.id)).toEqual([
    { item: mop, counted: 0, short: 3 }, { item: paper, counted: 38, short: 2 },
  ]);
  db.close();
});

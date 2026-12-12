import { describe, it, expect } from "vitest";
import { FakeDb } from "@/test/fakeDb";
import { saveSettings, getSettings } from "./store";

const C = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";

describe("saveSettings (atomic rotate)", () => {
  it("creates the row, rotates, and enabling never resets the version", async () => {
    const db = new FakeDb();
    expect(await saveSettings(db as any, T, C, { enabled: true })).toEqual({ enabled: true, secret_version: 1 });
    expect((await saveSettings(db as any, T, C, { rotate: true })).secret_version).toBe(2);
    expect(await saveSettings(db as any, T, C, { enabled: false })).toEqual({ enabled: false, secret_version: 2 });
    expect(await getSettings(db as any, C)).toEqual({ enabled: false, secret_version: 2 });
  });

  it("a rotation that lands between our read and our write is not overwritten by an 'enable'", async () => {
    const db = new FakeDb();
    db.rows("revenue_settings").push({ client_id: C, tenant_id: T, enabled: false, secret_version: 1 });
    const real = db.from.bind(db);
    let raced = false;
    (db as any).from = (t: string) => {
      const q: any = real(t);
      if (t !== "revenue_settings") return q;
      const upd = q.update.bind(q);
      q.update = (p: any) => {
        if (!raced) { raced = true; db.rows("revenue_settings")[0].secret_version = 2; }   // the other request rotated first
        return upd(p);
      };
      return q;
    };
    const out = await saveSettings(db as any, T, C, { enabled: true });
    expect(out).toEqual({ enabled: true, secret_version: 2 });
    expect(db.rows("revenue_settings")[0]).toMatchObject({ enabled: true, secret_version: 2 });
  });

  it("two rotations in a row end at +2, never +1", async () => {
    const db = new FakeDb();
    db.rows("revenue_settings").push({ client_id: C, tenant_id: T, enabled: true, secret_version: 1 });
    const [a, b] = await Promise.all([saveSettings(db as any, T, C, { rotate: true }), saveSettings(db as any, T, C, { rotate: true })]);
    expect(Math.max(a.secret_version, b.secret_version)).toBe(3);
    expect(db.rows("revenue_settings")[0].secret_version).toBe(3);
  });
});

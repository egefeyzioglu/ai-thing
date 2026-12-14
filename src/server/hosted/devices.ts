import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "src/server/db";
import {
  imageDevices as devices,
  observabilityRateLimits as limits,
} from "src/server/db/schema";

export function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function startDevice(caller: string) {
  const key = "image-device:" + hash(caller);
  const [rate] = await db
    .insert(limits)
    .values({ key, count: 1, windowStartedAt: new Date() })
    .onConflictDoUpdate({
      target: limits.key,
      set: {
        count: sql`case when ${limits.windowStartedAt}<now()-interval '10 minutes' then 1 else ${limits.count}+1 end`,
        windowStartedAt: sql`case when ${limits.windowStartedAt}<now()-interval '10 minutes' then now() else ${limits.windowStartedAt} end`,
      },
    })
    .returning({ count: limits.count });
  if (!rate || rate.count > 10) return null;

  const token = randomBytes(32).toString("hex");
  const code = randomBytes(6).toString("hex").toUpperCase();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(34827521)`);
    const [pending] = await tx
      .select({ count: sql<number>`count(*)` })
      .from(devices)
      .where(
        and(sql`${devices.code} is not null`, gt(devices.expires, new Date())),
      );
    if (Number(pending?.count) >= 500) return null;
    await tx.insert(devices).values({
      digest: hash(token),
      code,
      expires: new Date(Date.now() + 600_000),
    });
    return { token, code };
  });
}

export async function approveDevice(code: string, userId: string) {
  const rows = await db
    .update(devices)
    .set({ userId, code: null, expires: new Date(Date.now() + 90 * 86400000) })
    .where(
      and(
        eq(devices.code, code.toUpperCase().replaceAll("-", "").trim()),
        gt(devices.expires, new Date()),
      ),
    )
    .returning({ expires: devices.expires });
  return rows.length === 1;
}

export async function deviceFor(request: Request) {
  const header = request.headers.get("authorization");
  if (!header || !/^Bearer [a-f0-9]{64}$/.test(header)) return;
  const [device] = await db
    .select()
    .from(devices)
    .where(
      and(
        eq(devices.digest, hash(header.slice(7))),
        gt(devices.expires, new Date()),
      ),
    );
  return device;
}

export async function revoke(digest: string) {
  await db.delete(devices).where(eq(devices.digest, digest));
}

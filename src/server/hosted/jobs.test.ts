// Run against an isolated, migrated PostgreSQL database with the react-server condition.
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { eq } from "drizzle-orm";
import { db, client } from "src/server/db";
import { generationUsage, imageJobs } from "src/server/db/schema";
import { startDevice, approveDevice, deviceFor, revoke } from "./devices";
import { account, submit, statusFor, finish, recover } from "./jobs";

if (
  process.env.HOSTED_TEST_DB !== "isolated" ||
  !/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1):/.test(
    process.env.DATABASE_URL ?? "",
  )
)
  throw new Error("Use a disposable local test database.");
after(async () => {
  await client.end();
});
const userId = crypto.randomUUID();
const input = {
  id: crypto.randomUUID(),
  model: "gpt-image-2",
  resolution: "2K",
  aspectRatio: "1:1",
  prompt: "A bird",
  references: [],
  credits: 40,
};
void test("approval is single use and revocation removes access", async () => {
  const device = await startDevice(userId);
  assert.ok(device);
  const request = new Request("http://localhost", {
    headers: { authorization: "Bearer " + device.token },
  });
  assert.equal((await deviceFor(request))?.userId, null);
  assert.ok(await approveDevice(device.code, userId));
  assert.equal(await approveDevice(device.code, "other"), false);
  const session = await deviceFor(request);
  assert.equal(session?.userId, userId);
  assert.ok(session);
  await revoke(session.digest);
  assert.equal(await deviceFor(request), undefined);
});
void test("retries reserve once and other accounts cannot cancel", async () => {
  await Promise.all([submit(userId, input), submit(userId, input)]);
  assert.equal((await account(userId)).remaining, 960);
  await assert.rejects(statusFor(input.id, "other", "DELETE"), { status: 404 });
  await assert.rejects(submit(userId, { ...input, prompt: "different" }), {
    status: 409,
  });
  await assert.rejects(submit(userId, { ...input, credits: 1 }), {
    status: 409,
  });
  await statusFor(input.id, userId, "DELETE");
  assert.equal(await finish(input.id, "completed", "late"), false);
  assert.equal((await account(userId)).remaining, 1000);
});
void test("web usage and simultaneous jobs share the full-price limit", async () => {
  const user = crypto.randomUUID();
  await db.insert(generationUsage).values({
    id: crypto.randomUUID(),
    userId: user,
    model: input.model,
    credits: 950,
    status: "consumed",
    usageType: "image_generation",
  });
  const results = await Promise.allSettled([
    submit(user, { ...input, id: crypto.randomUUID() }),
    submit(user, { ...input, id: crypto.randomUUID() }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await account(user)).remaining, 10);
  const winner = results.find((r) => r.status === "fulfilled");
  assert.ok(winner);
  await db
    .update(imageJobs)
    .set({ created: new Date(Date.now() - 600000) })
    .where(eq(imageJobs.id, winner.value));
  await recover();
  assert.equal((await account(user)).remaining, 50);
  const [job] = await db
    .select()
    .from(imageJobs)
    .where(eq(imageJobs.id, winner.value));
  assert.equal(job?.payload, null);
});

void test("two workers call the provider once and commit one private result", async (t) => {
  const { runJob } = await import("./jobs");
  const { utapi } = await import("src/server/uploadthing");
  const user = crypto.randomUUID();
  const id = crypto.randomUUID();
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: [{ b64_json: "YQ==" }] }),
  );
  const upload = t.mock.method(utapi, "uploadFiles", async () => ({
    data: { key: "test-key", ufsUrl: "https://test.ufs.sh/f/test-key" },
  }));
  await submit(user, { ...input, id });
  await Promise.all([runJob(id), runJob(id)]);
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(upload.mock.callCount(), 1);
  const [job] = await db.select().from(imageJobs).where(eq(imageJobs.id, id));
  assert.equal(job?.status, "completed");
  assert.equal(job?.payload, null);
  assert.equal((await account(user)).remaining, 960);
});

void test("a caller cannot exhaust the pending device pool", async () => {
  const caller = crypto.randomUUID();
  for (let i = 0; i < 10; i++) assert.ok(await startDevice(caller));
  assert.equal(await startDevice(caller), null);
  assert.ok(await startDevice(crypto.randomUUID()));
});
void test("a claimed job cannot be cancelled for a refund", async () => {
  const id = crypto.randomUUID();
  const user = crypto.randomUUID();
  await submit(user, { ...input, id });
  await db
    .update(imageJobs)
    .set({ status: "running" })
    .where(eq(imageJobs.id, id));
  await assert.rejects(statusFor(id, user, "DELETE"), { status: 409 });
  assert.equal((await account(user)).remaining, 960);
  assert.ok(await finish(id, "failed"));
  assert.equal((await account(user)).remaining, 1000);
});

void test("public clients cannot read device codes or job payloads", async () => {
  await client.begin(async (tx) => {
    await tx`set local role pg_read_all_data`;
    const [policies] = await tx`
      select row_security_active('public."ai-thing_image_device"') as devices,
             row_security_active('public."ai-thing_image_job"') as jobs`;
    assert.ok(policies?.devices && policies.jobs);
    assert.equal((await tx`select 1 from "ai-thing_image_device"`).length, 0);
    assert.equal((await tx`select 1 from "ai-thing_image_job"`).length, 0);
  });
});

void test("account identity survives reconnects and separates users", async () => {
  const first = await account(userId);
  assert.equal((await account(userId)).accountId, first.accountId);
  assert.notEqual((await account(crypto.randomUUID())).accountId, first.accountId);
  assert.notEqual(first.accountId, userId);
});

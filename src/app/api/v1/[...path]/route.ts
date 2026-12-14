import { after } from "next/server";
import { z } from "zod";
import { env } from "src/env";
import { deviceFor, revoke, startDevice } from "src/server/hosted/devices";
import {
  account,
  inputSchema,
  recover,
  RequestError,
  runJob,
  statusFor,
  submit,
} from "src/server/hosted/jobs";

export const maxDuration = 300;
function reply(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function handle(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const route = path.join("/");
  const method = request.method;
  try {
    if (route === "recover" && method === "GET") {
      if (
        !env.CRON_SECRET ||
        request.headers.get("authorization") !== "Bearer " + env.CRON_SECRET
      )
        return reply({}, 401);
      await recover();
      return reply({ ok: true });
    }
    if (route === "auth/device" && method === "POST") {
      const device = await startDevice(
        request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ??
          "local",
      );
      return device ? reply(device) : reply({}, 429);
    }
    const device = await deviceFor(request);
    if (!device) return reply({}, 401);
    if (route === "auth/revoke" && method === "POST") {
      await revoke(device.digest);
      return reply({ ok: true });
    }
    if (!device.userId) return reply({ pending: true }, 403);
    if (route === "account" && method === "GET")
      return reply(await account(device.userId));
    if (route === "generations" && method === "POST") {
      const length = Number(request.headers.get("content-length"));
      if (!length || length > 4200000) return reply({}, 413);
      const input = inputSchema.safeParse(
        await request.json().catch(() => null),
      );
      if (!input.success) return reply({}, 400);
      const id = await submit(device.userId, input.data);
      after(() => runJob(id));
      return reply({ id }, 202);
    }
    if (
      path.length === 2 &&
      path[0] === "generations" &&
      (method === "GET" || method === "DELETE")
    ) {
      const id = z.string().uuid().safeParse(path[1]);
      if (!id.success) return reply({}, 400);
      const job = await statusFor(id.data, device.userId, method);
      if (job.status === "queued") after(() => runJob(job.id));
      return reply(job);
    }
    return reply({}, 404);
  } catch (error) {
    if (error instanceof RequestError)
      return reply({ error: error.message }, error.status);
    return reply({}, 500);
  }
}
export { handle as GET, handle as POST, handle as DELETE };

import Link from "next/link";
import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { Button } from "src/components/ui/button";
import { Input } from "src/components/ui/input";
import { approveDevice } from "src/server/hosted/devices";

async function connect(data: FormData) {
  "use server";
  const { userId } = await auth();
  if (!userId) redirect("/connect");
  const code = data.get("code");
  const connected =
    typeof code === "string" && (await approveDevice(code, userId));
  redirect(connected ? "/connect?connected=1" : "/connect?invalid=1");
}

export default async function Connect({
  searchParams,
}: {
  searchParams: Promise<{ invalid?: string; connected?: string }>;
}) {
  const user = await currentUser();
  const { invalid, connected } = await searchParams;
  return (
    <main className="m-auto max-w-md space-y-5 p-8">
      <h1 className="text-2xl font-semibold">Connect AI Thing</h1>
      {connected ? (
        <p>Connected. Return to AI Thing to finish setup.</p>
      ) : (
        <form action={connect} className="space-y-5">
          <p>
            Signed in as{" "}
            {user?.primaryEmailAddress?.emailAddress ?? user?.username}.
          </p>
          <p>
            This environment and its agents will be able to view your balance
            and spend your image credits for 90 days. Only enter a code from an
            environment you trust.
          </p>
          <label className="block space-y-2">
            <span>Code from AI Thing</span>
            <Input
              name="code"
              required
              autoComplete="off"
              placeholder="XXXX-XXXX-XXXX"
            />
          </label>
          {invalid && (
            <p role="alert">Invalid or expired code. Start sign-in again.</p>
          )}
          <div className="flex items-center gap-5">
            <Button type="submit">Connect environment</Button>
            <Link href="/">Cancel</Link>
          </div>
        </form>
      )}
    </main>
  );
}

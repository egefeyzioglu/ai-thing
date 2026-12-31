import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";

export function SignInDeadline({ auth }: { auth: ProviderAuthState | null }) {
  const gt = useGT();
  if (auth?.phase !== "waiting" || !auth.expiresAt) return null;
  const time = new Date(auth.expiresAt).toLocaleTimeString(undefined, { timeStyle: "short" });
  return (
    <span className="text-xs text-muted-foreground">{gt`Sign-in expires at ${{ time }}.`}</span>
  );
}

export function SignInFailure({ message }: { message: string | null }) {
  const gt = useGT();
  return (
    <span role="alert" className="text-destructive [overflow-wrap:anywhere]">
      {message?.trim() || gt`Sign-in failed. Try again.`}
    </span>
  );
}

export function DeviceCodeButton({
  code,
  disabled,
  onOpen,
  size,
}: {
  code: string;
  disabled: boolean;
  onOpen: () => void;
  size: "xs" | "sm";
}) {
  const [failed, setFailed] = useState(false);
  const { copyToClipboard } = useCopyToClipboard({
    onError: () => setFailed(true),
    onCopy: () => setFailed(false),
  });
  return (
    <>
      <Button
        size={size}
        disabled={disabled}
        onClick={() => {
          // Both operations need the original click in a web browser.
          copyToClipboard(code, undefined);
          onOpen();
        }}
      >
        <T>Copy code and open browser</T>
      </Button>
      {failed ? (
        <span role="alert" className="text-xs text-destructive">
          <T>Couldn’t copy the code. Enter it manually in your browser.</T>
        </span>
      ) : null}
    </>
  );
}

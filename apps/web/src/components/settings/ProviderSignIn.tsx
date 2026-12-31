import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { textDirection } from "../../textDirection";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";

export function SignInDeadline({ auth }: { auth: ProviderAuthState | null }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  if (auth?.phase !== "waiting" || !auth.expiresAt) return null;
  const time = formatShortTimestamp(auth.expiresAt, timestampFormat);
  if (!time) return null;
  const text = gt`Sign-in expires at ${{ time }}.`;
  return (
    <span dir={textDirection(text)} className="text-xs text-muted-foreground">
      {text}
    </span>
  );
}

export function SignInFailure({ message }: { message: string | null }) {
  const gt = useGT();
  const text = message?.trim() || gt`Sign-in failed. Try again.`;
  return (
    <span
      role="alert"
      dir={textDirection(text)}
      className="text-destructive [overflow-wrap:anywhere]"
    >
      {text}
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
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const { copyToClipboard } = useCopyToClipboard({
    onError: () => setFailed(true),
    onCopy: () => setFailed(false),
  });
  const copyError = failed ? gt`Couldn’t copy the code. Enter it manually in your browser.` : null;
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
      {copyError ? (
        <span role="alert" dir={textDirection(copyError)} className="text-xs text-destructive">
          {copyError}
        </span>
      ) : null}
    </>
  );
}

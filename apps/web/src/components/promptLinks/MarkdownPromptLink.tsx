import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";

/** A prompt link written in chat. It opens its draft here instead of asking the OS for an app. */
export function MarkdownPromptLink(props: {
  readonly href: string;
  readonly appPath: string;
  readonly className?: string | undefined;
  readonly children?: ReactNode;
}) {
  const router = useRouter();
  return (
    <a
      href={props.href}
      className={props.className}
      onClick={(event) => {
        event.preventDefault();
        // router.navigate would reserialize the prompt query before history keeps it.
        router.history.push(props.appPath);
      }}
    >
      {props.children}
    </a>
  );
}

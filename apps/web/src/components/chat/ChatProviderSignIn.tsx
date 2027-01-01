import { readCodexSetupMode } from "@t3tools/client-runtime/provider-instance-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { CodexSetupSection } from "../settings/CodexSetupSection";
import { ProviderAuthenticationSection } from "../settings/ProviderAuthenticationSection";

export default function ChatProviderSignIn({
  environmentId,
  environmentLabel,
  provider,
}: {
  environmentId: EnvironmentId;
  environmentLabel: string;
  provider: ServerProvider;
}) {
  const instanceId = provider.instanceId;
  const managed = useEnvironmentSettings(
    environmentId,
    (settings) =>
      provider.driver === "codex" &&
      readCodexSetupMode(settings.providerInstances[instanceId]?.config) === "managed",
  );
  return managed ? (
    <CodexSetupSection
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider}
      mode="managed"
      enabled
    />
  ) : (
    <ProviderAuthenticationSection
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      instanceId={instanceId}
      provider={provider}
      compactFailure
      readOnly={false}
    />
  );
}

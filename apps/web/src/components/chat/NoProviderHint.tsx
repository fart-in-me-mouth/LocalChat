import type { ServerProvider } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";

import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
} from "../../providerInstances";

/** Under the home composer when no account is connected: points to where one is added. */
export function NoProviderHint({
  providerStatuses,
  catalogKnown,
}: {
  readonly providerStatuses: ReadonlyArray<ServerProvider>;
  readonly catalogKnown: boolean;
}) {
  if (!catalogKnown) return null;
  const connected = deriveProviderInstanceEntries(providerStatuses as ServerProvider[]).some(
    (entry) => entry.enabled && isProviderInstancePickerReady(entry),
  );
  if (connected) return null;
  return (
    <p className="mt-3 text-center text-muted-foreground text-xs" data-testid="no-provider-hint">
      <T>Connect an account in </T>
      <Link to="/settings/providers" className="underline underline-offset-2 hover:text-foreground">
        <T>Settings → Models & accounts</T>
      </Link>
      <T> to start chatting</T>
    </p>
  );
}

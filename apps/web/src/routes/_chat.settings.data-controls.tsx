import { createFileRoute } from "@tanstack/react-router";

import { DataControlsSettingsPanel } from "../components/settings/DataControlsSettings";

export const Route = createFileRoute("/_chat/settings/data-controls")({
  component: DataControlsSettingsPanel,
});

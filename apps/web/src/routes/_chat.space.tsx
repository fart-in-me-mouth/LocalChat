import { createFileRoute } from "@tanstack/react-router";

import { SpaceWorkspace } from "../localchat/space/SpaceWorkspace";

function SpacePage() {
  return <SpaceWorkspace />;
}

export const Route = createFileRoute("/_chat/space")({
  component: SpacePage,
});

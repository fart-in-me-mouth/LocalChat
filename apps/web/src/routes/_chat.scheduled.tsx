import { createFileRoute } from "@tanstack/react-router";

import { ScheduledWorkspace } from "../localchat/scheduled/ScheduledWorkspace";

function ScheduledPage() {
  return <ScheduledWorkspace />;
}

export const Route = createFileRoute("/_chat/scheduled")({
  component: ScheduledPage,
});

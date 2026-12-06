import { createFileRoute, redirect } from "@tanstack/react-router";

// Usage and limits live on their own page; this entry lets the settings navigation link to it.
export const Route = createFileRoute("/_chat/settings/usage")({
  beforeLoad: () => {
    throw redirect({ to: "/usage", replace: true });
  },
});

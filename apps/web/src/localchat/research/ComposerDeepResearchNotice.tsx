import { useNavigate } from "@tanstack/react-router";

import { useComposerModes } from "../chat/stores";
import { DeepResearchReadinessBanner } from "./DeepResearchPanel";

/** Says what Deep Research can reach from this composer, while the mode is on. */
export function ComposerDeepResearchNotice(props: {
  readonly modeKey: string;
  readonly scope: string;
  readonly threadId: string | null;
  readonly className?: string;
}) {
  const navigate = useNavigate();
  const on = useComposerModes(
    (state) => state.byKey[props.modeKey]?.includes("Deep research") === true,
  );
  if (!on) return null;
  return (
    <DeepResearchReadinessBanner
      scope={props.scope}
      threadId={props.threadId ?? undefined}
      onOpenPlugins={() => void navigate({ to: "/plugins" })}
      className={props.className}
    />
  );
}

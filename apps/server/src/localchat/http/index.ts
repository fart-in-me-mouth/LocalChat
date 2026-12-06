import * as Layer from "effect/Layer";

import { authHttpLayer } from "../auth/http.ts";
import * as Artifacts from "./artifacts.ts";
import { deepResearchHttpLayer } from "../research/deepResearch.ts";
import { globalSearchHttpLayer } from "../search/globalSearch.ts";
import { stylesHttpLayer } from "../styles/styles.ts";
import * as Core from "./core.ts";
import * as Plugins from "./plugins.ts";
import * as Scheduled from "./scheduled.ts";
import * as Sources from "./sources.ts";
import * as Variants from "./variants.ts";

/** Every LocalChat API route except the library's, which predates this layout. */
export const layer = Layer.mergeAll(
  authHttpLayer,
  Core.layer,
  Sources.layer,
  Artifacts.layer,
  Plugins.layer,
  Variants.layer,
  Scheduled.layer,
  stylesHttpLayer,
  globalSearchHttpLayer,
  deepResearchHttpLayer,
);

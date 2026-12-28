/** Central check registry. New checks plug in here — the runner needs no changes. */
import type { Check } from "./types.ts";
import { secretChecks } from "./secrets.ts";
import { authChecks } from "./auth.ts";
import { supabaseChecks } from "./supabase.ts";
import { headerChecksList } from "./headers.ts";
import { seoChecks } from "./seo.ts";
import { errorChecks } from "./errors.ts";
import { simulationChecks } from "./simulations.ts";
import { surgeChecks } from "./surge.ts";
import { agentChecks } from "./agents.ts";
import { commercialChecks } from "./commercial.ts";

export const registry: Check[] = [
  ...secretChecks,
  ...authChecks,
  ...supabaseChecks,
  ...headerChecksList,
  ...seoChecks,
  ...agentChecks,
  ...errorChecks,
  ...simulationChecks,
  ...surgeChecks,
  // Packs: scored on their own, never in the launch grade (lib/scanner.ts buildPacks).
  ...commercialChecks,
];

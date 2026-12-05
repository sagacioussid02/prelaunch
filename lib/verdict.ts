/**
 * One plain-language launch verdict for a scan (issue #62).
 *
 * Reports used to say "No blockers" next to a grade D and "Work through
 * the fixes below before launch", while the legend called warnings "Fix as
 * time allows", so people couldn't tell whether to launch. The verdict now
 * answers that one question, and the grade is described as polish:
 *
 * - Any blocker: not ready. Blockers are the security and breakage issues.
 * - Browser checks didn't run: no verdict yet, whatever the grade.
 * - No blockers and a grade of D or better: ready to launch. Warnings and
 *   info are polish; a D says there is a lot of it, not that launch is
 *   unsafe, and the verdict says so in words.
 * - No blockers but an F (nine or more warnings' worth of points): not
 *   ready yet. That much polish debt is a launch risk on its own, and
 *   "ready" next to an F contradicts itself.
 *
 * Pure, so the report, tests and any other surface can share it.
 */

/** Lowest score (grade D) that can be called ready to launch when nothing blocks it. */
export const LAUNCH_READY_SCORE = 60;

export type VerdictTone = "ok" | "warn" | "bad";

export interface LaunchVerdict {
  /** True only when the scan is complete, has no blockers and grades D or better */
  ready: boolean;
  tone: VerdictTone;
  /** One line, e.g. "Ready to launch, with 3 polish items" */
  headline: string;
  /** Optional second sentence that explains the headline (the grade, what didn't run) */
  detail?: string;
}

export interface VerdictInput {
  blockers: number;
  warnings: number;
  info: number;
  score: number;
  grade: string;
  /** Set when the browser checks couldn't run (ScanResult.partial) */
  partial?: string;
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function launchVerdict(v: VerdictInput): LaunchVerdict {
  const polish = v.warnings + v.info;
  if (v.blockers > 0) {
    return {
      ready: false,
      tone: "bad",
      headline: `Not ready to launch: ${plural(v.blockers, "blocker")} to fix first`,
      detail:
        polish > 0
          ? `Fix the ${v.blockers === 1 ? "blocker" : "blockers"} below before launch. The ${plural(polish, "other item")} ${polish === 1 ? "is" : "are"} polish and can wait.`
          : `Fix the ${v.blockers === 1 ? "blocker" : "blockers"} below before launch.`,
    };
  }
  if (v.partial) {
    return {
      ready: false,
      tone: "warn",
      headline: "No launch verdict yet: the browser checks didn't run",
      detail: "Nothing blocks a launch in the HTTP checks that did run. Rescan to cover page loads, mobile layout and user journeys.",
    };
  }
  if (v.score < LAUNCH_READY_SCORE) {
    return {
      ready: false,
      tone: "warn",
      headline: `Not ready yet: no blockers, but ${plural(polish, "smaller issue")} add up to a grade ${v.grade}`,
      detail: "None of them stops a launch alone, but together they will. Fix the top few below, then rescan.",
    };
  }
  if (polish === 0) {
    return { ready: true, tone: "ok", headline: "Ready to launch 🚀 Nothing to fix." };
  }
  return {
    ready: true,
    tone: "ok",
    headline: `Ready to launch 🚀 with ${plural(polish, "polish item")}`,
    detail:
      v.score < 70
        ? `Nothing blocks a launch. The grade ${v.grade} comes from warnings, which are worth fixing in your first week.`
        : "Nothing blocks a launch. The warnings and info below are worth fixing after launch.",
  };
}

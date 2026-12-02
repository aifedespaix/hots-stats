import {
  PROMOTION_MAX_NEW_SIGNATURES,
  PROMOTION_MAX_OCCURRENCE_RATIO,
  PROMOTION_MIN_BETA_PLAYERS,
  PROMOTION_MIN_EXPOSURE_HOURS,
  PROMOTION_MIN_OCCURRENCES_FOR_RATIO,
} from "../constants";

/**
 * Pure half of the release gate (`GET /_internal/releases/compare`, services/release-gate.service.ts,
 * enforced by .github/workflows/promote-daemon.yml): given the numbers the service measured, is the
 * beta promotable to stable? Thresholds are the `PROMOTION_*` constants (constants.ts); every check
 * that fails is listed, so the workflow log says *why* (and `force` is a conscious override).
 */

export interface ReleaseWindowStats {
  daemonVersion: string;
  /** Distinct players seen running this release during the comparison window. */
  activePlayers: number;
  /** Error occurrences this release reported during the window (daemon_error_daily_counts). */
  occurrences: number;
  /** `occurrences / activePlayers`, null without active players. */
  occurrencesPerActivePlayer: number | null;
}

export interface NewSignature {
  /** errorType + message with digits normalised: the fingerprint minus its replay hash. */
  signature: string;
  errorType: string;
  errorMessage: string;
  occurrences: number;
  affectedPlayers: number;
  firstOccurredAt: string;
}

export interface ReleaseGateInput {
  beta: ReleaseWindowStats & {
    /** Distinct players ever seen on the beta. */
    players: number;
    /** Hours since a daemon was first seen running the beta, null if never seen. */
    exposureHours: number | null;
    firstSeenAt: string | null;
    retracted: boolean;
  };
  stable: ReleaseWindowStats;
  newSignatures: NewSignature[];
}

export type ReleaseGateCheck =
  | "retracted"
  | "exposure"
  | "beta-players"
  | "new-signatures"
  | "occurrence-ratio";

export interface ReleaseGateVerdict {
  promotable: boolean;
  failures: { check: ReleaseGateCheck; message: string }[];
  /** Checks that could not be judged (not failures): e.g. no stable player to compare with. */
  warnings: string[];
  /** beta / stable occurrences per active player, null when not computable. */
  occurrenceRatio: number | null;
  thresholds: {
    minExposureHours: number;
    minBetaPlayers: number;
    maxNewSignatures: number;
    maxOccurrenceRatio: number;
    minOccurrencesForRatio: number;
  };
}

export const RELEASE_GATE_THRESHOLDS: ReleaseGateVerdict["thresholds"] = {
  minExposureHours: PROMOTION_MIN_EXPOSURE_HOURS,
  minBetaPlayers: PROMOTION_MIN_BETA_PLAYERS,
  maxNewSignatures: PROMOTION_MAX_NEW_SIGNATURES,
  maxOccurrenceRatio: PROMOTION_MAX_OCCURRENCE_RATIO,
  minOccurrencesForRatio: PROMOTION_MIN_OCCURRENCES_FOR_RATIO,
};

export function evaluatePromotion(
  input: ReleaseGateInput,
  thresholds: ReleaseGateVerdict["thresholds"] = RELEASE_GATE_THRESHOLDS,
): ReleaseGateVerdict {
  const failures: ReleaseGateVerdict["failures"] = [];
  const warnings: string[] = [];
  const { beta, stable } = input;

  if (beta.retracted) {
    failures.push({ check: "retracted", message: `v${beta.daemonVersion} a été retirée : elle ne peut pas être promue.` });
  }

  if (beta.exposureHours === null || beta.exposureHours < thresholds.minExposureHours) {
    const ran = beta.exposureHours === null ? "n'a jamais été vue" : `ne tourne que depuis ${Math.floor(beta.exposureHours)} h`;
    failures.push({
      check: "exposure",
      message: `v${beta.daemonVersion} ${ran} (minimum ${thresholds.minExposureHours} h).`,
    });
  }

  if (beta.players < thresholds.minBetaPlayers) {
    failures.push({
      check: "beta-players",
      message: `${beta.players} joueur(s) sur v${beta.daemonVersion} (minimum ${thresholds.minBetaPlayers}).`,
    });
  }

  if (input.newSignatures.length > thresholds.maxNewSignatures) {
    const listed = input.newSignatures
      .slice(0, 5)
      .map((s) => `[${s.errorType}] ${s.errorMessage.slice(0, 120)} (${s.occurrences}x, ${s.affectedPlayers} joueur(s))`)
      .join(" ; ");
    failures.push({
      check: "new-signatures",
      message: `v${beta.daemonVersion} introduit ${input.newSignatures.length} nouvelle(s) erreur(s) (maximum ${thresholds.maxNewSignatures}) : ${listed}`,
    });
  }

  let occurrenceRatio: number | null = null;
  const betaRate = beta.occurrencesPerActivePlayer;
  const stableRate = stable.occurrencesPerActivePlayer;
  if (betaRate !== null && stableRate !== null && stableRate > 0) {
    occurrenceRatio = betaRate / stableRate;
  }
  if (beta.occurrences >= thresholds.minOccurrencesForRatio && betaRate !== null) {
    if (stableRate === null) {
      warnings.push(
        `Aucun joueur actif sur v${stable.daemonVersion} pendant la fenêtre : taux d'erreurs non comparable.`,
      );
    } else if (stableRate === 0 || betaRate / stableRate > thresholds.maxOccurrenceRatio) {
      failures.push({
        check: "occurrence-ratio",
        message:
          `${betaRate.toFixed(2)} erreur(s) par joueur actif sur v${beta.daemonVersion} contre ` +
          `${stableRate.toFixed(2)} sur v${stable.daemonVersion} (ratio maximum ${thresholds.maxOccurrenceRatio}).`,
      });
    }
  } else if (betaRate !== null) {
    warnings.push(
      `${beta.occurrences} occurrence(s) sur la bêta : sous ${thresholds.minOccurrencesForRatio}, le ratio n'est pas jugé.`,
    );
  }

  return { promotable: failures.length === 0, failures, warnings, occurrenceRatio, thresholds };
}

/** Occurrences per active player, null without active players (pure). */
export function perActivePlayer(occurrences: number, activePlayers: number): number | null {
  return activePlayers > 0 ? occurrences / activePlayers : null;
}

import type { QuantizedMlpWeights } from '../rlMlp';

/**
 * Counterfactual Self-Play ResMLP Weights for Briscola a 5 Maestro (2400 ELO).
 * Populated by `scripts/trainBriscolaMaestroRl.ts` and installed via `scripts/installMaestroWeights.ts`.
 * When `null`, `briscolaMaestroAi.ts` seamlessly runs its full Enhanced Bayesian PIMC +
 * Exact 2/3-Trick Alpha-Beta Endgame + Deep Monte Carlo Auction/Call engine.
 */
export const BRISCOLA_MAESTRO_AUCTION_WEIGHTS: QuantizedMlpWeights | null = null;

export const BRISCOLA_MAESTRO_PLAY_Q_WEIGHTS: QuantizedMlpWeights | null = null;

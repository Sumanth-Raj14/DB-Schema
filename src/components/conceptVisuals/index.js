// Interactive visual explainers, keyed by concept id (src/learn/concepts.js).
// A concept without an entry here simply renders text-only.
import JoinsVisual from './JoinsVisual';
import KeysVisual from './KeysVisual';
import IndexesVisual from './IndexesVisual';
import NormalizationVisual from './NormalizationVisual';
import TransactionsVisual from './TransactionsVisual';

export const conceptVisuals = {
  joins: JoinsVisual,
  keys: KeysVisual,
  indexes: IndexesVisual,
  normalization: NormalizationVisual,
  transactions: TransactionsVisual,
};

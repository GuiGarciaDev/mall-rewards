import type { Metrics } from '@mall/observability';
import type { ValidationResult } from '../application/validation';

/** The outcome of each validation the worker applied, for the business dashboard (NFR-G17). */
export type ValidationOutcomes = (result: ValidationResult) => void;

export function validationOutcomes(metrics: Metrics): ValidationOutcomes {
  const validations = metrics.counter({
    name: 'purchases_validations_total',
    help: 'Invoice validations applied by the worker, by the status the purchase moved to.',
    labelNames: ['outcome'],
  });
  return (result) => {
    if (result !== 'UNCHANGED') {
      validations.inc({ outcome: result });
    }
  };
}

/**
 * Checks a value before it is written into the cell source, and the current value for
 * diagnostics. Used by the inline input boxes, the form panel and the squiggles.
 */

import type { UiValue } from './literal';
import { optionLabel } from './loose';
import type { ParamSpec } from './parser';

/** Floating-point slack for range and step checks (0.1 + 0.2 !== 0.3). */
const EPS = 1e-9;

function toNumber(value: UiValue): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return NaN;
  const t = value.trim().replace(/_/g, '');
  return t === '' ? NaN : Number(t);
}

function trim(n: number): string {
  return String(Number(n.toPrecision(12)));
}

/**
 * Returns an error message if `value` is not acceptable for `param`, or `undefined` if it is.
 * Values arrive coerced: numbers for numeric params, booleans for checkboxes, else strings.
 */
export function validateParamValue(param: ParamSpec, value: UiValue): string | undefined {
  switch (param.type) {
    case 'number':
    case 'integer':
    case 'slider': {
      const n = toNumber(value);
      if (!Number.isFinite(n)) {
        return 'Enter a number';
      }
      const integerOnly = param.type === 'integer';
      if (integerOnly && !Number.isInteger(n)) {
        return 'Enter a whole number';
      }
      const tol = EPS * Math.max(1, Math.abs(n));
      if (param.min !== undefined && n < param.min - tol) {
        return `Must be ≥ ${param.min}`;
      }
      if (param.max !== undefined && n > param.max + tol) {
        return `Must be ≤ ${param.max}`;
      }
      if (param.type === 'slider' && param.step !== undefined && param.step > 0) {
        const k = (n - (param.min ?? 0)) / param.step;
        if (Math.abs(k - Math.round(k)) > 1e-6) {
          return `Must be a step of ${param.step}${param.min ? ` from ${param.min}` : ''} (e.g. ${trim((param.min ?? 0) + Math.round(k) * param.step)})`;
        }
      }
      return undefined;
    }

    case 'boolean':
      return typeof value === 'boolean' || value === 'True' || value === 'False'
        ? undefined
        : 'Must be True or False';

    case 'date': {
      const s = String(value).trim();
      if (s === '') {
        return undefined;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        return 'Use the format YYYY-MM-DD';
      }
      const d = new Date(`${s}T00:00:00Z`);
      return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s
        ? 'Not a real calendar date'
        : undefined;
    }

    case 'dropdown': {
      if (param.allowInput) {
        return undefined;
      }
      const labels = (param.options ?? []).map(optionLabel);
      return labels.includes(optionLabel(value)) ? undefined : `Choose one of: ${labels.join(', ')}`;
    }

    case 'raw':
      return String(value).trim() === '' ? 'Enter a Python expression' : undefined;

    case 'string':
    default:
      return undefined;
  }
}

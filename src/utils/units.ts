import { Unit } from '../types/nesting';

export const UNIT_TO_MM: Record<Unit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
};

export const UNIT_LABELS: Record<Unit, string> = {
  mm: 'mm',
  cm: 'cm',
  m: 'm',
  in: 'in',
};

export function toMm(value: number, unit: Unit): number {
  if (!Number.isFinite(value)) return 0;
  return value * UNIT_TO_MM[unit];
}

export function fromMm(mm: number, unit: Unit): number {
  if (!Number.isFinite(mm)) return 0;
  return mm / UNIT_TO_MM[unit];
}

export function formatLength(mm: number, unit: Unit, decimals?: number): string {
  const val = fromMm(mm, unit);
  const d = decimals ?? (unit === 'm' ? 3 : unit === 'cm' ? 1 : unit === 'in' ? 2 : 1);
  // Strip trailing unnecessary zeros after decimal if exact, or keep clean fixed
  const rounded = Number(val.toFixed(d));
  return `${rounded.toLocaleString(undefined, { maximumFractionDigits: d })} ${unit}`;
}

export function formatArea(mm2: number, unit: Unit): string {
  if (unit === 'm') {
    const m2 = mm2 / 1_000_000;
    return `${m2.toFixed(3)} m²`;
  }
  if (unit === 'cm') {
    const cm2 = mm2 / 100;
    return `${cm2.toLocaleString(undefined, { maximumFractionDigits: 1 })} cm²`;
  }
  if (unit === 'in') {
    const in2 = mm2 / (25.4 * 25.4);
    return `${in2.toLocaleString(undefined, { maximumFractionDigits: 1 })} in²`;
  }
  return `${Math.round(mm2).toLocaleString()} mm²`;
}

export function smartDimensionLabel(mm: number, preferredUnit: Unit): string {
  if (preferredUnit === 'm' && mm < 100) {
    return `${Number((mm / 10).toFixed(2))} cm`;
  }
  return formatLength(mm, preferredUnit);
}

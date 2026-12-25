export const fields = {
  thickness: '接着層厚 mm',
  normal: '開口強度 MPa',
  shear: 'せん断強度 MPa',
  temperature: '温度 °C',
  source: '試験出典',
  range: '適用範囲',
  minimumThickness: '試験最小厚さ mm（任意）',
  maximumThickness: '試験最大厚さ mm（任意）',
  minimumC: '試験下限 °C（任意）',
  maximumC: '試験上限 °C（任意）',
};
export type Spec = Partial<Record<keyof typeof fields, string>> & {
  confirmed?: boolean;
  evidence?: 'measured' | 'synthetic' | 'reference';
};
type Peak = {
  normalMPa?: number;
  shearMPa?: number;
  normalPoint?: number[];
  shearPoint?: number[];
};
export function debond(
  spec: Spec,
  series: (Peak | undefined)[],
  blocked: boolean,
  tolerance: number,
) {
  const rows = series.map((p) => {
    if (!p || !Number.isFinite(p.normalMPa) || !Number.isFinite(p.shearMPa) || p.shearMPa! < 0)
      return null;
    return [Math.max(0, p.normalMPa!), p.shearMPa!] as const;
  });
  const b = rows.at(-1);
  function inRange(value?: string, lower?: string, upper?: string, positive = false) {
    const low = lower?.trim();
    const high = upper?.trim();
    if (!low && !high) return true;
    return Boolean(
      value?.trim() &&
        low &&
        high &&
        Number.isFinite(Number(low)) &&
        Number.isFinite(Number(high)) &&
        (!positive || Number(low) > 0) &&
        Number(low) <= Number(value) &&
        Number(value) <= Number(high),
    );
  }
  const withinTemperatureRange = inRange(spec.temperature, spec.minimumC, spec.maximumC);
  const withinThicknessRange = inRange(
    spec.thickness,
    spec.minimumThickness,
    spec.maximumThickness,
    true,
  );
  const withinTestRange = withinTemperatureRange && withinThicknessRange;
  const data =
    withinTestRange &&
    spec.source?.trim() &&
    spec.range?.trim() &&
    spec.temperature?.trim() &&
    Number.isFinite(Number(spec.temperature)) &&
    [spec.thickness, spec.normal, spec.shear].every(
      (v) => Number.isFinite(Number(v)) && Number(v) > 0,
    );
  const tail = rows.slice(-3);
  const converged =
    tail.length >= 2 &&
    Number.isFinite(tolerance) &&
    tolerance >= 0 &&
    rows.every(Boolean) &&
    tail.slice(1).every((current, i) => {
      const prior = tail[i];
      return (
        prior &&
        current &&
        current.every(
          (x, j) => Math.abs(x - prior[j]!) <= Math.max(1e-8, tolerance * Math.max(x, prior[j]!)),
        )
      );
    });
  const index =
    data && b ? Math.hypot(b[0] / Number(spec.normal), b[1] / Number(spec.shear)) : null;
  const multiplier =
    !blocked &&
    spec.confirmed &&
    converged &&
    index &&
    Number.isFinite(1 / index) &&
    Number.isFinite(index)
      ? 1 / index
      : null;
  return {
    spec,
    series,
    withinTestRange,
    withinTemperatureRange,
    withinThicknessRange,
    converged: !!converged,
    index,
    multiplier,
    factor: spec.evidence === 'measured' ? multiplier : null,
    law: 'quadratic positive-normal and shear peak envelope, proportional loading, bonded zero thickness approximation',
  };
}

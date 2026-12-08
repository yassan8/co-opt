// The fixed-width tracing kernels represent A4 through A22 on a curved base.
type EvenSurface = { radius?: unknown; conic?: unknown; coef0?: unknown; higherEven?: Record<string, number>; [field: string]: unknown };

export function needsEvenPolynomial(surface: EvenSurface, mode: string) {
  if (mode !== 'even') return false;
  if (Number(surface.coef0) || surface.higherEven) return true;
  const radius = Number(surface.radius);
  if (Number.isFinite(radius) && radius !== 0) return false;
  for (let i=1; i<=10; i++) if (Number(surface['coef'+i])) return true;
  return false;
}

export function usesEvenPolynomial(row: EvenSurface) {
  return String(row?.surfType ?? row?.type).toLowerCase() === 'aspheric even' && needsEvenPolynomial(row, 'even');
}

/** Vertex curvature including the second-order deformation, in inverse millimetres. */
export function vertexCurvature(surface: EvenSurface) {
  const radius = Number(surface.radius);
  return (Number.isFinite(radius) && radius !== 0 ? 1/radius : 0) + 2*(Number(surface.coef0) || 0);
}

/** Conic base plus sum(A_n r^n), or its radial derivative. A planar base has zero curvature. */
export function evenPolynomialAt(r: number, surface: EvenSurface, derivative = false) {
  const radius = Number(surface.radius);
  const c = Number.isFinite(radius) && radius !== 0 ? 1/radius : 0;
  const root = Math.sqrt(1 - (1 + (Number(surface.conic) || 0))*(c*r)**2);
  let result = derivative ? c*r/root : c*r*r/(1+root);
  const power = (order: number) => derivative ? order * r**(order-1) : r**order;
  for (let i=0; i<=10; i++) {
    const value = Number(surface['coef'+i]);
    if (value) result += value*power(2*i+2);
  }
  for (const [order,value] of Object.entries(surface.higherEven ?? {})) {
    if (value) result += value*power(Number(order));
  }
  return result;
}

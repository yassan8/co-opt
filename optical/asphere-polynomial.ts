export type AsphereParity = 'even' | 'odd';
type PolynomialSurface = { radius?: unknown; conic?: unknown; coef0?: unknown; higherEven?: Record<string, number>; higherOdd?: Record<string, number>; [field: string]: unknown };

export function polynomialFamily(surface: PolynomialSurface): AsphereParity | undefined {
  switch (String(surface?.surfType ?? surface?.type).toLowerCase()) {
    case 'aspheric odd': return 'odd';
    case 'aspheric even': return 'even';
  }
}

export function coefficientOrder(family: AsphereParity, slot: number) {
  return 2 * slot + (family === 'odd' ? 1 : 2);
}

export function higherTermsKey(family: AsphereParity) {
  return family === 'odd' ? 'higherOdd' : 'higherEven';
}

export function setPolynomialCoefficient(surface: PolynomialSurface, order: number, value: number) {
  const family = order % 2 ? 'odd' : 'even';
  const slot = (order - coefficientOrder(family, 0)) / 2;
  if (slot <= 10) {
    surface['coef'+slot] = value;
    return;
  }
  const key = higherTermsKey(family);
  if (value) (surface[key] ??= {})[order] = value;
  else if (surface[key]) {
    delete surface[key][order];
    if (!Object.keys(surface[key]).length) delete surface[key];
  }
}

export function needsFullPolynomial(surface: PolynomialSurface, mode: string) {
  if (mode !== 'even' && mode !== 'odd') return false;
  if ((mode === 'even' && Number(surface.coef0)) || surface[higherTermsKey(mode)]) return true;
  const radius = Number(surface.radius);
  if (Number.isFinite(radius) && radius !== 0) return false;
  for (let i=1; i<=10; i++) if (Number(surface['coef'+i])) return true;
  return false;
}

export function usesFullPolynomial(row: PolynomialSurface) {
  const mode = polynomialFamily(row);
  return !!mode && needsFullPolynomial(row, mode);
}

/** Vertex curvature including the second-order deformation, in inverse millimetres. */
export function vertexCurvature(surface: PolynomialSurface) {
  const radius = Number(surface.radius);
  return (Number.isFinite(radius) && radius !== 0 ? 1/radius : 0) + 2*(Number(surface.coef0) || 0);
}

/** Conic base plus sum(A_n r^n), or its radial derivative. A planar base has zero curvature. */
export function polynomialAt(r: number, surface: PolynomialSurface, mode: string, derivative = false) {
  const radius = Number(surface.radius);
  const c = Number.isFinite(radius) && radius !== 0 ? 1/radius : 0;
  const root = Math.sqrt(1 - (1 + (Number(surface.conic) || 0))*(c*r)**2);
  let result = derivative ? c*r/root : c*r*r/(1+root);
  const power = (order: number) => derivative ? order * r**(order-1) : r**order;
  const parity = mode === 'odd' ? 'odd' : 'even';
  for (let i=parity === 'even' ? 0 : 1; i<=10; i++) {
    const value = Number(surface['coef'+i]);
    if (value) result += value*power(coefficientOrder(parity,i));
  }
  for (const [order,value] of Object.entries(surface[higherTermsKey(parity)] ?? {})) {
    if (value) result += value*power(Number(order));
  }
  return result;
}

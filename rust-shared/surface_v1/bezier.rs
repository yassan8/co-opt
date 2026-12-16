//! Restriction to each nonempty span by repeated affine knot interpolation.
//! Homogeneous subdivision preserves both the rational surface and, for
//! positive weights, the convex hull enclosure used to reject ray misses.
use super::{
    design::invalid,
    forward::Dual as D,
    intersect::Range,
    nurbs::{Axis, Net},
    Result,
};
pub type H = [f64; 4];
pub type C = [f64; 3];
pub fn plus(a: C, b: C) -> C {
    std::array::from_fn(|i| a[i] + b[i])
}
pub fn minus(a: C, b: C) -> C {
    std::array::from_fn(|i| a[i] - b[i])
}
pub fn times(a: C, t: f64) -> C {
    a.map(|x| x * t)
}
pub fn dot(a: C, b: C) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn length(a: C) -> f64 {
    dot(a, a).sqrt()
}
fn matrix(ax: &Axis, s: usize) -> Vec<[f64; 6]> {
    let p = ax.degree;
    let k = &ax.knots;
    (0..=p)
        .map(|r| {
            let mut a = [[0.; 6]; 6];
            for i in 0..=p {
                a[i][i] = 1.
            }
            for t in 1..=p {
                let x = k[s + usize::from(t > p - r)];
                for i in (t..=p).rev() {
                    let j = s - p + i;
                    let f = (x - k[j]) / (k[s + i + 1 - t] - k[j]);
                    for col in 0..=p {
                        a[i][col] = a[i - 1][col] * (1. - f) + a[i][col] * f
                    }
                }
            }
            a[p]
        })
        .collect()
}
#[derive(Clone)]
pub struct Cell {
    pub u: [f64; 2],
    pub v: [f64; 2],
    pub n: usize,
    pub m: usize,
    pub cp: Vec<H>,
    pub lo: C,
    pub hi: C,
}
impl Net {
    pub fn cells<const N: usize>(&self, p: &[D<N>]) -> Result<Vec<Cell>> {
        let rows = self
            .u
            .spans
            .iter()
            .map(|&i| (i, matrix(&self.u, i)))
            .collect::<Vec<_>>();
        let (n, m) = (self.u.degree + 1, self.v.degree + 1);
        let mut cells = Vec::with_capacity(rows.len() * self.v.spans.len());
        for &j in &self.v.spans {
            let by = matrix(&self.v, j);
            for (i, bx) in &rows {
                let start = (j - self.v.degree) * self.u.count + *i - self.u.degree;
                let mut max = f64::NEG_INFINITY;
                for l in 0..m {
                    for k in 0..n {
                        max = max.max(p[self.points[start + k + l * self.u.count][3]].x);
                    }
                }
                let mut temp = vec![[0.; 4]; n * m];
                for l in 0..m {
                    for k in 0..n {
                        let q = self.points[start + k + l * self.u.count];
                        let w = (p[q[3]].x - max).exp();
                        if w <= 0. {
                            return Err(invalid("Spline weight dynamic range exceeds FP64"));
                        }
                        let a = [p[q[0]].x * w, p[q[1]].x * w, p[q[2]].x * w, w];
                        for t in 0..n {
                            for c in 0..4 {
                                temp[l * n + t][c] += a[c] * bx[t][k]
                            }
                        }
                    }
                }
                let mut cp = vec![[0.; 4]; n * m];
                for y in 0..m {
                    for x in 0..n {
                        for l in 0..m {
                            for c in 0..4 {
                                cp[y * n + x][c] += temp[l * n + x][c] * by[y][l]
                            }
                        }
                    }
                }
                cells.push(Cell::new(self.u.interval(*i), self.v.interval(j), n, m, cp))
            }
        }
        Ok(cells)
    }
}
impl Cell {
    fn new(u: [f64; 2], v: [f64; 2], n: usize, m: usize, cp: Vec<H>) -> Self {
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for p in &cp {
            for i in 0..3 {
                let a = p[i] / p[3];
                lo[i] = lo[i].min(a);
                hi[i] = hi[i].max(a);
            }
        }
        Self {
            u,
            v,
            n,
            m,
            cp,
            lo,
            hi,
        }
    }
    pub fn near(&self, o: C, d: C, r: Range) -> Option<f64> {
        let (mut a, mut b) = (r.lo, r.hi);
        for i in 0..3 {
            let eps =
                1e-12 + 16. * f64::EPSILON * (self.lo[i].abs() + self.hi[i].abs() + o[i].abs());
            let l = self.lo[i] - o[i] - eps;
            let h = self.hi[i] - o[i] + eps;
            if d[i] == 0. {
                if l > 0. || h < 0. {
                    return None;
                }
            } else {
                let (l, h) = (l / d[i], h / d[i]);
                a = a.max(l.min(h));
                b = b.min(l.max(h));
                if a > b {
                    return None;
                }
            }
        }
        Some(a)
    }
    // A sufficient injectivity test for the two polynomial ray equations.
    // Every Jacobian column lies in the convex hull of its forward differences.
    // If their image under the midpoint inverse lies within a row sum of one
    // of identity, two distinct roots cannot share this cell.
    pub fn test(&self, o: C, d: C) -> Option<bool> {
        let k = (0..3)
            .max_by(|&i, &j| d[i].abs().total_cmp(&d[j].abs()))
            .unwrap();
        let mut a = [f64::INFINITY; 2];
        let mut b = [f64::NEG_INFINITY; 2];
        let f = self
            .cp
            .iter()
            .map(|p| {
                std::array::from_fn::<_, 2, _>(|q| {
                    let i = (k + q + 1) % 3;
                    let val = (p[i] - p[3] * o[i]) * d[k] - (p[k] - p[3] * o[k]) * d[i];
                    a[q] = a[q].min(val);
                    b[q] = b[q].max(val);
                    val
                })
            })
            .collect::<Vec<_>>();
        let tol = 1e-12 * (1. + length(o));
        if (0..2).any(|i| a[i] > tol || b[i] < -tol) {
            return None;
        }
        let mut lo = [[f64::INFINITY; 2]; 2];
        let mut hi = [[f64::NEG_INFINITY; 2]; 2];
        for l in 0..self.m {
            for i in 0..self.n {
                let pos = l * self.n + i;
                for (q, offset, count) in [(0, 1, self.n), (1, self.n, self.m)] {
                    if (q == 0 && i + 1 == self.n) || (q == 1 && l + 1 == self.m) {
                        continue;
                    }
                    for row in 0..2 {
                        let v = (f[pos + offset][row] - f[pos][row]) * (count - 1) as f64;
                        lo[row][q] = lo[row][q].min(v);
                        hi[row][q] = hi[row][q].max(v)
                    }
                }
            }
        }
        let mid = |i: usize, j: usize| 0.5 * (lo[i][j] + hi[i][j]);
        let (a, b, c, d) = (mid(0, 0), mid(0, 1), mid(1, 0), mid(1, 1));
        let det = a * d - b * c;
        if det == 0. {
            return Some(false);
        }
        let size = |i: usize| (hi[i][0] - lo[i][0] + (hi[i][1] - lo[i][1])) * 0.5;
        Some(
            (d.abs() * size(0) + b.abs() * size(1)).max(c.abs() * size(0) + a.abs() * size(1))
                < 0.98 * det.abs(),
        )
    }
    fn split(&self, vertical: bool) -> [Self; 2] {
        let mut cp = [self.cp.clone(), self.cp.clone()];
        let (count, fans) = if vertical {
            (self.m, self.n)
        } else {
            (self.n, self.m)
        };
        let index = |j, i| {
            if vertical {
                i * self.n + j
            } else {
                j * self.n + i
            }
        };
        for j in 0..fans {
            let mut f = (0..count).map(|i| self.cp[index(j, i)]).collect::<Vec<_>>();
            for k in 1..count {
                for i in 0..count - k {
                    f[i] = std::array::from_fn(|axis| 0.5 * (f[i][axis] + f[i + 1][axis]))
                }
                cp[0][index(j, k)] = f[0];
                cp[1][index(j, count - 1 - k)] = f[count - 1 - k];
            }
        }
        let mut it = cp.into_iter().enumerate();
        std::array::from_fn(|_| {
            let (side, net) = it.next().unwrap();
            let (mut u, mut v) = (self.u, self.v);
            let interval = if vertical { &mut v } else { &mut u };
            interval[1 - side] = 0.5 * (interval[0] + interval[1]);
            Self::new(u, v, self.n, self.m, net)
        })
    }
    pub fn children(&self) -> impl Iterator<Item = Self> {
        self.split(false).into_iter().flat_map(|p| p.split(true))
    }
}

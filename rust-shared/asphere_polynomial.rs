use serde_json::Value;

fn number(v: Option<&Value>) -> f64 {
    v.and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
        .filter(|n| n.is_finite()).unwrap_or(0.0)
}

fn is_family(row: &Value, family: &str) -> bool {
    row.get("surfType").or_else(|| row.get("type")).and_then(Value::as_str)
        .is_some_and(|s| s.eq_ignore_ascii_case(family))
}

pub fn vertex_radius(row: &Value, base: f64) -> f64 {
    let a2 = number(row.get("coef0"));
    if !is_family(row, "Aspheric even") || a2 == 0.0 { return base; }
    let c = if base.is_finite() && base != 0.0 { 1.0/base } else { 0.0 };
    1.0/(c + 2.0*a2)
}

pub fn terms(row: &Value) -> Vec<f64> {
    let mut result = Vec::new();
    let odd = is_family(row, "Aspheric odd");
    if !odd && !is_family(row, "Aspheric even") { return result; }
    let a2 = number(row.get("coef0"));
    if !odd && a2 != 0.0 { result.extend([2.0, a2]); }
    if let Some(map) = row.get(if odd { "higherOdd" } else { "higherEven" }).and_then(Value::as_object) {
        for (order,value) in map {
            if let Ok(n) = order.parse::<u64>() {
                let a = number(Some(value));
                if n > 22 && n % 2 == u64::from(odd) && a != 0.0 { result.extend([n as f64, a]); }
            }
        }
    }
    result
}

pub fn has_shape(row: &Value) -> bool {
    let odd = is_family(row, "Aspheric odd");
    (odd || is_family(row, "Aspheric even")) && ((!odd && number(row.get("coef0")) != 0.0)
        || row.get(if odd { "higherOdd" } else { "higherEven" }).and_then(Value::as_object).is_some_and(|map| !map.is_empty())
        || (1..=10).any(|i| number(row.get(format!("coef{i}"))) != 0.0))
}

// The 24-value row header keeps its stride. Slot 23 points to a counted list
// of (order, coefficient) pairs following the last header; zero denotes no list.
pub fn pack(row: &Value, headers: &mut Vec<f64>, p: usize) {
    let pairs = terms(row);
    if !pairs.is_empty() {
        headers[p+23] = headers.len() as f64;
        headers.push(pairs.len() as f64);
        headers.extend(pairs);
    }
}

pub fn unpack(headers: &[f64], p: usize) -> &[f64] {
    let start = headers[p+23] as usize;
    if start == 0 || start >= headers.len() { return &[]; }
    let len = headers[start] as usize;
    headers.get(start+1..).and_then(|tail| tail.get(..len)).unwrap_or(&[])
}

pub fn polynomial(r: f64, terms: &[f64], derivative: bool) -> f64 {
    terms.chunks_exact(2).map(|pair| {
        let (n,a) = (pair[0],pair[1]);
        if derivative { a*n*r.powf(n-1.0) } else { a*r.powf(n) }
    }).sum()
}

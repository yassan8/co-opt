use super::{decimal::*, expr::Expr};

fn eval(s: &str) -> Res<String> {
    let e = Expr::parse(s, &["R".into(), "T".into()], true)?;
    e.eval(
        &[Some(Q::parse("-2.40")?), Some(Q::parse("0.5")?)],
        2,
        Q::integer(10),
        Q::integer(105),
    )?
    .text()
}
#[test]
fn exact_decimal_operations() {
    for (input, want) in [
        ("0.1+0.2=0.3", "1"),
        ("1/3*3", "1"),
        ("ROUND(0.145,2)", "0.15"),
        ("ROUND(-2.45,1)", "-2.5"),
        ("ROUND(15,-1)", "20"),
        ("INT(R)", "-2"),
        ("MOD(-7,3)", "2"),
        ("FLOOR(R)", "-3"),
        ("CEIL(R)", "-2"),
        ("ABS(R)", "2.4"),
        ("ROUND(1/3,5)", "0.33333"),
        ("0.0000001=0", "0"),
        ("DIGIT(T,1)", "0"),
        ("NDIGITS(T)", "2"),
        ("NDIGITS(R)", "2"),
        ("DIGITCOUNT(REF,0)", "1"),
        ("DIGIT(10,2)", "0"),
        ("NDIGITS(0)", "1"),
        ("NDIGITS(-00.0500)", "3"),
        ("DIGITCOUNT(0,0)", "1"),
        ("ALLDIFFERENT(R,T,0) && INSET(R,1,-2.4)", "1"),
        ("ALLDIFFERENT(1,1.0)", "0"),
        ("BASE + I/10", "10.2"),
        ("2^3^2", "512"),
        ("-2^2", "-4"),
        ("1.23e-5*1E5", "1.23"),
        ("IF(T>0,MIN(R,MAX(1,2)),1/0)", "-2.4"),
        ("0 && 1/0", "0"),
        ("1||1/0", "1"),
    ] {
        assert_eq!(eval(input).as_deref(), Ok(want), "{input}");
    }
    for s in [
        "DIGIT(T,0)",
        "DIGIT(T,3)",
        "1/0",
        "1/3",
        "window()",
        "t.x",
        "INSET(1)",
        "3+",
        "x",
        "1e99",
        "ROUND(1,35)",
    ] {
        assert!(eval(s).is_err(), "{s}");
    }
    assert!(Q::parse("9007199254740993")
        .unwrap()
        .optical_text()
        .is_err());
    assert!(Q::parse("2.4000").unwrap().optical_text().is_ok());
}
#[test]
fn requirement_arithmetic_keeps_previous_four_operations() {
    use crate::requirements::requirement_arithmetic as arithmetic;
    for (op, v) in [7., 3., 10., 2.5].into_iter().enumerate() {
        assert_eq!(arithmetic(op as u32, 5., 2.), v);
    }
    assert!(arithmetic(3, 1., 1e-12).is_nan());
    assert!(arithmetic(4, 1., 1.).is_nan());
    assert!(arithmetic(1, f64::INFINITY, 1.).is_nan());
}

use super::{candidate_generation_json, domain::Request, search::generate};
use serde_json::{json, Value};
fn request(rules: Value) -> Value {
    json!({"columns":[{"key":"r","kind":"radius"},{"key":"t","kind":"number"},{"key":"g","kind":"number"},{"key":"glass","kind":"material"}],
        "rows":[["12.92","2.70","26","N-BK7"],["-30.36","3.70","28.5","SILICA"]],"current":0,"rules":rules})
}
fn run(rules: Value) -> Value {
    candidate_generation_json(request(rules).to_string()).unwrap()
}
fn plan_error(rules: Value) -> String {
    candidate_generation_json(request(rules).to_string()).unwrap_err()
}
#[test]
fn manufacturing_rounding_and_dependent_gap() {
    let rules = json!({"variables":[
        {"name":"G","column":"g","source":{"kind":"formula","expression":"3.0 - T"},"min":"0.1"},
        {"name":"T","column":"t","source":{"kind":"formula","expression":"ROUND(BASE+0.05*(I-1),1)","count":6},"step":"0.1"}
    ],"constraints":["T+G=3","DIGIT(G,1)=0","INSET(NDIGITS(G),2,3)"]});
    let result = run(rules);
    assert_eq!(result["rows"].as_array().unwrap().len(), 3);
    assert!(result["stats"]["duplicates"].as_u64().unwrap() > 0);
    for row in result["rows"].as_array().unwrap() {
        assert_eq!(
            (Q::parse(row["row"][1].as_str().unwrap()).unwrap()
                + Q::parse(row["row"][2].as_str().unwrap()).unwrap())
            .unwrap(),
            Q::integer(3)
        );
    }
}
#[test]
fn preferred_numbers_and_geometric_signs() {
    for n in [5, 10, 20, 40] {
        let result = run(
            json!({"variables":[{"name":"t","column":"t","source":{"kind":"preferred","series":format!("R{n}"),"first":-1,"last":0}}],"limit":100}),
        );
        assert_eq!(result["rows"].as_array().unwrap().len(), 2 * n);
    }
    let r = run(
        json!({"variables":[{"name":"r","column":"r","sign":"negative","source":{"kind":"geometric","start":"-2.5","ratio":"2","count":4}}]}),
    );
    assert_eq!(r["rows"][3]["row"][0], "-20");
    let r = run(
        json!({"variables":[{"name":"r","column":"r","sign":"negative","source":{"kind":"preferred","series":"R5","first":1,"last":1}}]}),
    );
    assert_eq!(r["rows"][0]["row"][0], "-10");
}
#[test]
fn curvature_changes_the_nearest_gauge_and_maps_plane_to_zero() {
    let mut rules = json!({"variables":[{"name":"R","column":"r","reference":"10","scale":"0.1","weight":"4",
        "source":{"kind":"list","values":["7","14","INF","0","plane"]}}]});
    assert_eq!(run(rules.clone())["rows"][0]["row"][0], "7");
    rules["variables"][0]["metric"] = json!("curvature");
    let r = run(rules);
    assert_eq!(r["rows"][0]["row"][0], "14");
    assert_eq!(r["rows"][2]["row"][0], "0");
    assert_eq!(r["rows"][2]["digits"][0], "0");
    assert!((r["rows"][0]["distance"].as_f64().unwrap() - 4. / 7.).abs() < 1e-12);
}
#[test]
fn matching_fields_and_complete_trade_catalog() {
    let r = run(
        json!({"variables":[{"name":"R","column":"r","source":{"kind":"table"}},
        {"name":"G","column":"g","source":{"kind":"linear","start":"25.9","count":3,"step":"0.1"},"weight":"0"}],
        "base":"all","limit":6}),
    );
    assert_eq!(r["rows"].as_array().unwrap().len(), 6);
    for item in r["rows"].as_array().unwrap() {
        let row = &item["row"];
        let (r, t, g) = if item["from"] == 0 {
            ("12.92", "2.7", "N-BK7")
        } else {
            ("-30.36", "3.7", "SILICA")
        };
        assert_eq!(row[0], r);
        assert_eq!(row[1], t);
        assert_eq!(row[3], g);
    }
}
#[test]
fn digit_counts_small_independent_exhaustion() {
    let mut rules = json!({"variables":[
        {"name":"R","column":"r","source":{"kind":"digits"},"digits":[2],"places":[0],"allowed":"0123","sign":"positive"},
        {"name":"T","column":"t","source":{"kind":"digits"},"digits":[2],"places":[1],"allowed":"0123","sign":"positive"}],
        "counts":[1,1,1,1,0,0,0,0,0,0],"totalDigits":4,"constraints":["ALLDIFFERENT(DIGIT(R,1),DIGIT(T,1))"]});
    let mut expected = Vec::new();
    for r in 10..100 {
        for t in 1..100 {
            if t % 10 == 0 {
                continue;
            }
            let mut digits = format!("{r}{t:02}").into_bytes();
            digits.sort();
            if digits == b"0123" {
                expected.push((r.to_string(), format!("{}.{}", t / 10, t % 10)));
            }
        }
    }
    let a = run(rules.clone());
    let mut actual: Vec<_> = a["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            (
                v["row"][0].as_str().unwrap().to_string(),
                v["row"][1].as_str().unwrap().to_string(),
            )
        })
        .collect();
    actual.sort();
    assert_eq!(actual, expected);
    assert_eq!(actual.len(), 12);
    rules["limit"] = json!(3);
    let b = run(rules);
    assert_eq!(
        b["rows"].as_array().unwrap().as_slice(),
        &a["rows"].as_array().unwrap()[..3]
    );
    assert_eq!(b["stats"]["workLimitReached"], false);
    assert!(b["stats"]["distancePruned"].as_u64().unwrap() > 0);
}
#[test]
fn all_ten_once_is_a_setting_and_work_limits_are_reported() {
    let mut rules = json!({"variables":[
      {"name":"R","column":"r","source":{"kind":"digits"},"digits":[4],"places":[2],"min":"10","max":"19","sign":"positive"},
      {"name":"T","column":"t","source":{"kind":"digits"},"digits":[3],"places":[2],"sign":"positive"},
      {"name":"G","column":"g","source":{"kind":"digits"},"digits":[3],"places":[1],"sign":"positive"}],
      "counts":[1,1,1,1,1,1,1,1,1,1],"limit":5});
    let req: Request = serde_json::from_value(request(rules.clone())).unwrap();
    let result = generate(req).unwrap();
    assert_eq!(result.rows.len(), 5);
    assert!(!result.stats.work_limit_reached);
    for row in result.rows {
        let mut ds = row.digits.concat().into_bytes();
        ds.sort();
        assert_eq!(ds, b"0123456789");
    }
    rules["maxNodes"] = json!(10);
    let cut = run(rules);
    assert_eq!(cut["stats"]["workLimitReached"], true);
    assert_eq!(cut["stats"]["nodes"], 10);
}
#[test]
fn invalid_and_lossy_candidates_never_become_valid_rows() {
    let mut rules = json!({"variables":[{"name":"T","column":"t","source":{"kind":"formula","expression":"1/3"}}]});
    for formula in [
        "1/3",
        "MOD(T,2)",
        "window(1)",
        "U+1",
        "Math.round(T)",
        "1/0",
        "9007199254740993",
    ] {
        rules["variables"][0]["source"]["expression"] = json!(formula);
        if let Ok(result) = candidate_generation_json(request(rules.clone()).to_string()) {
            assert_eq!(result["rows"], json!([]));
            assert_eq!(result["stats"]["invalid"], 1);
        }
    }
    rules["variables"][0]["source"]["expression"] = json!("T+1");
    assert!(plan_error(rules.clone()).contains("Cyclic"));
    rules["variables"][0]["source"] =
        json!({"kind":"list","values":["0.0000001","2.40","10","-105","0.5"]});
    rules["constraints"] = json!(["NDIGITS(T)<=3"]);
    let r = run(rules);
    let mut ds = r["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["digits"][0].as_str().unwrap())
        .collect::<Vec<_>>();
    ds.sort();
    assert_eq!(ds, vec!["05", "10", "105", "24"]);
}

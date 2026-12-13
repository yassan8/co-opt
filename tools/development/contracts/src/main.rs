use schemars::generate::SchemaSettings;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

include!(concat!(env!("OUT_DIR"), "/wavefront.rs"));

fn main() {
    let request = SchemaSettings::draft07()
        .into_generator()
        .into_root_schema_for::<NativeOpdRmsWavesRequest>();
    let response = SchemaSettings::draft07()
        .for_serialize()
        .into_generator()
        .into_root_schema_for::<NativeOpdRmsWavesResponse>();
    println!("{}", json!({"request": request, "response": response}));
}

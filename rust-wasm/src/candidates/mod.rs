mod decimal;
mod domain;
mod expr;
mod search;
#[cfg(test)]
mod tests;

use crate::wire::{self, KernelError, KernelValue};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn candidate_generation_json(request: String) -> Result<KernelValue, KernelError> {
    if request.len() > 16 * 1024 * 1024 {
        return Err(wire::error("Candidate request exceeds 16 MiB"));
    }
    let req: domain::Request = serde_json::from_str(&request)
        .map_err(|e| wire::error(&format!("Invalid generation rules: {e}")))?;
    let report = search::generate(req).map_err(|e| wire::error(&e))?;
    wire::object(&report)
}

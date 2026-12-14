//! Only the boundary representation differs. Optical kernels see the same
//! serde records on the native host and in WebAssembly.
#[cfg(target_arch = "wasm32")]
pub use serde_wasm_bindgen::{from_value, to_value};
#[cfg(not(target_arch = "wasm32"))]
pub use serde_json::{from_value, to_value};

#[cfg(target_arch = "wasm32")]
pub type KernelValue = wasm_bindgen::JsValue;
#[cfg(not(target_arch = "wasm32"))]
pub type KernelValue = serde_json::Value;

#[cfg(target_arch = "wasm32")]
pub type KernelError = wasm_bindgen::JsValue;
#[cfg(not(target_arch = "wasm32"))]
pub type KernelError = String;

#[cfg(target_arch = "wasm32")]
pub fn error(message: &str) -> KernelError {
    wasm_bindgen::JsValue::from_str(message)
}
#[cfg(not(target_arch = "wasm32"))]
pub fn error(message: &str) -> KernelError {
    message.to_owned()
}

pub fn object(value: &impl serde::Serialize) -> Result<KernelValue, KernelError> {
    #[cfg(target_arch = "wasm32")]
    let output = value.serialize(&serde_wasm_bindgen::Serializer::json_compatible());
    #[cfg(not(target_arch = "wasm32"))]
    let output = serde_json::to_value(value);
    output.map_err(|cause| error(&format!("serialize error: {cause}")))
}

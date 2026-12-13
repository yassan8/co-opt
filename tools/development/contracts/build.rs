use quote::quote;
use std::{env, fs, path::PathBuf};
use syn::Item;

fn main() {
    // Use the desktop wire types directly, without linking the Tauri UI into the generator.
    let source = "../../../src-tauri/src/commands/optics.rs";
    println!("cargo:rerun-if-changed={source}");
    let optics = syn::parse_file(&fs::read_to_string(source).unwrap()).unwrap();
    let mut definitions = Vec::new();
    for item in optics.items {
        if let Item::Struct(record) = item {
            if record.ident == "NativeOpdRmsWavesRequest"
                || record.ident == "NativeOpdRmsWavesResponse"
            {
                definitions.push(quote! {
                    #[derive(schemars::JsonSchema)]
                    #record
                });
            }
        }
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("wavefront.rs");
    fs::write(out, quote!(#(#definitions)*).to_string()).unwrap();
}

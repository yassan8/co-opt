# NVIDIA CUDA Rust module

The Windows x64 CLI and Desktop use the same device module. The Rust host in [oxide.rs](../src/oxide.rs) uses the CUDA driver through cudarc. The five FP64 entry points cover wavefront tracing, pupil aiming, prediction, detector intercepts and spot sensitivities. The solver, reductions, verification and fallback remain on the CPU. A successful driver load alone never counts as a GPU result.

## Validate a normal build

Run `node crates/co-opt-gpu/oxide/build.mjs --check` at the repository root. This reconstructs the device source from co-opt's wavefront, aiming and spot equations, checks both fingerprints against [kernel.json](kernel.json), and checks the target and parameter layout of every entry. Product builds embed the checked PTX. Users do not install a Rust compiler or a separate device compiler.

## Rebuild after changing the shared equations

1. Use an isolated checkout of [NVIDIA/cuda-rust at 42786cc8](https://github.com/NVIDIA/cuda-rust/tree/42786cc8aaf83bbaa2dafc9eedb1a82eb366f88e). Follow the [Windows build instructions](https://nvidia.github.io/cuda-rust/cuda-oxide/getting-started/windows.html) for the matching compiler backend and Cargo subcommand. The reference build used cuda-oxide 0.5.0, Rust 1.99.1 and CUDA Toolkit 13.2.
2. From the co-opt root, run `node crates/co-opt-gpu/oxide/build.mjs --build <cuda-rust-root> <empty-build-directory>`. The first argument contains both `cuda-core` and `cuda-oxide`. Use a clean checkout. Archives require separate verification of the upstream revision.
3. The generator writes a dedicated crate outside the source tree and invokes `cargo oxide build --arch sm_75 --no-fmad`. Each thread owns its output lanes. Implicit multiply-add contraction is disabled to limit rounding differences near aperture edges. The generator strips debug paths, verifies the entry signatures, and updates `coopt.ptx` and `kernel.json` together.
4. Run the check above, rebuild both native clients with the `cuda-oxide` feature and repeat the [hardware comparisons](../../../documentation/architecture/native-validation.md#cuda-oxide-release). Check accepted GPU rays, masks, precision and all required constraints. A matching fingerprint alone cannot verify numerical results.

[License](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES) are included in both Windows distributions.

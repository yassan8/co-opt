//! PSF, MTF and the shared host kernels use the same FP64 FFT.
pub(super) fn fft2d_forward(
    real: &mut Vec<Vec<f64>>,
    imag: &mut Vec<Vec<f64>>,
) -> Result<Option<&'static str>, String> {
    surface_origins::accelerator::take_accelerator();
    let (re, im) = surface_origins::fft2d_forward_internal(real, imag)?;
    *real = re;
    *imag = im;
    Ok(surface_origins::accelerator::take_accelerator())
}

#[cfg(test)]
use rustfft::num_complex::Complex;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn complex_rectangular_fft_matches_direct_sum_without_a_float32_round_trip() {
        let real = vec![vec![1., 1. + 1e-10, 2.], vec![3., -2., 4.]];
        let imag = vec![vec![0., -1., 2.], vec![0., 1e-9, 0.]];
        let mut re = real.clone();
        let mut im = imag.clone();
        fft2d_forward(&mut re, &mut im).unwrap();
        for v in 0..2 {
            for u in 0..3 {
                let mut expect = Complex::new(0., 0.);
                for y in 0..2 {
                    for x in 0..3 {
                        let phase =
                            -std::f64::consts::TAU * ((x * u) as f64 / 3. + (y * v) as f64 / 2.);
                        expect +=
                            Complex::new(real[y][x], imag[y][x]) * Complex::from_polar(1., phase);
                    }
                }
                assert!((re[v][u] - expect.re).abs() < 1e-12);
                assert!((im[v][u] - expect.im).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn rejects_non_rectangular_input() {
        assert!(fft2d_forward(&mut vec![vec![1.], vec![]], &mut vec![vec![1.], vec![1.]]).is_err());
    }
}

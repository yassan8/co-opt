# Interferogram

Open **Analysis → Simulation → Interferogram**. The console entry remains `ANALYSIS coherent-interferometer`.

* Single wavefront uses the OPD request shared with Zernike analysis on the active sequential prescription. The reference is spherical in image space and planar in afocal space. OPD is divided by the trace wavelength. The entrance pupil includes its edges. Missing rays stay masked.
* Two paths can be two configurations or two routes of one instrument. The input is a common collimated plane wave. The origin, axes and incident medium must match. Use a plane observation surface in the same physical frame. Each detector sample has a physical X and Y in mm. The coordinate tolerance for ray aiming is 1e-8 mm.
* Plane wave synthesis combines manually specified beams, including multiple wavelengths and mutually incoherent groups. This mode retains its own radiometric normalization.

## Two-path method

A coarse open-aperture ray mesh supplies seeds for inversion. For each observation point, refine a launch coordinate and retrace with the real apertures. Discard clipped paths and detected ambiguous branches. Never interpolate wrapped phase. The incident eikonal cancels the arbitrary numerical launch offset. Subtract the two absolute optical paths in mm before converting to waves and add the difference of reflection grating phase in cycles. Preserve piston. Do not subtract independently referenced OPD maps.

The intensity for optical difference W waves, relative beam intensity r and phase bias θ is (1 + r + 2√r cos(2πW + θ))/(1 + √r)². X and Y carriers count cycles over the full width and height. A phase increment of at least half a wave triggers an undersampling warning. The method assumes scalar, uniform illumination over each illuminated footprint. Coating phase, polarization, diffraction amplitudes, caustics and general aspheric surfaces on the detector path are outside its scope. Single-wavefront OPD uses the normal Rust surface engine.

## Verification and sources
 The legacy two-configuration transmission check is stored at `tests/fixtures/interferogram-two-configurations.json`.

## Saved two-path examples

Each example uses an 8 mm, on-axis plane wave. Both selected routes share an entrance and a detector frame. The layout and the solver use the same surface positions. In the two-path form, T indicates transmission and R indicates reflection. The last surface is the observation plane. Moving the window or updating save metadata keeps the result. A change in either optical path, illumination or calculation settings invalidates it.

* [Michelson](https://www.rp-photonics.com/michelson_interferometers.html). Open `Interferogram Two Paths.json`. The 45° splitter sends test light along +Z and reference light along +X. Both arms are 50 mm. The test mirror has a radius of −6400 mm and the reference mirror is flat. At 550 nm the bright center becomes dark with 180° of phase bias. Test the full radial profile by inverting the spherical mirror's return projection by bisection.
* [Fizeau](https://wp.optics.arizona.edu/alumni/wp-content/uploads/sites/113/2024/12/Leland_Jones___A_Survey_of_Optical_Metrology.pdf#page=16). In `Fizeau_Interferometer.json`, the rear of a 5 mm N-BK7 transmission flat supplies the reference. The 45° splitter directs the returns to the detector. The test flat is 20 mm beyond the reference. With parallel flats, a 158.2 nm displacement adds half a wave at 632.8 nm. The old radiometric fixture is in `tests/fixtures/fizeau-detector.json` and remains covered by `diagnostics/fizeau-example-verification.mjs`.
* [Mach–Zehnder](https://www.rp-photonics.com/interferometers.html). Open `Mach-Zehnder Interferometer.json`. Separate 45° splitters divide and combine the beams. The selected output travels along +Z. The balanced case has zero OPD. Tilting mirror A by 0.01° from 45° gives a 1.81284 mm fringe pitch at 632.8 nm.

For both tilted plane cases, use transverse slope sin(2α) for mirror rotation α, with sign set by the folding geometry. Propagation through length L in index n adds L(√(n² − sin²(2α)) − n) to the on-axis OPD relative to normal incidence. At 129 × 129 samples the tests require a maximum difference below 1e−7 waves on **all** illuminated points, detector aiming within 1e−8 mm and no ambiguous hits. The examples use ideal splitter surfaces and scalar intensities. They do not model an actual instrument's coatings or its power budget.
Run `tests/interferogram.spec.ts`. At 550 nm a parallel plate of index 1.5 and thickness 0.00055 mm in air adds 0.5 waves at normal incidence. At 8° with thickness h = 0.4 mm compare each valid sample to h(√(n² − sin²θ) − cos θ)/λ within 1e-8 waves. `Examples/Interferogram Two Paths.json` has an 8 mm entrance pupil and 3 mm N-BK7 plates with a 1600 mm test radius and a flat reference. Phase bias changes by 180° at equal intensity invert the fringe pattern.

The [OpTaliX reference, sections 14.2.13–14.2.14](https://optenso.com/download/optalix_reference.pdf#page=290) describes the single-wavefront and target-surface modes. [Ansys OpticStudio Interferogram](https://ansyshelp.ansys.com/public/Views/Secured/Zemax/v251/en/OpticStudio_User_Guide/OpticStudio_Help/topics/Interferogram.html) discusses reference tilt and scaling. The comparison is functional. The analytic checks above do not establish numerical equivalence with either product.

## Saved route and detector model

The remaining notes describe the underlying route model used by separate calculations, including `ROUTE_OPD`. The current Interferogram window exposes the three modes above.

## Model boundary

There are no built-in instrument presets or embedded physical layouts. A new analysis starts from the user's current Configuration, and each source, beam splitter, grating, target, detector and route keeps the values entered in that Configuration.

The calculation currently supports:

- scalar complex field with separate phase and optical power;
- broadband and frequency-comb sources;
- ideal, plate, cube and pellicle beam-splitter models;
- reflection-grating direction, efficiency and optional detector-delay calibration;
- port-routed exact sequential groups and physical non-sequential components;
- area-detector W/pixel, electrons and ADU output;
- time-detector signals;
- flat-reference surface reconstruction when the required sampling and route metadata are available.

A non-propagating diffraction order is reported rather than clamped. Detector results include warnings when physical coverage, coherence-envelope sampling or RF Nyquist conditions are insufficient.

## Accuracy boundary

The model reports the behavior of the configured model. Ideal lenses, scalar coatings, estimated component dimensions and omitted tolerances remain ideal assumptions; the analysis does not turn them into measured hardware performance. Quantitative use therefore requires real prescriptions, detector calibration, material/coating data and an error budget appropriate to the instrument.

For configurations representing individual arms, use Two paths and select the matching observation planes.

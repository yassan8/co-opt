# Interferogram

Open **Analysis → Simulation → Interferogram**. The console entry remains `ANALYSIS coherent-interferometer`.

* Single wavefront uses the OPD request shared with Zernike analysis on the active sequential prescription. The reference is spherical in image space and planar in afocal space. OPD is divided by the trace wavelength. The entrance pupil includes its edges. Missing rays stay masked.
* Two paths can be two configurations or two routes of one instrument. The input is a common collimated plane wave. The origin, axes and incident medium must match. Use a plane observation surface in the same physical frame. Each detector sample has a physical X and Y in mm. The coordinate tolerance for ray aiming is 1e-8 mm.
* Plane wave synthesis combines manually specified beams, including multiple wavelengths and mutually incoherent groups. This mode retains its own radiometric normalization.

## Two-path method

A coarse open-aperture ray mesh supplies seeds for inversion. For each observation point, refine a launch coordinate and retrace with the real apertures. Discard clipped paths and detected ambiguous branches. Never interpolate wrapped phase. The incident eikonal cancels the arbitrary numerical launch offset. Subtract the two absolute optical paths in mm before converting to waves and add the difference of reflection grating phase in cycles. Preserve piston. Do not subtract independently referenced OPD maps.

The intensity for optical difference W waves, relative beam intensity r and phase bias θ is (1 + r + 2√r cos(2πW + θ))/(1 + √r)². X and Y carriers count cycles over the full width and height. A phase increment of at least half a wave triggers an undersampling warning. The method assumes scalar, uniform illumination over each illuminated footprint. Coating phase, polarization, diffraction amplitudes, caustics and general aspheric surfaces on the detector path are outside its scope. Single-wavefront OPD uses the normal Rust surface engine.

## Verification and sources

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

# co-opt

**Design lenses, trace rays and optimize image quality in your browser.**

[![Wide-angle cross-section of Example 1 in WO 2023/090050 A1, showing rays from eight fields reaching the image plane](documentation/images/wo2023090050a1-navy.png)](https://yassan8.github.io/co-opt/)

*[Optical system, optical device, and method for manufacturing optical system](https://patents.google.com/patent/WO2023090050A1/en) (WO 2023/090050 A1, Example 1). The colors distinguish eight fields at the wide end (28.9 mm, f/4.12).*

**[Open co-opt](https://yassan8.github.io/co-opt/)** · [Downloads](https://yassan8.github.io/co-opt/download/?lang=en) · [User manual](https://yassan8.github.io/co-opt/manual/en/index.html) · [Video tutorial](https://youtu.be/nZ-E-Hm5nAQ) · [日本語](README.ja.md) · [Local CLI and MCP](documentation/local-analysis.md) · [Freeform surfaces and pupil sampling (source build, JA)](documentation/architecture/surface-pupil-ad.md) · [Release workflow (JA)](documentation/distribution.md)

## Compare a barrel and baffles

In the web app, open **LED Collimator.json** from the File menu. Choose **Analysis → co-light · Stray light → Open in co-light**. Edit the housing in the other tab, choose **Compare**, then **Return to co-opt**. Review the recalculated results and choose **Apply to design**. This updates only the housing of the active configuration.

[Standalone co-light](https://yassan8.github.io/co-light/) also opens co-opt design JSON files. [Model and validation examples (JA)](documentation/architecture/co-light.md)

## Explore the zoom lens

1. Save any open design with **File → Save**. Choose **File → Examples** and open the file whose name starts with **WO2023090050A1**.
2. Open the navigator with the arrow on the left. Under **Workspace → Active configuration**, choose **Wide**.
3. Open **View → Render** and select **Y-Z** for the section shown above. Switch to **Mid** and **Tele** to see how the lens groups move. Select **3D** to rotate the system.

This model reconstructs Example 1 from the published patent application. The production lens may differ.

## Design on a phone

In the Web app select Settings → View → Workspace layout → Phone layout. Tap cells to edit curvature radii, thicknesses, air gaps and glass ranges. Open Targets to set effective focal length limits and edit numeric constraints. [Requirements guide](https://yassan8.github.io/co-opt/manual/en/requirements.html)

## Analyze and optimize

The **Optimize** header and `OPT STATUS` show the compute device and CUDA usage for the current run. **Run details** lists the optimizer engines. On Windows x64, **Settings → Calculations → Ray tracing engine** selects Native Rust + Rayon (default), CubeCL + CUDA, or cuda-oxide for eligible wavefront and spot calculations. The CPU handles the solver, reductions and fallback rays. See the [measured coverage and accuracy](documentation/architecture/native-validation.md#cuda-oxide-release). Open **View → Render** if you want to follow the lens as it changes. Automatic updates refresh existing views without opening or focusing a render window.

| Goal | Try this |
| --- | --- |
| Follow a ray through the lens | Edit a radius or spacing in **Design Intent** and compare the [3D and section views](https://yassan8.github.io/co-opt/manual/en/render.html). |
| Compare the center and corners | Inspect [spot diagrams](https://yassan8.github.io/co-opt/manual/en/spot.html) and [MTF curves](https://yassan8.github.io/co-opt/manual/en/mtf.html) across fields. |
| Reduce blur while holding focal length | Set variable bounds and constraints in the [optimizer](https://yassan8.github.io/co-opt/manual/en/optimization.html). |
| Enter a prescription from the keyboard | Run the [BK7 singlet example](https://yassan8.github.io/co-opt/manual/en/commands.html#singlet) in **View → System Console**. |

<details>
<summary><strong>Worked example · Optimize a 50 mm f/4.6 Cooke triplet from three flat plates</strong></summary>

[Watch the walkthrough](https://youtu.be/nZ-E-Hm5nAQ)

The **Cooke Triplet Start** example begins with six flat glass surfaces. The goal is a **50 mm f/4.6 lens**. Watch the surfaces change as the optimizer works to reduce the RMS spot radius across eight field positions and three wavelengths.

1. [Open the app](https://yassan8.github.io/co-opt/) on a desktop browser. Save any current work with **File → Save** before loading the example.
2. Choose **File → Examples → Cooke Triplet Start.json** and confirm. Open **View → Render** and select **Y-Z** to see the lens in section.
3. Open **Optimize**. To follow the video, select **KKT-SQP**, set **Max iterations** to **30** and **Optimize Ray Grid Size** to **64 × 64**, then click **Run**. The solver picks starting curvatures within the allowed bounds before the first iteration.
4. Open the navigator with the arrow at the left. In **Requirements**, select row **3** and open **Condition breakdown 8 × 3**. Each row is a field position, from center to corner. The columns are the F, d and C spectral lines.

**What to look for.** In the [recorded run](https://youtu.be/nZ-E-Hm5nAQ?t=355), the RMS spot radius at the corner (486 nm) shrank from 58.96 to 43.55 µm between the 10- and 30-iteration designs. The six innermost fields had slightly larger spots. Compare individual fields before choosing a design. The video uses a separate 1,024-ray evaluation per condition for this comparison.

</details>

## Save and share

Use **File → Save** to export a JSON design and **File → Open** to load it again. When [reporting an issue](https://github.com/yassan8/co-opt/issues), include the sample, settings, browser and expected result. Remove confidential data before posting.

For safety or performance guarantees, [verify the design independently](https://yassan8.github.io/co-opt/manual/en/index.html#important-design-decisions) using the same prescription and analysis settings in commercial optical design software.

## Glass editor and data rights

Open Analysis → Glass editor to search, duplicate, add, edit and delete records. Preview AGF, AFG and Excel (.xlsx or .xls) imports. Personal glass records stay in local browser storage for this origin. Use the separate JSON backup and restore actions when moving a design. See the [guide](documentation/manual/en/source-code.html#glass-editor) and [migration notes](documentation/glass-migration.md).

The built-in catalog uses 1,609 optical records from six makers and fused silica from [RefractiveIndex.INFO v2026-05-24](https://github.com/polyanskiy/refractiveindex.info-database/tree/aa6abb827d852dac62e30a3add14a4bf1b49c176). Upstream [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) covers rights contributors may waive. Manufacturer documents, user imports and trademarks have separate conditions. See [third-party notices](public/legal/third-party.txt).

Use Node.js 24 and `npm ci`. To use a local official ZIP, set `RII_ZIP` to its absolute path before installation. In a Git checkout run `npm run glass:audit`, `npm run test:glass` and `npm run build:pages`. Glass calculations run without contacting upstream.

## Licensing

The scope and timing of [GNU AGPLv3](https://opensource.org/license/agpl-3.0) for original co-opt code remain under review, independently of data rights.

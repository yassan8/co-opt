# co-opt

**Design lenses, trace rays and optimize image quality in your browser.**

[![Wide-angle cross-section of Example 1 in WO 2023/090050 A1, showing rays from eight fields reaching the image plane](documentation/images/wo2023090050a1-navy.png)](https://yassan8.github.io/co-opt/)

*[Optical system, optical device, and method for manufacturing optical system](https://patents.google.com/patent/WO2023090050A1/en) (WO 2023/090050 A1, Example 1). The colors distinguish eight fields at the wide end (28.9 mm, f/4.12).*

**[Open co-opt](https://yassan8.github.io/co-opt/)** · [User manual](https://yassan8.github.io/co-opt/manual/en/index.html) · [Video tutorial](https://youtu.be/nZ-E-Hm5nAQ) · [日本語](README.ja.md)

## Explore the zoom lens

1. Save any open design with **File → Save**. Choose **File → Examples** and open the file whose name starts with **WO2023090050A1**.
2. Open the navigator with the arrow on the left. Under **Workspace → Active configuration**, choose **Wide**.
3. Open **View → Render** and select **Y-Z** for the section shown above. Switch to **Mid** and **Tele** to see how the lens groups move. Select **3D** to rotate the system.

This model reconstructs Example 1 from the published patent application. The production lens may differ.

## Analyze and optimize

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

## Licensing

We plan to license the original co-opt code under [GNU AGPLv3](https://opensource.org/license/agpl-3.0). We are reviewing which versions this will cover and the terms for third-party libraries and glass catalog data.

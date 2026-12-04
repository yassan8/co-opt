"""Optional independent grcwa 0.1.2 comparison; NOT an application dependency.
Install grcwa/autograd separately, then add their directory to PYTHONPATH.
Prints numeric reference data, never imports the co-opt numerical implementation.
grcwa: https://github.com/weiliangjinca/grcwa (GPL; no source bundled in co-opt).
"""
import json
import numpy as np
import grcwa

results = []
for profile in ['rectangular', 'blazed']:
    for wavelength in [.45, .65, 1.55]:
        n_grid = 32768
        eps_metal = -40 + 12j
        slices = 1 if profile == 'rectangular' else 16
        sim = grcwa.obj(40, [1 / .6, 0], [0, .001], 1 / wavelength, -11.2 * np.pi / 180, 0, verbose=0)
        sim.Add_LayerUniform(0, 1)
        for _ in range(slices):
            sim.Add_LayerGrid(.15 / slices, n_grid, 1)
        sim.Add_LayerUniform(.35, eps_metal)
        sim.Add_LayerUniform(0, 2.25)
        sim.Init_Setup()
        grids = []
        x = np.arange(n_grid) / n_grid
        for j in range(slices):
            metal = x >= .5 if profile == 'rectangular' else x < (j + .5) / slices
            grids.append(np.where(metal, eps_metal, 1))
        sim.GridLayer_geteps(np.concatenate(grids))
        sim.MakeExcitationPlanewave(0, 0, 1, 0)
        r, t = sim.RT_Solve(normalize=1, byorder=1)
        results.append(dict(profile=profile, wavelengthNm=wavelength*1000, halfOrders=int(np.max(np.abs(sim.G[:, 0]))), slices=slices,
                            reflectance=float(np.sum(r)), transmittance=float(np.sum(t)),
                            orders=[dict(order=int(g[0]), efficiency=float(v)) for g, v in zip(sim.G, r) if abs(g[0]) <= 3]))
print(json.dumps(dict(oracle='grcwa 0.1.2 (eigenmode / FFT, independent implementation)',
                     geometry='period 1.6666666667 um, depth .15 um, film .5 um, epsFilm -40+12i, epsSub 2.25, theta -11.2 deg, TE',
                     spatialGrid=32768, cases=results), indent=2))

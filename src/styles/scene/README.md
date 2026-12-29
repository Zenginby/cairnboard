# Cam scene images

`cam-<mode>.png` is the 1280x960 base picture and the `-clouds-far`, `-clouds-near` and `-mist` strips drift over it;
`-water` (the lake), `-stars` (dark mode) and `-birds` (light mode) hold eight frames under each other. `npm run
design:scene` (`scripts/scene-build.mjs`) writes all of them, as PNGs with a color table.

Both modes are the same place at two times of day: they share every shape, so nothing jumps when the mode changes. Only
the colors, the sky's own lights, the birds and the lit tent differ (`test/scene-build.test.mjs`).

`cam-<mode>-frost.png` is the base picture blurred and saturated like the live glass filter used to do, at half its
size (the blur leaves nothing finer). `glass.css` draws every large glass box as its tint over this image, fixed to the
window and placed exactly like the scene, so a box shows the blurred part of the scene behind it without a backdrop
blur per box (which holds a software-rendered browser to about 20 frames a second). It has no clouds, mist, ripples,
birds or moving stars; they are faint behind a blurred box.

Regenerate the frost after changing a base picture or `--glass-blur`, `--glass-saturate` or `--scene-min-width` in
`glass.css` (the script reads them from there) with:

    npm run design:scene   # only when the base pictures changed
    npm run design:frost

Both scripts need only Node. `test/scene-build.test.mjs` and `test/scene-frost.test.mjs` fail when the
committed images are out of date.

# Cam scene images

`cam-<mode>.png` is the 720x540 base picture and the `-clouds-far`, `-clouds-near` and `-mist` strips drift over it;
`-water` (the lake) and, at night, `-stars` hold eight frames under each other. `npm run design:scene`
(`scripts/scene-build.mjs`) writes all of them.

`cam-<mode>-frost.png` is the base picture blurred and saturated like the live glass filter used to do. `glass.css`
draws every large glass box as its tint over this image, fixed to the window and placed exactly like the scene, so a
box shows the blurred part of the scene behind it without a backdrop blur per box (which holds a software-rendered
browser to about 20 frames a second). It has no clouds, mist, ripples or moving stars; they are faint behind a blurred
box.

Regenerate the frost after changing a base picture or `--glass-blur`, `--glass-saturate` or `--scene-min-width` in
`glass.css` (the script reads them from there) with:

    npm run design:scene   # only when the base pictures changed
    npm run design:frost

Both scripts need only Node. `test/scene-frost.test.mjs` fails when the committed frost images are out of date.

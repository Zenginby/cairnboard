# Cam scene: smoother motion and a richer drawing

Status: shipped (#279, #282); approach approved 2026-12-29. Part 1 (motion) was built first; part 2 (drawing) was
shown as an animated sample in both modes and approved the same day, with one change: both modes keep one layout.

## Why

The scene behind the Cam theme moves in visible ticks: the near clouds jump one whole scene pixel a second, and stars
and lake glints are two pictures that swap every three seconds. The drawing is plain: no light direction, triangle
pines, one flat color per ridge, no reflections, and both modes are the same picture recolored.

## Approaches

| Approach | Trade-off |
|---|---|
| Same drawing, smoother motion | Smallest; the scene still looks empty |
| **Smoother motion, then a richer drawing (picked)** | Keeps the generator, PNG layers and CSS; costs drawing work |
| A live scene on a canvas or WebGL | Wind, weather, time of day; the dearest to run and it restarts on every page |

Measured on `/board` (percent of one core, idle page): motion off 0.5, before 3.1, smoother CSS layers 6.7, canvas at
12 fps 7.3; on a software compositor 0.4, 3.4, 10.1 and 20.7. Sliding with `transform` blurred the pixels at most
window sizes; sliding `background-position` in fine steps kept them whole at every size tried.

## Part 1: motion

- Clouds and mist slide `background-position` in steps smaller than a scene pixel: near 2.4 scene px/s at 12 steps/s,
  far 1 px/s at 6 steps/s, mist 1 px/s at 4 steps/s, the other way.
- The lake is a strip of eight frames (`-water`) at 4 frames/s: ripples sway, the light on the water breaks up, glints
  come and go. Dark mode has a second strip (`-stars`), eight frames over 6 s, each star with its own rhythm, none
  behind the app bar. Both loop without a seam; at rest the first frame shows.
- Every step falls on the same 1/12 s grid, so layers repaint together.
- Every layer starts from the clock (`--scene-clock`, set by `theme-boot.js` before first paint), so opening a page
  does not send the clouds back. All durations divide one hour.
- Touch screens blur every large box live, so there the water and stars stand still and the clouds take whole-pixel
  steps, one a second, all together.
- "Background motion", reduced motion and "Motion: less" keep working as they do.

## Part 2: drawing

- Both modes: ridges lit from the sun's or moon's side, pines with branches in a few hand-made shapes, clouds with flat
  bases and round tops, broken reflections in the lake, haze between the ridges.
- Both modes share the seed and every shape, so mountains, trees and clouds stay where they are when the mode changes.
- Light mode, a misty morning: a few far birds that cross once every two minutes.
- Dark mode, a camp under the moon: stars in three brightnesses, moonlit edges, a small tent with a faint warm light
  beside the cairn.
- Detail goes toward the sides; page boxes cover the middle.

## Limits

- No new dependency, script or network request. Color-table PNGs and a half-size frost keep one mode near 90 KB. The
  darkest and lightest scene colors stay, layer pixels are opaque or transparent, and text on glass keeps 4.5:1 over
  every scene color.
- Nothing in the scene flashes, and apart from the birds (13 scene px/s) nothing slides faster than 3 scene px/s.

## Addendum, 2026-12-30: large windows

The 720x540 picture was stretched over the window, so a scene pixel measured 3.6 screen pixels at 2560px wide and a tall
window showed less than half of the picture. The picture is now 1280x960 at two screen pixels each:

- Scene coordinates keep their origin, at the top left corner of what a 1440x900 window shows. The old picture stays
  where it was; 280 columns on each side, 200 rows of sky and 220 rows of meadow are new.
- `--scene-top` hides the extra sky in windows up to 900px tall and lets it in as they grow, so the lake stays near the
  middle. The frost uses the same value.
- One turn of a strip is 1280 scene pixels: 1200 s for the far clouds and the mist, 600 s for the near clouds, 200 s for
  the birds. Each still divides one hour, and all steps still fall on a twelfth of a second.
- One mode is now near 240 KB. At 2560x1330 the idle board used 7.7% of a core with a GPU (8% before) and 15% in
  software (20% before), because the moving strips cover less of the screen.

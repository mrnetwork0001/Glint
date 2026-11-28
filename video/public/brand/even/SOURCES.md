# Even Realities official imagery: sources

All files were downloaded unmodified, byte for byte, from Even Realities' own CDNs (the Shopify store CDN and the Sanity CMS CDN used by www.evenrealities.com) on 2026-11-28. Nothing was edited, recoloured, cropped, converted or generated. None needed converting: the PNGs are already PNG and the JPGs are already JPG.

| File | Exact source URL | Found on page | Fetched | Resolution | What it shows |
|---|---|---|---|---|---|
| g2-front.png | https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-g2-a-smart-glasses-front-view-closed-grey.png | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2500x2500, RGBA | Even G2 "A" (round/panto frame), grey, straight-on front view, temples folded. **Transparent background**, and the lens interiors are also fully transparent. Studio render. |
| g2-front-rectangular.png | https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-g2-b-smart-glasses-front-view-closed-grey.png | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2500x2500, RGBA | Even G2 "B" (rectangular frame), grey, straight-on front, folded. Transparent background. |
| g2-three-quarter.png | https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-g2-a-smart-glasses-three-quarter-view-grey.png | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2500x2500, RGBA | G2 A (round), grey, three-quarter view, temples open. Transparent background. |
| g2-three-quarter-rectangular.png | https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-g2-b-smart-glasses-three-quarter-view-grey.png | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2500x2500, RGBA | G2 B (rectangular), grey, three-quarter view, temples open. Transparent background. |
| g2-side.png | https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-g2-a-smart-glasses-side-view-grey.png | https://www.evenrealities.com/smart-glasses (same store URL pattern) | 2026-11-28 | 2500x2500, palette PNG with transparency | G2 A (round), grey, side view, temples open. Used as the middle frame of the film's unfold. |
| g2-front-studio.jpg | https://cdn.sanity.io/images/wfyhg2qw/production/61c07b2f89213df371a996bb67a9e53ecd321470-2190x2190.jpg | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2190x2190 | The same G2 A front render on a flat light-grey (~#F5F5F5) studio background. |
| g2-hud-render.jpg | https://cdn.sanity.io/images/wfyhg2qw/production/38fdd46626bc7cf662d0bb303eac2a3092b1e53a-2760x1553.jpg | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2760x1553 | Official marketing render: G2 floating at three-quarter angle with an R1 ring, a green HUD (clock 09:41, calendar card) floating beside it, on a grey-to-dark gradient. |
| g2-worn-1.jpg | https://cdn.sanity.io/images/wfyhg2qw/production/323ffb7ee7c3e06b49e76cd8adfa014b8bb7631d-2022x2000.jpg | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2022x2000 | Lifestyle photo: a smiling man wearing G2 (round, black) in a meeting, with a brick wall and window behind him. Near-frontal face. Muted, desaturated grade. |
| g2-worn-hud-ring.jpg | https://cdn.sanity.io/images/wfyhg2qw/production/4d36d0e2857bb49a000477120132c2c0622a599c-2800x2000.jpg | https://www.evenrealities.com/smart-glasses | 2026-11-28 | 2800x2000 | Studio photo with illustrated HUD: a man in a black jacket wearing G2, looking up-left at a green floating HUD card ("Productivity Score", steps, calories), with an R1 ring on his index finger. Plain grey background. |
| r1-ring.jpg | https://cdn.sanity.io/images/wfyhg2qw/production/2e7c9ebc97379dd3195cb8496178b1c2a27fbaa0-1800x1800.jpg | https://www.evenrealities.com/smart-ring | 2026-11-28 | 1800x1800 | Even R1 ring, dark grey, seen from slightly above with the logo plate on top and sensors visible inside. Light-grey (~#F4F4F4) studio background. |
| r1-ring-dark.png | https://cdn.sanity.io/images/wfyhg2qw/production/782a00bdf39adb349874ee282ff67a82034fb38b-1800x2800.png | https://www.evenrealities.com/smart-ring (also on /smart-glasses) | 2026-11-28 | 1800x2800, no alpha | R1 ring at three-quarter angle on a mid-grey gradient background, portrait format. |

Images were picked by visually checking contact sheets of the 69 large images on /smart-glasses and /smart-ring. The store has the same G2 renders in other colourways (brown, brown2, green) under the same URL pattern, e.g. `...even-g2-a-smart-glasses-front-view-closed-brown.png`, plus side views (`...-side-view-grey.png`).

## Lens rectangles (for compositing a display into the lens)

These were measured from the alpha channel. Each lens opening is a fully transparent region enclosed by the frame. Values are pixel coordinates in the 2500x2500 image, as x, y, w, h. "Image-left" is the wearer's right eye.

**g2-front.png (round frame)**
- Image-left lens, full inner rim bbox: x=442, y=988, w=656, h=562
- Image-right lens, full inner rim bbox: x=1405, y=988, w=657, h=562
- The folded temple arms show through each lens as a band at about y=1094–1166. The largest clear area below that band is:
  - left: x=496, y=1166, w=602, h=384
  - right: x=1405, y=1166, w=602, h=383
- The top strip above the arm is about y=988–1094 (left x=476 w=586; right x=1440 w=587).
- The whole frame object spans about y=948–1580.

**g2-front-rectangular.png**
- Image-left lens bbox: x=439, y=1039, w=687, h=501
- Image-right lens bbox: x=1396, y=1039, w=687, h=501
- Clear area below the temple band: left x=479, y=1163, w=647, h=377; right x=1396, y=1163, w=648, h=377

## Derived masks (not Even files)

`g2-front-lens-*.png` and `g2-tq-lens-*.png` are lens-opening masks traced by `scripts/lensmask.mjs` from the alpha channel of `g2-front.png` and `g2-three-quarter.png` (`VIEW=tq`); the renders themselves are not modified. Boxes: `data/lens.json`, `data/lens-tq.json`.

## Press kit / media kit

None found.
- `https://www.evenrealities.com/press` (and `/pages/press`) redirect to a support contact form: https://support.evenrealities.com/hc/en-us/requests/new?ticket_form_id=13767048726415. That is a press-enquiry ticket form, not an asset kit.
- `/media`, `/newsroom`, `/brand` and `/media-kit` all return 404.
- The footer links only to cookie policy, privacy policy and terms of service.

## Usage terms found

There is **no explicit licence or media-use grant** for these images. Nothing grants press, partner or hackathon use.

The site's Terms of Service (https://www.evenrealities.com/policies/terms-of-service redirects to https://support.evenrealities.com/hc/en-us/articles/14290554040335-Terms-of-Service, updated 2026-11-20) say, verbatim:

> "This Website is owned and operated by Hong Kong Even Realities Limited, together with its affiliates and subsidiaries (including, for example, Even Realities GmbH)."

> "You shall not , without prior authorization from Even Realities, publicly display, exhibit, perform, or distribute any materials belonging to the Even Realities Services in any place or platform open to the public."

> "Unless explicitly stated herein, nothing in this Agreement shall be construed as conferring any license to intellectual property rights, whether by estoppel, implication, or otherwise."

> "Except expressly authorized herein, any use of the Even Realities Services in whole or part without our prior written consent is strictly prohibited"

The developer docs' submission rules (https://hub.evenrealities.com/docs/ship/app-submission) also say: "No impersonation of existing apps, no unauthorized brand logos".

In short: Even Realities owns these images, and its terms require prior authorization to display them publicly. Using them in a hackathon film for a hackathon Even Realities hosts is likely to be tolerated, but no published grant covers it. Ask the hackathon organisers for confirmation, or use the press contact form above.

## Developer docs: display wording (hub.evenrealities.com)

The docs contain no raster image or diagram of the 576x288 display area. They have only text, YouTube thumbnails and a link to a Figma file that requires a login: https://www.figma.com/design/X82y5uJvqMH95jgOfmV34j/Even-Realities---Software-Design-Guidelines--Public- . So there is no `hub-display-guide.png`.

- https://hub.evenrealities.com/docs/build/design-guidelines (last updated 2026-07-10): "Designing for the Even G2 display: 576 x 288 px canvas. The whole canvas is renderable. Coordinate origin is top-left; X increases rightward, Y downward. 4-bit greyscale. Design in shades of grey; the hardware renders them as shades of green. No background fill. Borders and text or image content are the only structure available. Max 4 image containers, 8 other containers. Plan the layout inside that ceiling. One event-capturing container. Design around a single active input target."
- https://hub.evenrealities.com/docs/build/display (last updated 2026-10-09): "Each eye displays a 576 x 288 pixel canvas. The coordinate origin is the top-left corner. X increases to the right; Y increases downward. Color is 4-bit greyscale - 16 levels of green. White pixels show as bright green; black pixels are off (transparent)". Image containers: "Up to 288 x 144 px per container (width x height)."
- https://hub.evenrealities.com/docs/get-started/overview (last updated 2026-08-29): "The Even G2 is a pair of smart glasses with a dual micro-LED display - one per lens - a four-mic array, touchpads on both temples, and an optional R1 ring for extra input." Spec table: "Display 576 x 288 px per eye", "Color depth Monochrome green, 16 levels".
- **"One app open at a time": no such statement was found** in any of the ~50 docs pages. The closest wording:
  - device-apis: "Only one container per page captures events. Design around a single active target."
  - enterprise/evenhub: "A failure of busy means the SDK did not accept the request. The page that was already open stays open."

## Used in the film, and derived files

- Used: `g2-front.png` (the lens composites in look C) and `g2-three-quarter.png` (behind the cold open in look C). Both are shown unaltered; Glint's display frames are composited over the lens openings, never painted into the product.
- Not used: the other renders, the lifestyle photos (people) and the R1 images.
- `g2-front-lens-l.png` and `g2-front-lens-r.png` are NOT Even images: they are masks derived from `g2-front.png`'s alpha channel by `scripts/lensmask.mjs` (white = lens opening, convex hull of what shows through the lens, inset 10 px from the rim). `data/lens.json` holds their boxes.
- Permission: no press kit or media grant was found, and Even's Terms of Service require prior authorization to display their materials publicly. Look C must not be published until Even or the organisers give written permission; look S ("C-safe") uses none of these files.

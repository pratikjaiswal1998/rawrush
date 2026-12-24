# Local Looks (masks)

"Local Looks" is the user-facing name for masks. Code still says `Mask`,
`src/masks/`, `MaskPanel`. A Look is a shape plus a full set of adjustments
applied only inside that shape.

## Data model (`src/masks/types.ts`)

```ts
Mask { id, shape: MaskShape, inverted, enabled, adjustments: MaskAdjustments }
MaskShape { type, x, y, width, height, rotation, feather }
```

- `type`: `rectangle` | `ellipse` | `linear-gradient` | `radial-gradient`.
- `x, y, width, height` are normalized 0–1 relative to the image; `x, y` is the
  shape's centre. `rotation` is degrees. `feather` is 0–1 edge softness.
- `MaskAdjustments` is the same type as `GlobalAdjustments`: a Look has the
  whole stack (light, color, HSL, grading). Its `sharpness` field exists but
  is ignored.
- New Looks start at 0.4 × 0.4 with feather 0.2 (see `MaskPanel.handleAddMask`),
  with default adjustments (all zero). IDs are `mask_<timestamp>`.
- Store actions: `addMask`, `removeMask`, `duplicateMask` (offset by 0.05),
  `clearAllMasks`, `toggleMaskInvert`, `toggleMaskEnabled`, `updateMaskShape`,
  `updateMaskAdjustment`, `setActiveMask`. Undo takes back all of them except
  choosing a Look (see [State](architecture.md#state)).

## From shape to pixels

1. `Canvas` reacts to `masks` changing. It takes only **enabled** masks and
   builds a payload `{shape, inverted}[]` plus image size. It skips the work if
   `JSON.stringify(payload)` equals the last one sent, so adjustment-only
   changes (sliders) never re-rasterize. (`uploadImage` resets that key
   because it drops all layers.)
2. `mask-worker.ts` rasterizes each shape with `rasterizeMask` into a
   `Uint8Array` (w×h, 0–255), flips it if `inverted`, and transfers the
   buffers back. While the worker is busy, only the newest pending payload is
   kept, so dragging stays responsive.
3. `RenderPipeline.updateMaskLayers` uploads each raster as an `RGBA8`
   texture and keeps the arrays for full-resolution export.

Rasterization (`src/masks/shapes.ts`): each pixel is moved into the shape's
local frame (translate to the centre, rotate by `-rotation`), then:

| Shape | Value |
| --- | --- |
| rectangle | `1 - smoothstep` of the signed distance to the box edge, feather centered on the edge |
| ellipse | same, using normalized elliptical distance |
| linear-gradient | smoothstep along local x across the shape's width, extended by feather |
| radial-gradient | 1 inside 30% of the radius, falling off to 0 at the radius (feather widens it) |

The feather width is `max(feather × max(w,h) × 0.5, 1)` pixels. It runs on the
CPU, per pixel, at the **full image resolution** (up to the raw size), which
is why it lives in a worker.

## Compositing (GPU)

Each enabled Look is one `composite.glsl` pass, in list order:

```
out = mix(source, applyLayerAdjustments(source), mask)
```

where `source` is the previous pass's output (starting from the globally
adjusted image) and `mask` is that Look's raster. Intermediate passes write
linear colour into a ping-pong FBO; the last writes Display P3 to the canvas.
Because each Look applies its adjustments to the result of the earlier ones,
**order matters**. Inversion is baked into the raster in the worker (the
`uInvertMask` uniform is always 0).

## UI

- `MaskPanel`: add a shape, list Looks, per-Look sliders and toggles
  (invert, enable, duplicate, delete), position/size/rotation/feather sliders.
- `MaskOverlay`: draggable handles drawn over the canvas to move, resize and
  rotate the active Look.
- The sidebar and tab are labelled "Looks" / "Local Looks"; keyboard shortcut
  `5` opens the tab.
- The handles show while Looks is the active tab, and leave the photo with it.
  The sidebar has no tabs: there, using a section makes it the active one
  (`SidebarSection`), and the shortcuts `1`–`6` do too. So clicking Export, or
  pressing `6`, hides the handles.

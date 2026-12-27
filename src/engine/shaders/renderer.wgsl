// WebGPU renderer (gpu-pipeline.ts): the same adjustment stack as the WebGL
// shaders (layer-adjustments.glsl, adjust.glsl, composite.glsl), line for
// line, plus HDR. With `hdr` set, values above 1.0 (brighter than SDR white)
// survive every step instead of being clamped, and the final pass can write
// them to an extended-range canvas.
//
// Colors: the photo comes in as linear extended sRGB, where a color outside
// sRGB has a channel below 0. Every step works in linear Display P3 instead,
// the colors iPhone photos hold, and the picture goes out in Display P3.
//
// Coordinates: uv (0,0) is the top-left of the render target, and textures
// hold their first row at v = 0, so no Y flips are needed (WebGL needed them).

struct Params {
  rotation: i32,      // 0..3 = 0°, 90°, 180°, 270° clockwise
  hasMask: i32,
  invertMask: i32,
  directSample: i32,  // 1: the source is the original (needs rotation)
  finalPass: i32,     // 0: write linear for the next pass
  hdr: i32,           // 1: keep values above 1.0
  outMode: i32,       // final pass: 0 SDR, 1 extended (fit into headroom), 2 linear (HDR export), 3 linear fit into headroom (HDR video)
  sharpness: f32,
  headroom: f32,      // outMode 1: brightest value the screen can show (1 = SDR white)
  srgbOut: i32,       // outMode 0 and 1: 1 = the canvas is sRGB (a browser without Display P3 ones)
  showKey: i32,       // 1: show the qualifier's selection, the rest dark gray
  pad: f32,
  exposure: f32,
  contrast: f32,
  highlights: f32,
  shadows: f32,
  whites: f32,
  blacks: f32,
  temperature: f32,
  tint: f32,
  vibrance: f32,
  saturation: f32,
  shadowsHue: f32,
  shadowsSat: f32,
  midtonesHue: f32,
  midtonesSat: f32,
  highlightsHue: f32,
  highlightsSat: f32,
  hslHue: array<vec4f, 2>,
  hslSat: array<vec4f, 2>,
  hslLum: array<vec4f, 2>,
  // The qualifier (qualifier.ts):
  qHue: vec4f,        // middle and half width (degrees), fade in degrees, fade of the ranges
  qRange: vec4f,      // saturation from and to, brightness from and to
  qShift: vec4f,      // hue, saturation, luminance; w = 1 if there is one
}

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> P: Params;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
}

// Full-screen triangle.
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: VOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv = vec2f((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
  return o;
}

// Luminance of linear Display P3.
const LUMA = vec3f(0.2290, 0.6917, 0.0793);

const SRGB_TO_P3 = mat3x3f(
  0.8224620, 0.0331942, 0.0170826,
  0.1775380, 0.9668058, 0.0723974,
  0.0, 0.0, 0.9105199);
const P3_TO_SRGB = mat3x3f(
  1.2249402, -0.0420570, -0.0196376,
  -0.2249402, 1.0420570, -0.0786360,
  0.0, 0.0, 1.0982736);

// The photo's linear extended sRGB → linear Display P3, clipped to it.
fn toP3(c: vec3f) -> vec3f { return max(SRGB_TO_P3 * c, vec3f(0.0)); }

fn rgbToHsl(c: vec3f) -> vec3f {
  let maxC = max(c.r, max(c.g, c.b));
  let minC = min(c.r, min(c.g, c.b));
  let l = (maxC + minC) * 0.5;
  var s = 0.0;
  var h = 0.0;
  if (maxC != minC) {
    let d = maxC - minC;
    if (l > 0.5) { s = d / (2.0 - maxC - minC); } else { s = d / (maxC + minC); }
    if (maxC == c.r) {
      h = (c.g - c.b) / d;
      if (c.g < c.b) { h += 6.0; }
    } else if (maxC == c.g) {
      h = (c.b - c.r) / d + 2.0;
    } else {
      h = (c.r - c.g) / d + 4.0;
    }
    h /= 6.0;
  }
  return vec3f(h, s, l);
}

fn hue2rgb(p: f32, q: f32, tIn: f32) -> f32 {
  var t = tIn;
  if (t < 0.0) { t += 1.0; }
  if (t > 1.0) { t -= 1.0; }
  if (t < 1.0 / 6.0) { return p + (q - p) * 6.0 * t; }
  if (t < 0.5) { return q; }
  if (t < 2.0 / 3.0) { return p + (q - p) * (2.0 / 3.0 - t) * 6.0; }
  return p;
}

fn hslToRgb(hsl: vec3f) -> vec3f {
  let h = hsl.x;
  let s = hsl.y;
  let l = hsl.z;
  if (s == 0.0) { return vec3f(l); }
  var q = l + s - l * s;
  if (l < 0.5) { q = l * (1.0 + s); }
  let p = 2.0 * l - q;
  return vec3f(hue2rgb(p, q, h + 1.0 / 3.0), hue2rgb(p, q, h), hue2rgb(p, q, h - 1.0 / 3.0));
}

// Which HSL channel(s) a hue falls into (R, O, Y, G, A, B, P, M).
fn hslWeights(hue: f32) -> array<f32, 8> {
  var w = array<f32, 8>(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  var centers = array<f32, 8>(0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 280.0, 320.0);
  let h = fract(hue) * 360.0; // a hue just below red can round up to 1
  for (var i = 0; i < 8; i++) {
    let next = (i + 1) % 8;
    let c0 = centers[i];
    var c1 = centers[next];
    if (c1 < c0) { c1 += 360.0; }
    var hh = h;
    if (hh < c0) { hh += 360.0; }
    if (hh >= c0 && hh < c1) {
      let t = (hh - c0) / (c1 - c0);
      w[i] += 1.0 - t;
      w[next] += t;
    }
  }
  return w;
}

fn applyTint(rgb: vec3f, hue: f32, strength: f32) -> vec3f {
  if (strength <= 0.0) { return rgb; }
  let tintColor = hslToRgb(vec3f(hue / 360.0, 1.0, 0.5));
  return mix(rgb, rgb * tintColor * 2.0, strength * 0.3);
}

// SDR keeps the original [0, 1] clamps; HDR only drops negatives.
fn keepRange(c: vec3f) -> vec3f {
  if (P.hdr != 0) { return max(c, vec3f(0.0)); }
  return clamp(c, vec3f(0.0), vec3f(1.0));
}

// What the qualifier makes of a color it selects (gamma-encoded, 0 to 1). Only
// the hue is changed in HSL: there, a darker pastel would turn vivid.
fn changeQualified(hsl: vec3f) -> vec3f {
  var c = hslToRgb(vec3f(fract(hsl.x + P.qShift.x / 360.0), hsl.y, hsl.z));
  c = clamp(mix(vec3f(dot(c, LUMA)), c, 1.0 + P.qShift.y / 100.0), vec3f(0.0), vec3f(1.0));
  let lum = P.qShift.z / 100.0;
  if (lum < 0.0) { return c * (1.0 + 0.8 * lum); }
  return pow(c, vec3f(exp2(-1.5 * lum)));
}

fn band(v: f32, lo: f32, hi: f32, fade: f32) -> f32 {
  var k = 1.0;
  if (lo > 0.0) { k *= smoothstep(lo - fade, lo, v); }
  if (hi < 1.0) { k *= 1.0 - smoothstep(hi, hi + fade, v); }
  return k;
}

// How much of a color the qualifier selects, 0 to 1. Measured on what comes
// into the layer, so its other adjustments don't change the selection.
fn qualifierKey(colorIn: vec3f) -> f32 {
  if (P.qShift.w == 0.0) { return 0.0; }
  let g = pow(max(colorIn, vec3f(0.0)), vec3f(1.0 / 2.2));
  let maxC = max(g.r, max(g.g, g.b));
  let chroma = maxC - min(g.r, min(g.g, g.b));
  let peak = max(1.0, maxC);
  var key = band(chroma / max(maxC, 0.001), P.qRange.x, P.qRange.y, P.qHue.w)
    * band(min(dot(g, LUMA), 1.0), P.qRange.z, P.qRange.w, P.qHue.w);
  if (P.qHue.y < 180.0) {
    let away = abs(fract(rgbToHsl(g / peak).x - P.qHue.x / 360.0 + 0.5) - 0.5) * 360.0;
    key *= 1.0 - smoothstep(P.qHue.y, P.qHue.y + P.qHue.z, away);
    key *= smoothstep(0.0, 0.04, chroma / peak); // a gray has no hue
  }
  return key;
}

// The selection as it's shown: in color, the rest dark gray.
fn showSelection(c: vec3f, key: f32) -> vec3f {
  return mix(vec3f(min(dot(c, LUMA), 1.0) * 0.15), c, key);
}

// The full layer adjustment stack. Input and output are linear Display P3.
fn applyLayerAdjustments(colorIn: vec3f) -> vec3f {
  var color = colorIn * exp2(P.exposure);

  let temp = P.temperature / 100.0;
  let tintWB = P.tint / 100.0;
  color.r *= 1.0 + temp * 0.3;
  color.b *= 1.0 - temp * 0.3;
  color.g *= 1.0 + tintWB * 0.1;
  color.r *= 1.0 - tintWB * 0.05;
  color.b *= 1.0 - tintWB * 0.05;
  color = max(color, vec3f(0.0));

  var g = pow(color, vec3f(1.0 / 2.2));
  let lum = dot(g, LUMA);
  g += smoothstep(0.5, 1.0, lum) * (P.whites / 200.0);
  g += (1.0 - smoothstep(0.0, 0.5, lum)) * (P.blacks / 200.0);
  g += smoothstep(0.3, 0.9, lum) * (P.highlights / 200.0);
  g += (1.0 - smoothstep(0.1, 0.7, lum)) * (P.shadows / 200.0);

  let contrastFactor = 1.0 + P.contrast / 100.0;
  g = (g - 0.5) * contrastFactor + 0.5;
  g = keepRange(g);

  // HSL math needs [0, 1]: an HDR color is scaled down by its peak for it
  // and back up after (SDR colors have a peak of 1, so nothing changes).
  let peak = max(1.0, max(g.r, max(g.g, g.b)));
  var hsl = rgbToHsl(g / peak);
  let w = hslWeights(hsl.x);
  var hueShift = 0.0;
  var satShift = 0.0;
  var lumShift = 0.0;
  for (var i = 0u; i < 8u; i++) {
    hueShift += w[i] * P.hslHue[i / 4u][i % 4u] / 360.0;
    satShift += w[i] * P.hslSat[i / 4u][i % 4u] / 100.0;
    lumShift += w[i] * P.hslLum[i / 4u][i % 4u] / 100.0;
  }
  // A gray has no hue (rounding gives it a random one): leave its brightness.
  let unit = g / peak;
  let chroma = max(unit.r, max(unit.g, unit.b)) - min(unit.r, min(unit.g, unit.b));
  lumShift *= smoothstep(0.0, 0.04, chroma);
  let key = qualifierKey(colorIn);
  hsl.x = fract(hsl.x + hueShift);
  hsl.y = clamp(hsl.y + satShift * hsl.y, 0.0, 1.0);
  hsl.z = clamp(hsl.z + lumShift * 0.5, 0.0, 1.0);
  g = hslToRgb(hsl) * peak;
  // A partly selected color is a blend, not a smaller shift: a hue on its way
  // to the other side would pass through every color between.
  if (key > 0.0) { g = mix(g, changeQualified(hsl) * peak, key); }

  let vib = P.vibrance / 100.0;
  let maxChannel = max(g.r, max(g.g, g.b));
  let minChannel = min(g.r, min(g.g, g.b));
  let currentSat = (maxChannel - minChannel) / max(maxChannel, 0.001);
  let vibAmount = vib * (1.0 - currentSat);
  let vibGray = vec3f(dot(g, LUMA));
  g = mix(vibGray, g, 1.0 + vibAmount);

  let sat = 1.0 + P.saturation / 100.0;
  let gray = vec3f(dot(g, LUMA));
  g = mix(gray, g, sat);
  g = keepRange(g);

  let lumAfter = dot(g, LUMA);
  let shadowWeight = 1.0 - smoothstep(0.0, 0.4, lumAfter);
  g = applyTint(g, P.shadowsHue, P.shadowsSat / 100.0 * shadowWeight);
  let midWeight = smoothstep(0.0, 0.3, lumAfter) * (1.0 - smoothstep(0.7, 1.0, lumAfter));
  g = applyTint(g, P.midtonesHue, P.midtonesSat / 100.0 * midWeight);
  let highWeight = smoothstep(0.5, 1.0, lumAfter);
  g = applyTint(g, P.highlightsHue, P.highlightsSat / 100.0 * highWeight);
  g = keepRange(g);

  return pow(g, vec3f(2.2));
}

fn rotateUv(uv: vec2f, rot: i32) -> vec2f {
  if (rot == 1) { return vec2f(uv.y, 1.0 - uv.x); }
  if (rot == 2) { return vec2f(1.0 - uv.x, 1.0 - uv.y); }
  if (rot == 3) { return vec2f(1.0 - uv.y, uv.x); }
  return uv;
}

// Linear → encoded, with the curve sRGB and Display P3 share; above 1.0 it
// simply continues (extended range).
fn srgbEncode(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return select(lo, hi, c >= vec3f(0.0031308));
}

fn srgbDecode(c: vec3f) -> vec3f {
  let lo = c / 12.92;
  let hi = pow((c + 0.055) / 1.055, vec3f(2.4));
  return select(lo, hi, c > vec3f(0.04045));
}

// Fits highlights into what the screen can show (`P.headroom`, 1 = SDR
// white): unchanged up to 80% of it, then a soft shoulder instead of a clip.
fn fitHeadroom(c: vec3f) -> vec3f {
  let peak = max(c.r, max(c.g, c.b));
  let knee = 0.8 * P.headroom;
  if (peak <= knee) { return c; }
  let span = P.headroom - knee;
  let mapped = knee + span * (1.0 - exp(-(peak - knee) / span));
  return c * (mapped / peak);
}

fn shapeForOutput(c: vec3f) -> vec3f {
  if (P.outMode == 1 || P.outMode == 3) { return fitHeadroom(c); }
  return c;
}

// A linear Display P3 color as the output holds it, encoded.
fn encodeOut(c: vec3f) -> vec3f {
  var shaped = shapeForOutput(c);
  if (P.srgbOut != 0) { shaped = max(P3_TO_SRGB * shaped, vec3f(0.0)); }
  return srgbEncode(shaped);
}

// Pass 1: global adjustments, original → adjusted (with the rotation).
@fragment fn adjustMain(v: VOut) -> @location(0) vec4f {
  let c = textureSampleLevel(srcTex, samp, rotateUv(v.uv, P.rotation), 0.0).rgb;
  let color = toP3(c);
  var adjusted = applyLayerAdjustments(color);
  if (P.showKey != 0) { adjusted = showSelection(adjusted, qualifierKey(color)); }
  return vec4f(adjusted, 1.0);
}

// Pass 2+: one Local Look (mask) each; the last one writes the output.
@fragment fn compositeMain(v: VOut) -> @location(0) vec4f {
  var adjUv = v.uv;
  if (P.directSample != 0) { adjUv = rotateUv(v.uv, P.rotation); }
  var adjusted = textureSampleLevel(srcTex, samp, adjUv, 0.0).rgb;
  if (P.directSample != 0) { adjusted = toP3(adjusted); }

  var blended = adjusted;
  if (P.hasMask != 0) {
    let rawMask = textureSampleLevel(maskTex, samp, v.uv, 0.0).r;
    let mask = mix(rawMask, 1.0 - rawMask, f32(P.invertMask));
    blended = mix(adjusted, applyLayerAdjustments(adjusted), mask);
    if (P.showKey != 0) { blended = showSelection(blended, qualifierKey(adjusted) * mask); }
  }
  if (P.finalPass == 0) { return vec4f(blended, 1.0); }

  // Output: encoded (extended above 1 for HDR), with the unsharp mask.
  var outC = encodeOut(blended);
  if (P.sharpness > 0.0) {
    let texel = 1.0 / vec2f(textureDimensions(srcTex, 0));
    let sharp = P.sharpness / 100.0 * 1.5;
    var blur = encodeOut(textureSampleLevel(srcTex, samp, adjUv + vec2f(-texel.x, 0.0), 0.0).rgb);
    blur += encodeOut(textureSampleLevel(srcTex, samp, adjUv + vec2f(texel.x, 0.0), 0.0).rgb);
    blur += encodeOut(textureSampleLevel(srcTex, samp, adjUv + vec2f(0.0, -texel.y), 0.0).rgb);
    blur += encodeOut(textureSampleLevel(srcTex, samp, adjUv + vec2f(0.0, texel.y), 0.0).rgb);
    blur *= 0.25;
    outC = outC + (outC - blur) * sharp;
  }
  if (P.outMode == 0) { return vec4f(clamp(outC, vec3f(0.0), vec3f(1.0)), 1.0); }
  outC = max(outC, vec3f(0.0));
  if (P.outMode >= 2) { return vec4f(srgbDecode(outC), 1.0); }
  return vec4f(outC, 1.0);
}

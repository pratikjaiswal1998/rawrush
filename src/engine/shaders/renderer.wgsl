// WebGPU renderer (gpu-pipeline.ts): the same adjustment stack as the WebGL
// shaders (layer-adjustments.glsl, adjust.glsl, composite.glsl), line for
// line, plus HDR. With `hdr` set, values above 1.0 (brighter than SDR white)
// survive every step instead of being clamped, and the final pass can write
// them to an extended-range canvas.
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
  pad0: f32,
  pad1: f32,
  pad2: f32,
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

const LUMA = vec3f(0.2126, 0.7152, 0.0722);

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
  let h = hue * 360.0;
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

// The full layer adjustment stack. Input and output are linear.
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
  hsl.x = fract(hsl.x + hueShift);
  hsl.y = clamp(hsl.y + satShift * hsl.y, 0.0, 1.0);
  hsl.z = clamp(hsl.z + lumShift * 0.5, 0.0, 1.0);
  g = hslToRgb(hsl) * peak;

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

// Linear → sRGB; above 1.0 the curve simply continues (extended sRGB).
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

// Pass 1: global adjustments, original → adjusted (with the rotation).
@fragment fn adjustMain(v: VOut) -> @location(0) vec4f {
  let c = textureSampleLevel(srcTex, samp, rotateUv(v.uv, P.rotation), 0.0).rgb;
  return vec4f(applyLayerAdjustments(c), 1.0);
}

// Pass 2+: one Local Look (mask) each; the last one writes the output.
@fragment fn compositeMain(v: VOut) -> @location(0) vec4f {
  var adjUv = v.uv;
  if (P.directSample != 0) { adjUv = rotateUv(v.uv, P.rotation); }
  let adjusted = textureSampleLevel(srcTex, samp, adjUv, 0.0).rgb;

  var blended = adjusted;
  if (P.hasMask != 0) {
    let rawMask = textureSampleLevel(maskTex, samp, v.uv, 0.0).r;
    let mask = mix(rawMask, 1.0 - rawMask, f32(P.invertMask));
    blended = mix(adjusted, applyLayerAdjustments(adjusted), mask);
  }
  if (P.finalPass == 0) { return vec4f(blended, 1.0); }

  // Output: sRGB-encoded (extended above 1 for HDR), with the unsharp mask.
  var outC = srgbEncode(shapeForOutput(blended));
  if (P.sharpness > 0.0) {
    let texel = 1.0 / vec2f(textureDimensions(srcTex, 0));
    let sharp = P.sharpness / 100.0 * 1.5;
    var blur = srgbEncode(shapeForOutput(textureSampleLevel(srcTex, samp, adjUv + vec2f(-texel.x, 0.0), 0.0).rgb));
    blur += srgbEncode(shapeForOutput(textureSampleLevel(srcTex, samp, adjUv + vec2f(texel.x, 0.0), 0.0).rgb));
    blur += srgbEncode(shapeForOutput(textureSampleLevel(srcTex, samp, adjUv + vec2f(0.0, -texel.y), 0.0).rgb));
    blur += srgbEncode(shapeForOutput(textureSampleLevel(srcTex, samp, adjUv + vec2f(0.0, texel.y), 0.0).rgb));
    blur *= 0.25;
    outC = outC + (outC - blur) * sharp;
  }
  if (P.outMode == 0) { return vec4f(clamp(outC, vec3f(0.0), vec3f(1.0)), 1.0); }
  outC = max(outC, vec3f(0.0));
  if (P.outMode >= 2) { return vec4f(srgbDecode(outC), 1.0); }
  return vec4f(outC, 1.0);
}

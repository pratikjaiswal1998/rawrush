// Shared layer-adjustment pipeline.
// This snippet is string-injected into adjust.glsl and composite.glsl at
// module load time (see `injectLayerAdjustments` in pipeline.ts). The
// including shader must declare these uniforms:
//   uExposure, uContrast, uHighlights, uShadows, uWhites, uBlacks
//   uTemperature, uTint, uVibrance, uSaturation
//   uHslHue[8], uHslSat[8], uHslLum[8]
//   uShadowsHue, uShadowsSat, uMidtonesHue, uMidtonesSat,
//   uHighlightsHue, uHighlightsSat

// Colors, as in renderer.wgsl: the photo comes in as linear extended sRGB,
// where a color outside sRGB has a channel below 0. Every step works in linear
// Display P3 instead, and the picture goes out in Display P3.
const mat3 SRGB_TO_P3 = mat3(
  0.8224620, 0.0331942, 0.0170826,
  0.1775380, 0.9668058, 0.0723974,
  0.0, 0.0, 0.9105199);

// Luminance of linear Display P3.
const vec3 LUMA = vec3(0.2290, 0.6917, 0.0793);

// The photo's linear extended sRGB → linear Display P3, clipped to it.
vec3 toP3(vec3 c) { return max(SRGB_TO_P3 * c, vec3(0.0)); }

vec3 rgbToHsl(vec3 c) {
  float maxC = max(c.r, max(c.g, c.b));
  float minC = min(c.r, min(c.g, c.b));
  float l = (maxC + minC) * 0.5;
  float s = 0.0;
  float h = 0.0;
  if (maxC != minC) {
    float d = maxC - minC;
    s = l > 0.5 ? d / (2.0 - maxC - minC) : d / (maxC + minC);
    if (maxC == c.r) {
      h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
    } else if (maxC == c.g) {
      h = (c.b - c.r) / d + 2.0;
    } else {
      h = (c.r - c.g) / d + 4.0;
    }
    h /= 6.0;
  }
  return vec3(h, s, l);
}

float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
  return p;
}

vec3 hslToRgb(vec3 hsl) {
  float h = hsl.x, s = hsl.y, l = hsl.z;
  if (s == 0.0) return vec3(l);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  return vec3(
    hue2rgb(p, q, h + 1.0/3.0),
    hue2rgb(p, q, h),
    hue2rgb(p, q, h - 1.0/3.0)
  );
}

// Determine which HSL channel(s) a hue falls into.
// Channel order (matches UI): R=0, O=1, Y=2, G=3, A=4, B=5, P=6, M=7
void getHslChannelWeights(float hue, out float weights[8]) {
  for (int i = 0; i < 8; i++) weights[i] = 0.0;
  float h = fract(hue) * 360.0; // a hue just below red can round up to 1
  float centers[8];
  centers[0] = 0.0;   // Red
  centers[1] = 30.0;  // Orange
  centers[2] = 60.0;  // Yellow
  centers[3] = 120.0; // Green
  centers[4] = 180.0; // Aqua
  centers[5] = 240.0; // Blue
  centers[6] = 280.0; // Purple
  centers[7] = 320.0; // Magenta
  for (int i = 0; i < 8; i++) {
    int nextIdx = (i + 1) % 8;
    float c0 = centers[i];
    float c1 = centers[nextIdx];
    if (c1 < c0) c1 += 360.0;
    float hh = h;
    if (hh < c0) hh += 360.0;
    float range = c1 - c0;
    if (hh >= c0 && hh < c1) {
      float t = (hh - c0) / range;
      weights[i] += 1.0 - t;
      weights[nextIdx] += t;
    }
  }
}

// Tint a color toward a target hue at a given strength (0-1).
vec3 applyTint(vec3 rgb, float hue, float strength) {
  if (strength <= 0.0) return rgb;
  vec3 tintColor = hslToRgb(vec3(hue / 360.0, 1.0, 0.5));
  return mix(rgb, rgb * tintColor * 2.0, strength * 0.3);
}

// Apply the full layer adjustment stack. Input and output: linear Display P3.
vec3 applyLayerAdjustments(vec3 color) {
  // Exposure (linear space). exp2 is GPU-friendlier than pow(2.0, x).
  color *= exp2(uExposure);

  // White balance (linear space).
  float temp = uTemperature / 100.0;
  float tintWB = uTint / 100.0;
  color.r *= 1.0 + temp * 0.3;
  color.b *= 1.0 - temp * 0.3;
  color.g *= 1.0 + tintWB * 0.1;
  color.r *= 1.0 - tintWB * 0.05;
  color.b *= 1.0 - tintWB * 0.05;
  color = max(color, vec3(0.0));

  // Convert to perceptual space for tone adjustments.
  vec3 gamma = pow(color, vec3(1.0 / 2.2));
  float lum = dot(gamma, LUMA);

  // Whites / Blacks / Highlights / Shadows (luminance-zoned offsets).
  gamma += smoothstep(0.5, 1.0, lum) * (uWhites / 200.0);
  gamma += (1.0 - smoothstep(0.0, 0.5, lum)) * (uBlacks / 200.0);
  gamma += smoothstep(0.3, 0.9, lum) * (uHighlights / 200.0);
  gamma += (1.0 - smoothstep(0.1, 0.7, lum)) * (uShadows / 200.0);

  // Contrast (pivot around mid-gray).
  float contrastFactor = 1.0 + uContrast / 100.0;
  gamma = (gamma - 0.5) * contrastFactor + 0.5;
  gamma = clamp(gamma, 0.0, 1.0);

  // HSL per-channel adjustments.
  vec3 hsl = rgbToHsl(gamma);
  float hslWeights[8];
  getHslChannelWeights(hsl.x, hslWeights);
  float hueShift = 0.0;
  float satShift = 0.0;
  float lumShift = 0.0;
  for (int i = 0; i < 8; i++) {
    hueShift += hslWeights[i] * uHslHue[i] / 360.0;
    satShift += hslWeights[i] * uHslSat[i] / 100.0;
    lumShift += hslWeights[i] * uHslLum[i] / 100.0;
  }
  // A gray has no hue (rounding gives it a random one): leave its brightness.
  float chroma = max(gamma.r, max(gamma.g, gamma.b)) - min(gamma.r, min(gamma.g, gamma.b));
  lumShift *= smoothstep(0.0, 0.04, chroma);
  hsl.x = fract(hsl.x + hueShift);
  hsl.y = clamp(hsl.y + satShift * hsl.y, 0.0, 1.0);
  hsl.z = clamp(hsl.z + lumShift * 0.5, 0.0, 1.0);
  gamma = hslToRgb(hsl);

  // Vibrance (selective saturation: less-saturated pixels get more boost).
  float vib = uVibrance / 100.0;
  float maxChannel = max(gamma.r, max(gamma.g, gamma.b));
  float minChannel = min(gamma.r, min(gamma.g, gamma.b));
  float currentSat = (maxChannel - minChannel) / max(maxChannel, 0.001);
  float vibAmount = vib * (1.0 - currentSat);
  // Gray must come from the *current* color — `lum` above predates the tone
  // curve and HSL stages, so reusing it would shift brightness, not saturation.
  vec3 vibGray = vec3(dot(gamma, LUMA));
  gamma = mix(vibGray, gamma, 1.0 + vibAmount);

  // Saturation (global).
  float sat = 1.0 + uSaturation / 100.0;
  vec3 gray = vec3(dot(gamma, LUMA));
  gamma = mix(gray, gamma, sat);
  gamma = clamp(gamma, 0.0, 1.0);

  // Color grading (split toning: shadows / midtones / highlights).
  float lumAfter = dot(gamma, LUMA);
  float shadowWeight = 1.0 - smoothstep(0.0, 0.4, lumAfter);
  gamma = applyTint(gamma, uShadowsHue, uShadowsSat / 100.0 * shadowWeight);
  float midWeight = smoothstep(0.0, 0.3, lumAfter) * (1.0 - smoothstep(0.7, 1.0, lumAfter));
  gamma = applyTint(gamma, uMidtonesHue, uMidtonesSat / 100.0 * midWeight);
  float highWeight = smoothstep(0.5, 1.0, lumAfter);
  gamma = applyTint(gamma, uHighlightsHue, uHighlightsSat / 100.0 * highWeight);
  gamma = clamp(gamma, 0.0, 1.0);

  // Convert back to linear.
  return pow(gamma, vec3(2.2));
}

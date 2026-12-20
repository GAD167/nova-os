/**
 * Original GLSL Shaders for AETHER-FLUX:
 * 3D Simplex Noise ferrofluid displacement, holographic Fresnel rim iridescence,
 * sweeping optical scan plane, and FFT-reactive orbital starlight particles.
 */

export const CORE_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uBass;
  uniform float uMid;
  uniform float uHigh;
  uniform float uNoiseAmp;
  uniform float uNoiseFreq;
  uniform float uNoiseSpeed;
  uniform float uFacetMix;
  uniform float uRibbonMix;
  uniform float uPulseRate;

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;
  varying float vNoise;
  varying float vRimSeed;

  // Compact 3D Simplex Noise (Ashima Arts / Ian McEwan, MIT)
  vec4 permute(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i  = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod(i, 289.0);
    vec4 p = permute(permute(permute(
              i.z + vec4(0.0, i1.z, i2.z, 1.0))
            + i.y + vec4(0.0, i1.y, i2.y, 1.0))
            + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 1.0 / 7.0;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }

  void main() {
    float t = uTime * uNoiseSpeed;
    vec3 dir = normalize(position);

    // Organic ferrofluid + harmonic mid-frequency ripples
    float n1 = snoise(dir * uNoiseFreq + vec3(t * 0.65, -t * 0.42, t * 0.35));
    float n2 = snoise(dir * (uNoiseFreq * 2.1) - vec3(t * 0.5, t * 0.72, -t * 0.28)) * 0.45;
    float ferro = n1 + n2;

    // Subtle crystalline faceting ridges for coding / vision / confirm forms
    float ridge = (1.0 - abs(n1)) * 0.55 - 0.15;
    float blended = mix(ferro, ridge, uFacetMix);

    // Aurora wave swirl for creative form
    float auroraWave = sin(dir.y * 5.0 + t * 2.2 + n1 * 2.5) * cos(dir.x * 3.5 - t * 1.4);
    float totalNoise = mix(blended, blended * 0.5 + auroraWave * 0.9, uRibbonMix);

    float heartbeat = sin(uTime * uPulseRate) * 0.025 + uBass * 0.16;
    float disp = totalNoise * (uNoiseAmp + uMid * 0.22) + heartbeat;

    vec3 displaced = position + normal * disp;
    vNoise = totalNoise;
    vLocalPos = displaced;
    vRimSeed = abs(n2) + uHigh * 0.35;

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPos.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const CORE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uBass;
  uniform float uMid;
  uniform float uHigh;
  uniform vec3 uCoreColor;
  uniform vec3 uRimColor;
  uniform vec3 uAccentColor;
  uniform float uScanMix;
  uniform float uRibbonMix;
  uniform float uFacetMix;
  uniform float uOpacity;

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalPos;
  varying float vNoise;
  varying float vRimSeed;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndv = clamp(dot(N, V), 0.0, 1.0);

    // Sharp Fresnel holographic rim + iridescent color shift
    float fresnel = pow(1.0 - ndv, 2.35);
    float innerGlow = pow(1.0 - ndv, 4.6);

    float shift = 0.5 + 0.5 * sin(vLocalPos.y * 2.4 + vLocalPos.x * 1.7 + uTime * 0.9 + vNoise * 2.2);
    vec3 edgeColor = mix(uRimColor, uAccentColor, shift * 0.72 + uRibbonMix * 0.22);

    // Deep obsidian-indigo core with specular ferrofluid shimmer
    vec3 L = normalize(vec3(2.2, 3.4, 4.0));
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), mix(36.0, 14.0, uFacetMix));

    vec3 color = mix(uCoreColor, edgeColor, fresnel * 0.95);
    color += edgeColor * innerGlow * (0.65 + uBass * 0.75 + uHigh * 0.45);
    color += mix(uRimColor, vec3(1.0), 0.65) * spec * (0.55 + uMid * 0.4);

    // Crystalline internal energy veins
    float vein = smoothstep(0.68, 0.92, abs(sin(vNoise * 6.0 + uTime * 0.5)));
    color += uAccentColor * vein * (0.14 + uMid * 0.22);

    // Sweeping optical scan plane for Vision / Schedule forms
    if (uScanMix > 0.01) {
      float scanY = sin(uTime * 1.8) * 1.18;
      float band = exp(-pow((vLocalPos.y - scanY) * 9.5, 2.0));
      color += mix(uRimColor, vec3(0.95, 1.0, 1.0), 0.55) * band * uScanMix * 1.25;
    }

    // Subdued chromatic pulse sparkle on highs
    float sparkle = pow(max(0.0, sin(vRimSeed * 18.0 + uTime * 4.0)), 10.0) * uHigh;
    color += vec3(0.85, 0.97, 1.0) * sparkle * 0.55;

    float alpha = clamp((0.68 + fresnel * 0.34) * uOpacity, 0.0, 1.0);
    gl_FragColor = vec4(color, alpha);
  }
`;

export const PARTICLE_VERTEX_SHADER = /* glsl */ `
  attribute float aScale;
  attribute float aPhase;

  uniform float uTime;
  uniform float uHigh;
  uniform float uBass;
  uniform float uSpeed;
  uniform float uSplitWave;
  uniform float uRibbonMix;
  uniform float uPixelRatio;

  varying float vAlpha;
  varying float vTint;

  void main() {
    vec3 pos = position;
    float t = uTime * uSpeed + aPhase;

    // Gentle orbital drift in 3D space (no flat Jarvis rings)
    float radius = length(pos);
    float angle = t * (0.35 + 0.2 / max(radius, 0.5));
    float ca = cos(angle);
    float sa = sin(angle);
    pos.xz = mat2(ca, -sa, sa, ca) * pos.xz;

    // Twin harmonic wave alignment for translator mode
    float waveY = sin(pos.x * 2.2 + uTime * 2.6 + aPhase) * 0.42;
    pos.y = mix(pos.y + sin(t * 1.2) * 0.09, waveY, uSplitWave);

    // Flowing aurora swirl for creative mode
    pos.y += cos(pos.z * 1.6 - uTime * 1.8 + aPhase) * 0.34 * uRibbonMix;

    // Subtle FFT breathe
    pos *= 1.0 + uBass * 0.14;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPos;

    float spark = 1.0 + uHigh * 1.35 * abs(sin(uTime * 5.0 + aPhase * 3.0));
    gl_PointSize = clamp((aScale * spark * 22.0 * uPixelRatio) / max(-mvPos.z, 0.8), 1.5, 9.5);
    vAlpha = clamp(0.32 + 0.55 * abs(sin(uTime * 1.2 + aPhase)) + uHigh * 0.3, 0.2, 1.0);
    vTint = fract(aPhase * 0.3183);
  }
`;

export const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uRimColor;
  uniform vec3 uAccentColor;

  varying float vAlpha;
  varying float vTint;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;
    float glow = smoothstep(0.5, 0.0, d);
    glow = glow * glow;
    vec3 col = mix(uRimColor, uAccentColor, vTint);
    col = mix(col, vec3(1.0), smoothstep(0.18, 0.0, d) * 0.65);
    gl_FragColor = vec4(col, glow * vAlpha);
  }
`;

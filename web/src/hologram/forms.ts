import type { HologramForm } from '../types/nova';

export interface FormPalette {
  label: string;
  coreColor: [number, number, number];
  rimColor: [number, number, number];
  accentColor: [number, number, number];
  noiseAmp: number;
  noiseFreq: number;
  noiseSpeed: number;
  facetMix: number;
  splitWave: number;
  ribbonMix: number;
  scanMix: number;
  pulseRate: number;
  wireOpacity: number;
  shieldOpacity: number;
  particleSpeed: number;
}

export const FORM_CONFIGS: Record<HologramForm, FormPalette> = {
  ambient: {
    label: 'Aether Pearl',
    coreColor: [0.03, 0.06, 0.16],
    rimColor: [0.22, 0.88, 1.0],
    accentColor: [0.46, 0.36, 1.0],
    noiseAmp: 0.22,
    noiseFreq: 1.55,
    noiseSpeed: 0.55,
    facetMix: 0.05,
    splitWave: 0.0,
    ribbonMix: 0.0,
    scanMix: 0.0,
    pulseRate: 1.1,
    wireOpacity: 0.12,
    shieldOpacity: 0.0,
    particleSpeed: 0.22,
  },
  coding: {
    label: 'Cyber Lattice',
    coreColor: [0.01, 0.09, 0.08],
    rimColor: [0.08, 0.96, 0.68],
    accentColor: [0.16, 0.78, 1.0],
    noiseAmp: 0.09,
    noiseFreq: 2.8,
    noiseSpeed: 0.75,
    facetMix: 0.95,
    splitWave: 0.0,
    ribbonMix: 0.0,
    scanMix: 0.12,
    pulseRate: 2.0,
    wireOpacity: 0.78,
    shieldOpacity: 0.0,
    particleSpeed: 0.42,
  },
  vision: {
    label: 'Optical Prism',
    coreColor: [0.02, 0.07, 0.16],
    rimColor: [0.42, 0.96, 1.0],
    accentColor: [0.72, 0.86, 1.0],
    noiseAmp: 0.06,
    noiseFreq: 2.2,
    noiseSpeed: 0.45,
    facetMix: 0.78,
    splitWave: 0.0,
    ribbonMix: 0.0,
    scanMix: 1.0,
    pulseRate: 1.6,
    wireOpacity: 0.32,
    shieldOpacity: 0.0,
    particleSpeed: 0.28,
  },
  creative: {
    label: 'Aurora Ribbons',
    coreColor: [0.12, 0.03, 0.14],
    rimColor: [0.98, 0.32, 0.86],
    accentColor: [1.0, 0.66, 0.22],
    noiseAmp: 0.34,
    noiseFreq: 1.85,
    noiseSpeed: 0.85,
    facetMix: 0.08,
    splitWave: 0.0,
    ribbonMix: 1.0,
    scanMix: 0.0,
    pulseRate: 1.4,
    wireOpacity: 0.16,
    shieldOpacity: 0.0,
    particleSpeed: 0.55,
  },
  translator: {
    label: 'Harmonic Twins',
    coreColor: [0.01, 0.07, 0.14],
    rimColor: [0.14, 0.94, 0.92],
    accentColor: [0.35, 0.54, 1.0],
    noiseAmp: 0.18,
    noiseFreq: 2.4,
    noiseSpeed: 0.95,
    facetMix: 0.12,
    splitWave: 1.0,
    ribbonMix: 0.25,
    scanMix: 0.0,
    pulseRate: 2.4,
    wireOpacity: 0.22,
    shieldOpacity: 0.0,
    particleSpeed: 0.48,
  },
  schedule: {
    label: 'Chrono Core',
    coreColor: [0.04, 0.05, 0.18],
    rimColor: [0.46, 0.68, 1.0],
    accentColor: [0.72, 0.42, 1.0],
    noiseAmp: 0.1,
    noiseFreq: 3.1,
    noiseSpeed: 0.38,
    facetMix: 0.55,
    splitWave: 0.0,
    ribbonMix: 0.0,
    scanMix: 0.35,
    pulseRate: 3.14,
    wireOpacity: 0.45,
    shieldOpacity: 0.0,
    particleSpeed: 0.34,
  },
  confirm: {
    label: 'Aegis Shield',
    coreColor: [0.14, 0.08, 0.02],
    rimColor: [1.0, 0.74, 0.18],
    accentColor: [1.0, 0.92, 0.48],
    noiseAmp: 0.07,
    noiseFreq: 2.6,
    noiseSpeed: 0.6,
    facetMix: 0.9,
    splitWave: 0.0,
    ribbonMix: 0.0,
    scanMix: 0.25,
    pulseRate: 2.8,
    wireOpacity: 0.56,
    shieldOpacity: 0.85,
    particleSpeed: 0.24,
  },
};

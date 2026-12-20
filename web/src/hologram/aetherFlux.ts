import * as THREE from 'three';
import type { FftBands, HologramForm, QualityTier } from '../types/nova';
import { FORM_CONFIGS } from './forms';
import {
  CORE_FRAGMENT_SHADER,
  CORE_VERTEX_SHADER,
  PARTICLE_FRAGMENT_SHADER,
  PARTICLE_VERTEX_SHADER,
} from './shaders';

interface TierProfile {
  subdivisions: number;
  particles: number;
  maxDpr: number;
}

const TIER_PROFILES: Record<QualityTier, TierProfile> = {
  high: { subdivisions: 5, particles: 1200, maxDpr: 1.5 },
  balanced: { subdivisions: 4, particles: 850, maxDpr: 1.25 },
  low: { subdivisions: 3, particles: 600, maxDpr: 1.0 },
};

export interface HologramTelemetry {
  fps: number;
  tier: QualityTier;
  form: HologramForm;
  particles: number;
}

/**
 * AETHER-FLUX — Original biomorphic ferrofluid & crystalline Three.js hologram.
 * Zero per-frame object allocations, capped DPR <= 1.5, pauses when hidden,
 * and steps down quality automatically if FPS drops below 40.
 */
export class AetherFluxHologram {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly root: THREE.Group;

  private coreMesh: THREE.Mesh;
  private twinLeft: THREE.Mesh;
  private twinRight: THREE.Mesh;
  private latticeMesh: THREE.LineSegments;
  private shieldMesh: THREE.Mesh;
  private auroraGroup: THREE.Group;
  private particles!: THREE.Points;

  private readonly coreUniforms: Record<string, THREE.IUniform>;
  private readonly particleUniforms: Record<string, THREE.IUniform>;
  private readonly latticeMat: THREE.LineBasicMaterial;
  private readonly shieldMat: THREE.MeshBasicMaterial;
  private readonly auroraMats: THREE.MeshBasicMaterial[] = [];

  private currentForm: HologramForm = 'ambient';
  private tier: QualityTier;
  private autoQuality = true;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsedSec = 0;

  // Interactive camera/core targets (zero-allocation scalars)
  private rotY = 0;
  private rotX = 0;
  private targetRotY = 0;
  private targetRotX = 0;
  private camZ = 4.35;
  private targetCamZ = 4.35;
  private groupScale = 1.0;
  private targetGroupScale = 1.0;
  private gestureActiveUntilMs = 0;
  private grabX = 0;
  private grabY = 0;
  private targetGrabX = 0;
  private targetGrabY = 0;
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;

  // Smooth morph parameters (lerped in place)
  private morphNoiseAmp = 0.22;
  private morphNoiseFreq = 1.55;
  private morphNoiseSpeed = 0.55;
  private morphFacetMix = 0.05;
  private morphSplitWave = 0;
  private morphRibbonMix = 0;
  private morphScanMix = 0;
  private morphPulseRate = 1.1;
  private morphWireOpacity = 0.12;
  private morphShieldOpacity = 0;
  private morphParticleSpeed = 0.22;

  private readonly coreColor = new THREE.Color(0.03, 0.06, 0.16);
  private readonly rimColor = new THREE.Color(0.22, 0.88, 1.0);
  private readonly accentColor = new THREE.Color(0.46, 0.36, 1.0);
  private readonly tmpCore = new THREE.Color();
  private readonly tmpRim = new THREE.Color();
  private readonly tmpAccent = new THREE.Color();

  // Rolling FPS tracker for adaptive quality step-down
  private fpsSamples = 0;
  private fpsAccumMs = 0;
  private lowFpsStrikes = 0;
  private lastReportedFps = 60;

  private readonly sampleBands: (dtSec: number) => FftBands;
  private readonly onTelemetry?: (t: HologramTelemetry) => void;

  constructor(
    canvas: HTMLCanvasElement,
    options: {
      sampleBands: (dtSec: number) => FftBands;
      initialTier?: QualityTier | 'auto';
      onTelemetry?: (t: HologramTelemetry) => void;
    },
  ) {
    this.canvas = canvas;
    this.sampleBands = options.sampleBands;
    this.onTelemetry = options.onTelemetry;

    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const hwCores = navigator.hardwareConcurrency ?? 4;
    if (options.initialTier && options.initialTier !== 'auto') {
      this.tier = options.initialTier;
      this.autoQuality = false;
    } else {
      this.tier = coarsePointer || hwCores <= 4 ? 'balanced' : 'high';
      this.autoQuality = true;
    }

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: this.tier !== 'low',
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x03060c, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, TIER_PROFILES[this.tier].maxDpr));

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x03060c, 0.085);

    this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 40);
    this.camera.position.set(0, 0, this.camZ);

    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.coreUniforms = {
      uTime: { value: 0 },
      uBass: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uNoiseAmp: { value: this.morphNoiseAmp },
      uNoiseFreq: { value: this.morphNoiseFreq },
      uNoiseSpeed: { value: this.morphNoiseSpeed },
      uFacetMix: { value: this.morphFacetMix },
      uRibbonMix: { value: this.morphRibbonMix },
      uScanMix: { value: this.morphScanMix },
      uPulseRate: { value: this.morphPulseRate },
      uCoreColor: { value: this.coreColor },
      uRimColor: { value: this.rimColor },
      uAccentColor: { value: this.accentColor },
      uOpacity: { value: 1.0 },
    };

    const coreMat = new THREE.ShaderMaterial({
      vertexShader: CORE_VERTEX_SHADER,
      fragmentShader: CORE_FRAGMENT_SHADER,
      uniforms: this.coreUniforms,
      transparent: true,
      depthWrite: true,
    });

    const coreGeo = new THREE.IcosahedronGeometry(1.06, TIER_PROFILES[this.tier].subdivisions);
    this.coreMesh = new THREE.Mesh(coreGeo, coreMat);
    this.root.add(this.coreMesh);

    // Twin harmonic orbs (shown cleanly in `translator` form)
    const twinGeo = new THREE.IcosahedronGeometry(0.48, 3);
    const twinMat = coreMat.clone();
    this.twinLeft = new THREE.Mesh(twinGeo, twinMat);
    this.twinRight = new THREE.Mesh(twinGeo, twinMat);
    this.twinLeft.visible = false;
    this.twinRight.visible = false;
    this.root.add(this.twinLeft, this.twinRight);

    // Sharp cyber-lattice wireframe overlay (`coding` / `vision` / `schedule`)
    const wireGeo = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.38, 1));
    this.latticeMat = new THREE.LineBasicMaterial({
      color: 0x3ef5c5,
      transparent: true,
      opacity: this.morphWireOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.latticeMesh = new THREE.LineSegments(wireGeo, this.latticeMat);
    this.root.add(this.latticeMesh);

    // Crystalline shield shell (`confirm` state)
    const shieldGeo = new THREE.DodecahedronGeometry(1.52, 0);
    this.shieldMat = new THREE.MeshBasicMaterial({
      color: 0xffbc3b,
      wireframe: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.shieldMesh = new THREE.Mesh(shieldGeo, this.shieldMat);
    this.shieldMesh.visible = false;
    this.root.add(this.shieldMesh);

    // Prismatic aurora ribbons (`creative` form)
    this.auroraGroup = this.createAuroraRibbons();
    this.auroraGroup.visible = false;
    this.root.add(this.auroraGroup);

    this.particleUniforms = {
      uTime: { value: 0 },
      uBass: { value: 0 },
      uHigh: { value: 0 },
      uSpeed: { value: this.morphParticleSpeed },
      uSplitWave: { value: this.morphSplitWave },
      uRibbonMix: { value: this.morphRibbonMix },
      uPixelRatio: { value: this.renderer.getPixelRatio() },
      uRimColor: { value: this.rimColor },
      uAccentColor: { value: this.accentColor },
    };

    this.buildParticles(TIER_PROFILES[this.tier].particles);

    this.handleResize();
    this.bindPointerEvents();
    window.addEventListener('resize', this.handleResize);
    document.addEventListener('visibilitychange', this.handleVisibility);

    this.applyFormInstant('ambient');
    this.startLoop();
  }

  private createAuroraRibbons(): THREE.Group {
    const group = new THREE.Group();
    const colors = [0xff4fd8, 0x9b5cff, 0xffaa3b];
    for (let r = 0; r < 3; r++) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const rad = 1.48 + Math.sin(a * 3 + r) * 0.16;
        pts.push(new THREE.Vector3(Math.cos(a) * rad, Math.sin(a * 2 + r * 1.4) * 0.36, Math.sin(a) * rad));
      }
      const curve = new THREE.CatmullRomCurve3(pts, true);
      const geo = new THREE.TubeGeometry(curve, 64, 0.022, 6, true);
      const mat = new THREE.MeshBasicMaterial({
        color: colors[r],
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.auroraMats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = 0.55 + r * 0.65;
      mesh.rotation.z = r * 0.42;
      group.add(mesh);
    }
    return group;
  }

  private buildParticles(count: number): void {
    if (this.particles) {
      this.root.remove(this.particles);
      this.particles.geometry.dispose();
    }

    const positions = new Float32Array(count * 3);
    const scales = new Float32Array(count);
    const phases = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // Fibonacci-inspired 3D shell distribution
      const u = Math.random();
      const v = Math.random();
      const theta = u * 2 * Math.PI;
      const phi = Math.acos(2 * v - 1);
      const radius = 1.65 + Math.pow(Math.random(), 0.7) * 2.25;

      positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = radius * Math.cos(phi) * 0.88;
      positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
      scales[i] = 0.45 + Math.random() * 1.35;
      phases[i] = Math.random() * Math.PI * 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aScale', new THREE.BufferAttribute(scales, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

    const mat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER,
      uniforms: this.particleUniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.particles = new THREE.Points(geo, mat);
    this.root.add(this.particles);
  }

  private applyFormInstant(form: HologramForm): void {
    const cfg = FORM_CONFIGS[form];
    this.currentForm = form;
    this.coreColor.setRGB(cfg.coreColor[0], cfg.coreColor[1], cfg.coreColor[2]);
    this.rimColor.setRGB(cfg.rimColor[0], cfg.rimColor[1], cfg.rimColor[2]);
    this.accentColor.setRGB(cfg.accentColor[0], cfg.accentColor[1], cfg.accentColor[2]);
    this.latticeMat.color.copy(this.rimColor);
  }

  setForm(form: HologramForm): void {
    this.currentForm = form;
  }

  getForm(): HologramForm {
    return this.currentForm;
  }

  setQualityTier(tier: QualityTier | 'auto'): void {
    if (tier === 'auto') {
      this.autoQuality = true;
      return;
    }
    this.autoQuality = false;
    if (tier !== this.tier) {
      this.applyQualityTier(tier);
    }
  }

  private applyQualityTier(tier: QualityTier): void {
    this.tier = tier;
    const profile = TIER_PROFILES[tier];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, profile.maxDpr));
    this.particleUniforms.uPixelRatio.value = this.renderer.getPixelRatio();

    const oldGeo = this.coreMesh.geometry;
    this.coreMesh.geometry = new THREE.IcosahedronGeometry(1.06, profile.subdivisions);
    oldGeo.dispose();

    this.buildParticles(profile.particles);
    this.emitTelemetry();
  }

  yieldToGesture(durationMs = 500): void {
    this.gestureActiveUntilMs = Math.max(this.gestureActiveUntilMs, performance.now() + durationMs);
  }

  orbitBy(dx: number, dy: number, fromGesture = false): void {
    if (fromGesture) this.yieldToGesture(600);
    this.targetRotY += dx;
    this.targetRotX = Math.max(-1.25, Math.min(1.25, this.targetRotX + dy));
  }

  zoomBy(delta: number, fromGesture = false): void {
    if (fromGesture) this.yieldToGesture(600);
    this.targetCamZ = Math.max(2.3, Math.min(7.5, this.targetCamZ - delta));
    this.targetGroupScale = Math.max(0.55, Math.min(1.85, this.targetGroupScale + delta * 0.24));
  }

  setGrabTarget(active: boolean, x: number, y: number, fromGesture = false): void {
    if (fromGesture && active) this.yieldToGesture(600);
    if (active) {
      this.targetGrabX = Math.max(-1.8, Math.min(1.8, x));
      this.targetGrabY = Math.max(-1.2, Math.min(1.2, y));
    } else {
      this.targetGrabX = 0;
      this.targetGrabY = 0;
    }
  }

  private bindPointerEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isDragging) return;
      const dx = (e.clientX - this.dragStartX) * 0.008;
      const dy = (e.clientY - this.dragStartY) * 0.006;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.orbitBy(dx, dy);
    });

    window.addEventListener('pointerup', () => {
      this.isDragging = false;
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomBy(-e.deltaY * 0.0022);
      },
      { passive: false },
    );
  }

  private handleResize = (): void => {
    const width = window.innerWidth;
    const height = Math.max(1, window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  };

  private handleVisibility = (): void => {
    if (document.hidden) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else if (this.rafId === null) {
      this.lastFrameMs = performance.now();
      this.startLoop();
    }
  };

  private startLoop(): void {
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  private emitTelemetry(): void {
    this.onTelemetry?.({
      fps: this.lastReportedFps,
      tier: this.tier,
      form: this.currentForm,
      particles: TIER_PROFILES[this.tier].particles,
    });
  }

  private frame = (nowMs: number): void => {
    if (document.hidden) {
      this.rafId = null;
      return;
    }

    const rawDtMs = Math.max(1, Math.min(100, nowMs - this.lastFrameMs));
    this.lastFrameMs = nowMs;
    const dt = rawDtMs / 1000;
    this.elapsedSec += dt;

    // Adaptive quality step-down if sustained FPS < 40
    this.fpsSamples++;
    this.fpsAccumMs += rawDtMs;
    if (this.fpsAccumMs >= 1000) {
      this.lastReportedFps = Math.round((this.fpsSamples * 1000) / this.fpsAccumMs);
      this.fpsSamples = 0;
      this.fpsAccumMs = 0;
      if (this.autoQuality && this.lastReportedFps < 40) {
        this.lowFpsStrikes++;
        if (this.lowFpsStrikes >= 2) {
          this.lowFpsStrikes = 0;
          if (this.tier === 'high') this.applyQualityTier('balanced');
          else if (this.tier === 'balanced') this.applyQualityTier('low');
        }
      } else {
        this.lowFpsStrikes = 0;
      }
      this.emitTelemetry();
    }

    const bands = this.sampleBands(dt);
    const target = FORM_CONFIGS[this.currentForm];
    const lerp = Math.min(1, dt * 3.4);

    // Lerp morph uniforms in-place (zero allocations)
    this.morphNoiseAmp += (target.noiseAmp - this.morphNoiseAmp) * lerp;
    this.morphNoiseFreq += (target.noiseFreq - this.morphNoiseFreq) * lerp;
    this.morphNoiseSpeed += (target.noiseSpeed - this.morphNoiseSpeed) * lerp;
    this.morphFacetMix += (target.facetMix - this.morphFacetMix) * lerp;
    this.morphSplitWave += (target.splitWave - this.morphSplitWave) * lerp;
    this.morphRibbonMix += (target.ribbonMix - this.morphRibbonMix) * lerp;
    this.morphScanMix += (target.scanMix - this.morphScanMix) * lerp;
    this.morphPulseRate += (target.pulseRate - this.morphPulseRate) * lerp;
    this.morphWireOpacity += (target.wireOpacity - this.morphWireOpacity) * lerp;
    this.morphShieldOpacity += (target.shieldOpacity - this.morphShieldOpacity) * lerp;
    this.morphParticleSpeed += (target.particleSpeed - this.morphParticleSpeed) * lerp;

    this.tmpCore.setRGB(target.coreColor[0], target.coreColor[1], target.coreColor[2]);
    this.tmpRim.setRGB(target.rimColor[0], target.rimColor[1], target.rimColor[2]);
    this.tmpAccent.setRGB(target.accentColor[0], target.accentColor[1], target.accentColor[2]);
    this.coreColor.lerp(this.tmpCore, lerp);
    this.rimColor.lerp(this.tmpRim, lerp);
    this.accentColor.lerp(this.tmpAccent, lerp);

    this.coreUniforms.uTime.value = this.elapsedSec;
    this.coreUniforms.uBass.value = bands.bass;
    this.coreUniforms.uMid.value = bands.mid;
    this.coreUniforms.uHigh.value = bands.high;
    this.coreUniforms.uNoiseAmp.value = this.morphNoiseAmp;
    this.coreUniforms.uNoiseFreq.value = this.morphNoiseFreq;
    this.coreUniforms.uNoiseSpeed.value = this.morphNoiseSpeed;
    this.coreUniforms.uFacetMix.value = this.morphFacetMix;
    this.coreUniforms.uRibbonMix.value = this.morphRibbonMix;
    this.coreUniforms.uScanMix.value = this.morphScanMix;
    this.coreUniforms.uPulseRate.value = this.morphPulseRate;

    this.particleUniforms.uTime.value = this.elapsedSec;
    this.particleUniforms.uBass.value = bands.bass;
    this.particleUniforms.uHigh.value = bands.high;
    this.particleUniforms.uSpeed.value = this.morphParticleSpeed;
    this.particleUniforms.uSplitWave.value = this.morphSplitWave;
    this.particleUniforms.uRibbonMix.value = this.morphRibbonMix;

    // Yield idle auto-drift while a hand gesture is actively steering the hologram
    const gestureActive = nowMs < this.gestureActiveUntilMs;
    if (!gestureActive) {
      this.targetRotY += dt * (this.currentForm === 'coding' ? 0.24 : 0.12);
    }
    const smoothRate = gestureActive ? 14 : 8;
    this.rotY += (this.targetRotY - this.rotY) * Math.min(1, dt * smoothRate);
    this.rotX += (this.targetRotX - this.rotX) * Math.min(1, dt * smoothRate);
    this.camZ += (this.targetCamZ - this.camZ) * Math.min(1, dt * (gestureActive ? 12 : 7));
    this.groupScale += (this.targetGroupScale - this.groupScale) * Math.min(1, dt * (gestureActive ? 12 : 7));
    this.grabX += (this.targetGrabX - this.grabX) * Math.min(1, dt * smoothRate);
    this.grabY += (this.targetGrabY - this.grabY) * Math.min(1, dt * smoothRate);

    this.root.rotation.y = this.rotY;
    this.root.rotation.x = this.rotX;
    this.root.scale.setScalar(this.groupScale);
    this.root.position.set(
      this.grabX,
      this.grabY + (gestureActive ? 0 : Math.sin(this.elapsedSec * 0.9) * 0.04),
      0,
    );
    this.camera.position.z = this.camZ;

    // Morph secondary geometry layers cleanly
    const coreScale = Math.max(0.01, 1 - this.morphSplitWave * 0.92);
    this.coreMesh.scale.setScalar(coreScale);
    this.coreMesh.visible = this.morphSplitWave < 0.94;

    const showTwins = this.morphSplitWave > 0.04;
    this.twinLeft.visible = showTwins;
    this.twinRight.visible = showTwins;
    if (showTwins) {
      const orbitA = this.elapsedSec * 1.15;
      const spread = 0.95 * this.morphSplitWave;
      const bob = Math.sin(this.elapsedSec * 2.8) * (0.14 + bands.mid * 0.22);
      this.twinLeft.position.set(Math.cos(orbitA) * spread, bob, Math.sin(orbitA) * spread * 0.45);
      this.twinRight.position.set(-Math.cos(orbitA) * spread, -bob, -Math.sin(orbitA) * spread * 0.45);
      const twinScale = 0.35 + this.morphSplitWave * 0.68 + bands.bass * 0.14;
      this.twinLeft.scale.setScalar(twinScale);
      this.twinRight.scale.setScalar(twinScale);
    }

    this.latticeMat.color.copy(this.rimColor);
    this.latticeMat.opacity = this.morphWireOpacity + bands.high * 0.2;
    this.latticeMesh.visible = this.latticeMat.opacity > 0.03;
    this.latticeMesh.rotation.y = -this.elapsedSec * 0.28;
    this.latticeMesh.rotation.z = this.elapsedSec * 0.14;

    this.shieldMesh.visible = this.morphShieldOpacity > 0.03;
    if (this.shieldMesh.visible) {
      const pulse = 0.95 + Math.sin(this.elapsedSec * 3.5) * 0.06;
      this.shieldMesh.scale.setScalar(pulse);
      this.shieldMesh.rotation.y = this.elapsedSec * 0.32;
      this.shieldMat.opacity = this.morphShieldOpacity * (0.55 + Math.sin(this.elapsedSec * 3.5) * 0.25);
    }

    this.auroraGroup.visible = this.morphRibbonMix > 0.04;
    if (this.auroraGroup.visible) {
      this.auroraGroup.rotation.y = this.elapsedSec * 0.35;
      this.auroraGroup.rotation.x = Math.sin(this.elapsedSec * 0.4) * 0.22;
      for (let i = 0; i < this.auroraMats.length; i++) {
        this.auroraMats[i].opacity = this.morphRibbonMix * (0.42 + bands.mid * 0.3);
      }
    }

    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame(this.frame);
  };

  dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('resize', this.handleResize);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.renderer.dispose();
  }
}

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type {
  HardwarePrimitiveKind,
  SliceAxis,
  TransformMode,
  WorkbenchStyle,
} from '../types/nova';
import {
  createCardiacPrototype,
  createHardwarePrimitive,
  createLaptopAssembly,
} from './proceduralModels';
import { createHologramMaterial } from './shaders';

export interface WorkbenchPartInfo {
  id: string;
  name: string;
  visible: boolean;
  added: boolean;
  note: string;
  selected: boolean;
}

export interface WorkbenchTelemetry {
  fps: number;
  partCount: number;
  modelName: string;
  explode: number;
  style: WorkbenchStyle;
  sliceAxis: SliceAxis;
  sliceOffset: number;
  transformMode: TransformMode;
  selectedPartId: string | null;
}

interface TrackedPart {
  id: string;
  mesh: THREE.Mesh;
  originalMaterial: THREE.Material | THREE.Material[];
  baseLocalPos: THREE.Vector3;
  explodeDir: THREE.Vector3;
  added: boolean;
  note: string;
}

const DRACO_DECODER_URL = 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/';

/**
 * Pure helper to compute radial explode offset for a part relative to model bounds.
 * Exported for unit testing without WebGL.
 */
export function computeExplodePosition(
  basePos: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
  factor: number,
  distance = 1.65,
): { x: number; y: number; z: number } {
  const f = Math.max(0, Math.min(1, factor));
  return {
    x: basePos.x + dir.x * f * distance,
    y: basePos.y + dir.y * f * distance,
    z: basePos.z + dir.z * f * distance,
  };
}

/**
 * Interactive 3D Hologram Explorer, X-Ray Slicer & Component Assembler.
 * Supports .glb/.gltf (Draco), .obj, .stl, 2 multi-part procedural demos,
 * 3 visual styles, radial explode, X/Y/Z cutaway slicing, TransformControls gizmos,
 * hand gesture control, and combined .GLB export.
 */
export class HologramWorkbench {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly orbit: OrbitControls;
  private readonly transform: TransformControls;
  private readonly assemblyRoot: THREE.Group;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private readonly clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 2.5);
  private readonly activeClips: THREE.Plane[] = [];
  private readonly holoMaterial: THREE.ShaderMaterial;
  private readonly wireMaterial: THREE.MeshBasicMaterial;
  private readonly highlightMaterial: THREE.MeshStandardMaterial;

  private readonly parts = new Map<string, TrackedPart>();
  private partCounter = 0;
  private primitiveCounter = 0;
  private modelName = 'Cutaway Laptop Assembly';
  private currentStyle: WorkbenchStyle = 'pbr';
  private explodeFactor = 0;
  private sliceAxis: SliceAxis = 'none';
  private sliceOffset = 0;
  private transformMode: TransformMode = 'off';
  private selectedPartId: string | null = null;
  private hoveredPartId: string | null = null;

  private running = false;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private fpsSamples = 0;
  private fpsAccumMs = 0;
  private lastFps = 60;
  private gestureYieldUntilMs = 0;
  private modelRadius = 1.6;
  private modelCenter = new THREE.Vector3();

  private readonly dracoLoader: DRACOLoader;
  private readonly gltfLoader: GLTFLoader;
  private readonly objLoader = new OBJLoader();
  private readonly stlLoader = new STLLoader();

  private readonly onPartsChange?: (parts: WorkbenchPartInfo[], telemetry: WorkbenchTelemetry) => void;
  private readonly onTelemetry?: (telemetry: WorkbenchTelemetry) => void;
  private readonly onError?: (msg: string) => void;

  constructor(
    canvas: HTMLCanvasElement,
    options?: {
      onPartsChange?: (parts: WorkbenchPartInfo[], telemetry: WorkbenchTelemetry) => void;
      onTelemetry?: (telemetry: WorkbenchTelemetry) => void;
      onError?: (msg: string) => void;
    },
  ) {
    this.canvas = canvas;
    this.onPartsChange = options?.onPartsChange;
    this.onTelemetry = options?.onTelemetry;
    this.onError = options?.onError;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true, // Needed for instant "Ask NOVA" canvas snapshot capture
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x03060c, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.localClippingEnabled = true;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x03060c, 0.055);

    this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / Math.max(1, window.innerHeight), 0.05, 80);
    this.camera.position.set(3.2, 2.35, 3.6);

    // Subtle studio lighting for crisp PBR inspection
    const ambient = new THREE.AmbientLight(0xdbeafe, 0.72);
    const key = new THREE.DirectionalLight(0xffffff, 1.55);
    key.position.set(4, 6, 5);
    const fill = new THREE.DirectionalLight(0x38bdf8, 0.7);
    fill.position.set(-4, 2, -3);
    const rim = new THREE.DirectionalLight(0x818cf8, 0.55);
    rim.position.set(0, -3, -4);
    this.scene.add(ambient, key, fill, rim);

    // Clean technical floor grid (no Jarvis concentric rings)
    const grid = new THREE.GridHelper(10, 20, 0x164e63, 0x0f172a);
    grid.position.y = -1.25;
    this.scene.add(grid);

    this.assemblyRoot = new THREE.Group();
    this.scene.add(this.assemblyRoot);

    this.holoMaterial = createHologramMaterial(this.activeClips);
    this.wireMaterial = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.78,
      clippingPlanes: this.activeClips,
    });
    this.highlightMaterial = new THREE.MeshStandardMaterial({
      color: 0x67f3ff,
      emissive: 0x0891b2,
      emissiveIntensity: 0.65,
      metalness: 0.25,
      roughness: 0.35,
      transparent: true,
      opacity: 0.92,
      clippingPlanes: this.activeClips,
    });

    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.minDistance = 0.8;
    this.orbit.maxDistance = 14;

    this.transform = new TransformControls(this.camera, canvas);
    this.transform.addEventListener('dragging-changed', (ev) => {
      this.orbit.enabled = !ev.value;
    });
    this.transform.addEventListener('objectChange', () => {
      const id = this.selectedPartId;
      if (id && this.parts.has(id)) {
        const part = this.parts.get(id)!;
        if (this.explodeFactor === 0) {
          part.baseLocalPos.copy(part.mesh.position);
        }
      }
    });
    this.scene.add(this.transform.getHelper());

    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath(DRACO_DECODER_URL);
    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(this.dracoLoader);

    this.handleResize();
    window.addEventListener('resize', this.handleResize);
    document.addEventListener('visibilitychange', this.handleVisibility);
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('keydown', this.handleKeyDown);

    this.loadDemoModel('laptop');
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.handleResize();
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
    this.emitParts();
  }

  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  getTelemetry(): WorkbenchTelemetry {
    return {
      fps: this.lastFps,
      partCount: this.parts.size,
      modelName: this.modelName,
      explode: this.explodeFactor,
      style: this.currentStyle,
      sliceAxis: this.sliceAxis,
      sliceOffset: this.sliceOffset,
      transformMode: this.transformMode,
      selectedPartId: this.selectedPartId,
    };
  }

  getParts(): WorkbenchPartInfo[] {
    return Array.from(this.parts.values()).map((p) => ({
      id: p.id,
      name: p.mesh.name || p.id,
      visible: p.mesh.visible,
      added: p.added,
      note: p.note,
      selected: p.id === this.selectedPartId,
    }));
  }

  private emitParts(): void {
    this.onPartsChange?.(this.getParts(), this.getTelemetry());
  }

  private disposeObject(obj: THREE.Object3D): void {
    obj.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (const m of mats) {
          if (m !== this.holoMaterial && m !== this.wireMaterial && m !== this.highlightMaterial) {
            m.dispose();
          }
        }
      }
    });
  }

  private clearAssembly(): void {
    this.transform.detach();
    this.selectedPartId = null;
    this.hoveredPartId = null;
    for (const part of this.parts.values()) {
      const mats = Array.isArray(part.originalMaterial)
        ? part.originalMaterial
        : [part.originalMaterial];
      for (const m of mats) m.dispose();
    }
    this.parts.clear();
    while (this.assemblyRoot.children.length > 0) {
      const child = this.assemblyRoot.children[0];
      this.assemblyRoot.remove(child);
      this.disposeObject(child);
    }
    this.assemblyRoot.position.set(0, 0, 0);
    this.assemblyRoot.rotation.set(0, 0, 0);
    this.assemblyRoot.scale.setScalar(1);
    this.explodeFactor = 0;
  }

  private registerMeshes(root: THREE.Object3D, added: boolean): void {
    const meshes: THREE.Mesh[] = [];
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshes.push(obj);
      }
    });

    const box = new THREE.Box3().setFromObject(root);
    const center = new THREE.Vector3();
    box.getCenter(center);

    for (const mesh of meshes) {
      this.partCounter++;
      const id = `part-${this.partCounter}`;
      if (!mesh.name) mesh.name = `Mesh ${this.partCounter}`;

      const worldPos = new THREE.Vector3();
      mesh.getWorldPosition(worldPos);
      const dir = worldPos.sub(center);
      if (dir.lengthSq() < 0.0001) {
        // Fallback deterministic radial vector if part sits dead-center
        const angle = this.partCounter * 2.399;
        dir.set(Math.cos(angle), 0.35, Math.sin(angle));
      }
      dir.normalize();

      // Ensure clipping planes attach cleanly to original PBR materials
      const origMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of origMats) {
        m.clippingPlanes = this.activeClips;
      }

      this.parts.set(id, {
        id,
        mesh,
        originalMaterial: mesh.material,
        baseLocalPos: mesh.position.clone(),
        explodeDir: dir,
        added,
        note: '',
      });
    }
  }

  private autoFitAssembly(): void {
    const box = new THREE.Box3().setFromObject(this.assemblyRoot);
    if (box.isEmpty()) return;
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = 2.8 / maxDim;
    this.assemblyRoot.scale.multiplyScalar(scale);
    this.assemblyRoot.position.sub(center.multiplyScalar(scale));

    const fittedBox = new THREE.Box3().setFromObject(this.assemblyRoot);
    fittedBox.getCenter(this.modelCenter);
    const sphere = new THREE.Sphere();
    fittedBox.getBoundingSphere(sphere);
    this.modelRadius = Math.max(0.8, sphere.radius);

    // Recompute explode dirs in fitted space
    for (const part of this.parts.values()) {
      const wp = new THREE.Vector3();
      part.mesh.getWorldPosition(wp);
      const dir = wp.sub(this.modelCenter);
      if (dir.lengthSq() > 0.0001) part.explodeDir.copy(dir.normalize());
    }

    this.resetCamera();
    this.updateClippingPlane();
  }

  loadDemoModel(demo: 'laptop' | 'cardiac'): void {
    this.clearAssembly();
    const group = demo === 'laptop' ? createLaptopAssembly() : createCardiacPrototype();
    this.modelName = group.name;
    this.assemblyRoot.add(group);
    this.registerMeshes(group, false);
    this.autoFitAssembly();
    this.applyStyle(this.currentStyle);
    this.emitParts();
  }

  async loadModelFromFile(file: File, attachAsComponent = false): Promise<void> {
    const ext = file.name.toLowerCase().split('.').pop() ?? '';
    const buffer = await file.arrayBuffer();

    let object: THREE.Object3D;
    try {
      if (ext === 'glb' || ext === 'gltf') {
        const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          this.gltfLoader.parse(buffer, '', resolve, reject);
        });
        object = gltf.scene;
      } else if (ext === 'obj') {
        const text = new TextDecoder().decode(buffer);
        object = this.objLoader.parse(text);
      } else if (ext === 'stl') {
        const geo = this.stlLoader.parse(buffer);
        geo.computeVertexNormals();
        const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.45, roughness: 0.4 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = file.name.replace(/\.[^.]+$/, '');
        object = mesh;
      } else {
        throw new Error(`Unsupported 3D format ".${ext}". Use .glb, .gltf, .obj, or .stl.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.onError?.(`Failed to load ${file.name}: ${msg}`);
      throw err;
    }

    if (!attachAsComponent) {
      this.clearAssembly();
      this.modelName = file.name;
      this.assemblyRoot.add(object);
      this.registerMeshes(object, false);
      this.autoFitAssembly();
    } else {
      // Scale attached component relative to existing assembly so it drops neatly onto the stage
      const compBox = new THREE.Box3().setFromObject(object);
      const compSize = new THREE.Vector3();
      compBox.getSize(compSize);
      const maxD = Math.max(compSize.x, compSize.y, compSize.z, 0.001);
      const scale = 0.85 / maxD;
      object.scale.multiplyScalar(scale);
      object.position.set(0, this.modelRadius * 0.65, 0);
      if (!object.name) object.name = file.name.replace(/\.[^.]+$/, '');
      this.assemblyRoot.add(object);
      this.registerMeshes(object, true);
      const firstAdded = Array.from(this.parts.values()).filter((p) => p.added).pop();
      if (firstAdded) this.selectPart(firstAdded.id);
    }

    this.applyStyle(this.currentStyle);
    this.emitParts();
  }

  addPrimitive(kind: HardwarePrimitiveKind): WorkbenchPartInfo {
    this.primitiveCounter++;
    const mesh = createHardwarePrimitive(kind, this.primitiveCounter);
    this.assemblyRoot.add(mesh);
    this.registerMeshes(mesh, true);
    const addedPart = Array.from(this.parts.values()).find((p) => p.mesh === mesh)!;
    this.applyStyle(this.currentStyle);
    this.selectPart(addedPart.id);
    if (this.transformMode === 'off') {
      this.setTransformMode('translate');
    }
    this.emitParts();
    return {
      id: addedPart.id,
      name: mesh.name,
      visible: mesh.visible,
      added: true,
      note: '',
      selected: true,
    };
  }

  applyStyle(style: WorkbenchStyle): void {
    this.currentStyle = style;
    for (const part of this.parts.values()) {
      this.applyPartMaterial(part);
    }
    this.emitParts();
  }

  private applyPartMaterial(part: TrackedPart): void {
    if (part.id === this.selectedPartId || part.id === this.hoveredPartId) {
      part.mesh.material = this.highlightMaterial;
      return;
    }
    if (this.currentStyle === 'hologram') {
      part.mesh.material = this.holoMaterial;
    } else if (this.currentStyle === 'wireframe') {
      part.mesh.material = this.wireMaterial;
    } else {
      part.mesh.material = part.originalMaterial;
    }
  }

  setExplode(factor: number): void {
    this.explodeFactor = Math.max(0, Math.min(1, factor));
    for (const part of this.parts.values()) {
      const target = computeExplodePosition(part.baseLocalPos, part.explodeDir, this.explodeFactor, 1.35);
      part.mesh.position.set(target.x, target.y, target.z);
    }
    this.emitParts();
  }

  adjustExplode(delta: number): void {
    this.gestureYieldUntilMs = performance.now() + 500;
    this.setExplode(this.explodeFactor + delta);
  }

  setSlice(axis: SliceAxis, offset: number): void {
    this.sliceAxis = axis;
    this.sliceOffset = Math.max(-1, Math.min(1, offset));
    this.updateClippingPlane();
    this.emitParts();
  }

  private updateClippingPlane(): void {
    if (this.sliceAxis === 'none') {
      this.activeClips.length = 0;
    } else {
      const n = this.clipPlane.normal;
      if (this.sliceAxis === 'x') n.set(-1, 0, 0);
      else if (this.sliceAxis === 'y') n.set(0, -1, 0);
      else n.set(0, 0, -1);

      const centerCoord =
        this.sliceAxis === 'x'
          ? this.modelCenter.x
          : this.sliceAxis === 'y'
            ? this.modelCenter.y
            : this.modelCenter.z;
      this.clipPlane.constant = centerCoord + this.sliceOffset * this.modelRadius * 1.15;
      if (this.activeClips.length === 0) {
        this.activeClips.push(this.clipPlane);
      }
    }

    for (const part of this.parts.values()) {
      const mats = Array.isArray(part.originalMaterial)
        ? part.originalMaterial
        : [part.originalMaterial];
      for (const m of mats) {
        m.clippingPlanes = this.activeClips;
        m.needsUpdate = true;
      }
    }
    this.holoMaterial.clippingPlanes = this.activeClips;
    this.wireMaterial.clippingPlanes = this.activeClips;
    this.highlightMaterial.clippingPlanes = this.activeClips;
  }

  setTransformMode(mode: TransformMode): void {
    this.transformMode = mode;
    if (mode === 'off' || !this.selectedPartId) {
      this.transform.detach();
    } else {
      const part = this.parts.get(this.selectedPartId);
      if (part) {
        this.transform.setMode(mode);
        this.transform.attach(part.mesh);
      }
    }
    this.emitParts();
  }

  selectPart(partId: string | null): void {
    const prevId = this.selectedPartId;
    this.selectedPartId = partId;
    if (prevId && this.parts.has(prevId)) this.applyPartMaterial(this.parts.get(prevId)!);
    if (partId && this.parts.has(partId)) {
      const part = this.parts.get(partId)!;
      this.applyPartMaterial(part);
      if (this.transformMode !== 'off') {
        this.transform.setMode(this.transformMode);
        this.transform.attach(part.mesh);
      }
    } else {
      this.transform.detach();
    }
    this.emitParts();
  }

  togglePartVisibility(partId: string): void {
    const part = this.parts.get(partId);
    if (!part) return;
    part.mesh.visible = !part.mesh.visible;
    this.emitParts();
  }

  soloPart(partId: string): void {
    const alreadySolo = Array.from(this.parts.values()).every((p) =>
      p.id === partId ? p.mesh.visible : !p.mesh.visible,
    );
    for (const p of this.parts.values()) {
      p.mesh.visible = alreadySolo ? true : p.id === partId;
    }
    this.emitParts();
  }

  renamePart(partId: string, name: string): void {
    const part = this.parts.get(partId);
    if (!part || !name.trim()) return;
    part.mesh.name = name.trim();
    this.emitParts();
  }

  setPartNote(partId: string, note: string): void {
    const part = this.parts.get(partId);
    if (!part) return;
    part.note = note;
    this.emitParts();
  }

  deletePart(partId: string): void {
    const part = this.parts.get(partId);
    if (!part || !part.added) return;
    if (this.selectedPartId === partId) {
      this.transform.detach();
      this.selectedPartId = null;
    }
    part.mesh.parent?.remove(part.mesh);
    this.disposeObject(part.mesh);
    this.parts.delete(partId);
    this.emitParts();
  }

  resetCamera(): void {
    this.orbit.target.copy(this.modelCenter);
    const dist = this.modelRadius * 2.75;
    this.camera.position.set(
      this.modelCenter.x + dist * 0.62,
      this.modelCenter.y + dist * 0.45,
      this.modelCenter.z + dist * 0.72,
    );
    this.orbit.update();
  }

  resetAll(): void {
    this.setExplode(0);
    this.setSlice('none', 0);
    this.resetCamera();
  }

  // Hand gesture bindings (yield OrbitControls while hand is active)
  orbitByGesture(dx: number, dy: number): void {
    this.gestureYieldUntilMs = performance.now() + 450;
    this.orbit.enabled = false;
    this.assemblyRoot.rotation.y += dx;
    this.assemblyRoot.rotation.x = Math.max(-1.2, Math.min(1.2, this.assemblyRoot.rotation.x + dy));
  }

  zoomByGesture(delta: number): void {
    this.gestureYieldUntilMs = performance.now() + 450;
    this.orbit.enabled = false;
    const dir = new THREE.Vector3().subVectors(this.camera.position, this.orbit.target);
    const nextLen = Math.max(0.9, Math.min(12, dir.length() - delta * 1.4));
    dir.normalize().multiplyScalar(nextLen);
    this.camera.position.copy(this.orbit.target).add(dir);
  }

  pointAtNormalized(x: number, y: number): string | null {
    this.pointerNdc.set(x * 2 - 1, -(y * 2 - 1));
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const meshes = Array.from(this.parts.values())
      .filter((p) => p.mesh.visible)
      .map((p) => p.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    const hitMesh = hits[0]?.object as THREE.Mesh | undefined;
    const found = hitMesh ? Array.from(this.parts.values()).find((p) => p.mesh === hitMesh) : undefined;
    const nextHover = found?.id ?? null;
    if (nextHover !== this.hoveredPartId) {
      const prev = this.hoveredPartId;
      this.hoveredPartId = nextHover;
      if (prev && this.parts.has(prev)) this.applyPartMaterial(this.parts.get(prev)!);
      if (nextHover && this.parts.has(nextHover)) this.applyPartMaterial(this.parts.get(nextHover)!);
    }
    return found?.mesh.name ?? null;
  }

  captureSnapshotDataUrl(): string {
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL('image/jpeg', 0.82);
  }

  /**
   * Exports the combined assembled model (base + added parts + transforms + names) as .GLB.
   * Temporarily restores original PBR materials so hologram/wireframe shaders don't break export.
   */
  async exportCombinedGlb(): Promise<{ blob: Blob; filename: string; bytes: number }> {
    const savedMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    for (const part of this.parts.values()) {
      savedMaterials.set(part.mesh, part.mesh.material);
      part.mesh.material = part.originalMaterial;
    }

    try {
      const exporter = new GLTFExporter();
      const result = await new Promise<ArrayBuffer>((resolve, reject) => {
        exporter.parse(
          this.assemblyRoot,
          (data) => {
            if (data instanceof ArrayBuffer) resolve(data);
            else reject(new Error('Expected binary GLB output'));
          },
          (err) => reject(err),
          { binary: true },
        );
      });

      const blob = new Blob([result], { type: 'model/gltf-binary' });
      const safeName = this.modelName.replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase() || 'nova-assembly';
      const filename = `${safeName}-assembled.glb`;
      return { blob, filename, bytes: blob.size };
    } finally {
      for (const [mesh, mat] of savedMaterials.entries()) {
        mesh.material = mat;
      }
    }
  }

  private handlePointerDown = (e: PointerEvent): void => {
    if (!this.running || e.button !== 0) return;
    if (this.transform.dragging) return;
    const rect = this.canvas.getBoundingClientRect();
    this.pointerNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const meshes = Array.from(this.parts.values())
      .filter((p) => p.mesh.visible)
      .map((p) => p.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    const hitMesh = hits[0]?.object as THREE.Mesh | undefined;
    if (hitMesh) {
      const found = Array.from(this.parts.values()).find((p) => p.mesh === hitMesh);
      if (found) this.selectPart(found.id);
    }
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.running) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const key = e.key.toLowerCase();
    if (key === 't') this.setTransformMode('translate');
    else if (key === 'r') this.setTransformMode('rotate');
    else if (key === 's') this.setTransformMode('scale');
    else if (key === 'escape') this.setTransformMode('off');
  };

  private handleResize = (): void => {
    const width = window.innerWidth;
    const height = Math.max(1, window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  };

  private handleVisibility = (): void => {
    if (document.hidden && this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    } else if (!document.hidden && this.running && this.rafId === null) {
      this.lastFrameMs = performance.now();
      this.rafId = requestAnimationFrame(this.frame);
    }
  };

  private frame = (nowMs: number): void => {
    if (!this.running || document.hidden) {
      this.rafId = null;
      return;
    }

    const dtMs = Math.max(1, Math.min(100, nowMs - this.lastFrameMs));
    this.lastFrameMs = nowMs;
    this.elapsedSec += dtMs / 1000;

    this.fpsSamples++;
    this.fpsAccumMs += dtMs;
    if (this.fpsAccumMs >= 1000) {
      this.lastFps = Math.round((this.fpsSamples * 1000) / this.fpsAccumMs);
      this.fpsSamples = 0;
      this.fpsAccumMs = 0;
      this.onTelemetry?.(this.getTelemetry());
    }

    this.holoMaterial.uniforms.uTime.value = this.elapsedSec;

    // Re-enable OrbitControls cleanly once hand gesture yields & gizmo isn't dragging
    if (nowMs >= this.gestureYieldUntilMs && !this.transform.dragging) {
      this.orbit.enabled = true;
    }
    if (this.orbit.enabled) {
      this.orbit.update();
    }

    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame(this.frame);
  };

  dispose(): void {
    this.stop();
    this.clearAssembly();
    this.dracoLoader.dispose();
    this.holoMaterial.dispose();
    this.wireMaterial.dispose();
    this.highlightMaterial.dispose();
    this.transform.dispose();
    this.orbit.dispose();
    window.removeEventListener('resize', this.handleResize);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('keydown', this.handleKeyDown);
    this.renderer.dispose();
  }
}

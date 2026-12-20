import * as THREE from 'three';
import type { HardwarePrimitiveKind } from '../types/nova';

export interface PrimitiveMeta {
  kind: HardwarePrimitiveKind;
  label: string;
}

export const HARDWARE_PRIMITIVES: readonly PrimitiveMeta[] = [
  { kind: 'pcb_board', label: 'PCB Board' },
  { kind: 'sensor_pod', label: 'Sensor Pod' },
  { kind: 'cylinder_motor', label: 'Cylinder Motor' },
  { kind: 'battery_pack', label: 'Battery Pack' },
  { kind: 'housing_box', label: 'Housing Box' },
  { kind: 'connector_pin', label: 'Connector Pin' },
] as const;

function makePbr(color: number, metalness = 0.35, roughness = 0.45, emissive = 0x000000): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    metalness,
    roughness,
    emissive,
    emissiveIntensity: emissive ? 0.35 : 0,
  });
}

function addPart(
  group: THREE.Group,
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  pos: [number, number, number],
  rot?: [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  group.add(mesh);
  return mesh;
}

/**
 * Demo 1 — Cutaway Laptop Assembly (8 individually named, explodable parts).
 */
export function createLaptopAssembly(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Cutaway Laptop Assembly';

  // Bottom aluminum chassis shell
  addPart(group, 'Bottom Chassis', new THREE.BoxGeometry(2.6, 0.14, 1.78), makePbr(0x2a3342, 0.72, 0.35), [0, -0.34, 0]);

  // Li-Po multi-cell battery pack inside front half
  addPart(group, 'Battery Pack', new THREE.BoxGeometry(1.95, 0.08, 0.56), makePbr(0x1f2937, 0.25, 0.65), [0, -0.22, 0.46]);

  // Motherboard PCB inside rear half
  addPart(group, 'Motherboard PCB', new THREE.BoxGeometry(2.15, 0.05, 0.88), makePbr(0x0f5f46, 0.3, 0.55), [0, -0.21, -0.34]);

  // Copper heatpipe across CPU/GPU zone
  addPart(
    group,
    'Copper Heatpipe',
    new THREE.CylinderGeometry(0.036, 0.036, 1.25, 16),
    makePbr(0xc8753d, 0.88, 0.24),
    [-0.18, -0.15, -0.45],
    [0, 0, Math.PI / 2],
  );

  // Cooling fan turbine
  addPart(
    group,
    'Cooling Fan',
    new THREE.CylinderGeometry(0.28, 0.28, 0.09, 24),
    makePbr(0x475569, 0.55, 0.38),
    [0.68, -0.16, -0.45],
  );

  // Keyboard deck sitting over internals
  addPart(group, 'Keyboard Deck', new THREE.BoxGeometry(2.54, 0.08, 1.72), makePbr(0x334155, 0.65, 0.4), [0, -0.04, 0]);

  // Display bezel hinged open ~106 deg
  addPart(
    group,
    'Display Bezel',
    new THREE.BoxGeometry(2.56, 1.62, 0.09),
    makePbr(0x1e293b, 0.6, 0.38),
    [0, 0.72, -1.04],
    [-0.28, 0, 0],
  );

  // Active IPS/OLED display panel inside bezel
  addPart(
    group,
    'Display Panel',
    new THREE.BoxGeometry(2.34, 1.4, 0.03),
    makePbr(0x0b2540, 0.2, 0.18, 0x1e90ff),
    [0, 0.72, -0.99],
    [-0.28, 0, 0],
  );

  return group;
}

/**
 * Demo 2 — Modular Bio-Sensor / Cardiac Device Prototype (7 named, explodable parts).
 */
export function createCardiacPrototype(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Cardiac Bio-Sensor Prototype';

  // Soft chest strap anchor base
  addPart(group, 'Chest Strap Base', new THREE.BoxGeometry(2.8, 0.12, 0.92), makePbr(0x1e293b, 0.12, 0.85), [0, -0.42, 0]);

  // Rounded medical-grade outer shell
  addPart(
    group,
    'Outer Shell',
    new THREE.CylinderGeometry(0.92, 0.98, 0.42, 32),
    makePbr(0xe2e8f0, 0.28, 0.25),
    [0, 0.18, 0],
  );

  // Main green PCB with microcontroller footprint
  addPart(
    group,
    'Main PCB Board',
    new THREE.CylinderGeometry(0.76, 0.76, 0.06, 28),
    makePbr(0x0f766e, 0.35, 0.5),
    [0, 0.02, 0],
  );

  // Eccentric percussion / haptic vibration module
  addPart(
    group,
    'Percussion Motor',
    new THREE.CylinderGeometry(0.24, 0.24, 0.22, 20),
    makePbr(0xb45309, 0.82, 0.28),
    [-0.36, 0.16, 0.12],
    [0, 0, Math.PI / 2],
  );

  // Compact Li-Ion battery pack
  addPart(
    group,
    'Battery Pack',
    new THREE.BoxGeometry(0.68, 0.16, 0.52),
    makePbr(0x334155, 0.45, 0.48),
    [0.32, 0.14, -0.05],
  );

  // Optical / breathing sensor node positioned on skin-contact underside
  addPart(
    group,
    'Optical Breathing Sensor',
    new THREE.CylinderGeometry(0.22, 0.26, 0.14, 24),
    makePbr(0x0891b2, 0.3, 0.2, 0x06b6d4),
    [0, -0.22, 0],
  );

  // Top translucent status indicator lens
  addPart(
    group,
    'Status Lens',
    new THREE.CylinderGeometry(0.18, 0.18, 0.08, 24),
    makePbr(0x38bdf8, 0.15, 0.12, 0x22d3ee),
    [0, 0.42, 0],
  );

  return group;
}

/**
 * Inserts one of the 6 parametric hardware primitives for assembling new parts.
 */
export function createHardwarePrimitive(kind: HardwarePrimitiveKind, index = 1): THREE.Mesh {
  let geo: THREE.BufferGeometry;
  let mat: THREE.Material;
  let baseName: string;

  switch (kind) {
    case 'pcb_board':
      geo = new THREE.BoxGeometry(0.85, 0.05, 0.55);
      mat = makePbr(0x0f766e, 0.35, 0.5);
      baseName = 'PCB Board';
      break;
    case 'sensor_pod':
      geo = new THREE.SphereGeometry(0.2, 20, 16);
      mat = makePbr(0x0284c7, 0.35, 0.25, 0x22d3ee);
      baseName = 'Sensor Pod';
      break;
    case 'cylinder_motor':
      geo = new THREE.CylinderGeometry(0.16, 0.16, 0.42, 20);
      mat = makePbr(0xd97706, 0.8, 0.3);
      baseName = 'Cylinder Motor';
      break;
    case 'battery_pack':
      geo = new THREE.BoxGeometry(0.65, 0.18, 0.34);
      mat = makePbr(0x334155, 0.35, 0.55);
      baseName = 'Battery Pack';
      break;
    case 'housing_box':
      geo = new THREE.BoxGeometry(0.55, 0.32, 0.55);
      mat = makePbr(0x64748b, 0.55, 0.38);
      baseName = 'Housing Box';
      break;
    case 'connector_pin':
      geo = new THREE.CylinderGeometry(0.045, 0.045, 0.32, 12);
      mat = makePbr(0xeab308, 0.92, 0.2);
      baseName = 'Connector Pin';
      break;
  }

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = `${baseName} ${index}`;
  mesh.position.set(0, 0.72, 0);
  return mesh;
}

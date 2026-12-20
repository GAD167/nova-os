import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { computeExplodePosition } from '../src/workbench/hologramWorkbench';
import {
  HARDWARE_PRIMITIVES,
  createCardiacPrototype,
  createHardwarePrimitive,
  createLaptopAssembly,
} from '../src/workbench/proceduralModels';

describe('3D Hologram Workbench procedural models & explode math', () => {
  it('builds the Cutaway Laptop Assembly with 8 named meshes', () => {
    const laptop = createLaptopAssembly();
    const names: string[] = [];
    laptop.traverse((o) => {
      if (o instanceof THREE.Mesh) names.push(o.name);
    });
    expect(names.length).toBe(8);
    expect(names).toEqual(
      expect.arrayContaining([
        'Bottom Chassis',
        'Battery Pack',
        'Motherboard PCB',
        'Copper Heatpipe',
        'Cooling Fan',
        'Keyboard Deck',
        'Display Bezel',
        'Display Panel',
      ]),
    );
  });

  it('builds the Cardiac Bio-Sensor Prototype with 7 named meshes', () => {
    const cardiac = createCardiacPrototype();
    const names: string[] = [];
    cardiac.traverse((o) => {
      if (o instanceof THREE.Mesh) names.push(o.name);
    });
    expect(names.length).toBe(7);
    expect(names).toEqual(
      expect.arrayContaining([
        'Chest Strap Base',
        'Outer Shell',
        'Main PCB Board',
        'Percussion Motor',
        'Battery Pack',
        'Optical Breathing Sensor',
        'Status Lens',
      ]),
    );
  });

  it('creates all 6 parametric hardware primitives', () => {
    expect(HARDWARE_PRIMITIVES.length).toBe(6);
    HARDWARE_PRIMITIVES.forEach((p, idx) => {
      const mesh = createHardwarePrimitive(p.kind, idx + 1);
      expect(mesh).toBeInstanceOf(THREE.Mesh);
      expect(mesh.name).toContain(p.label);
      expect(mesh.geometry.attributes.position.count).toBeGreaterThan(0);
    });
  });

  it('computes radial explode offset and collapses cleanly at 0', () => {
    const base = { x: 0, y: 0.2, z: -0.3 };
    const dir = { x: 0, y: 1, z: 0 };
    expect(computeExplodePosition(base, dir, 0, 1.5)).toEqual(base);
    expect(computeExplodePosition(base, dir, 0.5, 1.5)).toEqual({ x: 0, y: 0.95, z: -0.3 });
    expect(computeExplodePosition(base, dir, 1.5, 1.5)).toEqual({ x: 0, y: 1.7, z: -0.3 });
  });
});

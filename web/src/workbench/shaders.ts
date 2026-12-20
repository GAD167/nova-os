import * as THREE from 'three';

/**
 * Translucent Cyan Hologram FX ShaderMaterial with Fresnel rim glow,
 * moving scanlines, and full support for Three.js local clipping planes.
 */
export function createHologramMaterial(clippingPlanes: THREE.Plane[]): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0x28e7ff) },
      uAccent: { value: new THREE.Color(0x52a8ff) },
      uOpacity: { value: 0.72 },
    },
    vertexShader: /* glsl */ `
      #include <clipping_planes_pars_vertex>
      varying vec3 vNormalW;
      varying vec3 vWorldPos;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vec4 mvPosition = viewMatrix * worldPos;
        gl_Position = projectionMatrix * mvPosition;
        #include <clipping_planes_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <clipping_planes_pars_fragment>
      uniform float uTime;
      uniform vec3 uColor;
      uniform vec3 uAccent;
      uniform float uOpacity;

      varying vec3 vNormalW;
      varying vec3 vWorldPos;

      void main() {
        #include <clipping_planes_fragment>
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float ndv = abs(dot(N, V));
        float fresnel = pow(1.0 - ndv, 2.1);

        // Fine horizontal scanlines + slow sweeping vertical highlight bar
        float scan = 0.78 + 0.22 * sin(vWorldPos.y * 55.0 - uTime * 3.8);
        float sweep = exp(-pow(fract(vWorldPos.y * 0.45 - uTime * 0.28) - 0.5, 2.0) * 60.0);

        vec3 col = mix(uAccent * 0.35, uColor, fresnel * 0.92 + 0.12) * scan;
        col += vec3(0.8, 0.98, 1.0) * sweep * 0.45;
        float alpha = clamp((0.22 + fresnel * 0.78) * uOpacity, 0.12, 0.95);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    clipping: true,
    clippingPlanes,
  });
}

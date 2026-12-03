import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import countries from 'world-atlas/countries-110m.json';
import { latLonToXYZ, magnitudeHue, markerSize, type Quake } from './quakes';

export type Globe = {
  setQuakes(quakes: Quake[]): void;
  select(quake: Quake | null): void;
  setTimeline(cursorMs: number | null, pulseMs: number): void;
};

const Z = new THREE.Vector3(0, 0, 1);

export function createGlobe(container: HTMLElement, onPick: (quake: Quake | null) => void): Globe {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.domElement.setAttribute('role', 'img');
  renderer.domElement.setAttribute('aria-label', 'Globo terráqueo con los sismos recientes');
  container.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 200);
  // Fit the globe (plus glow) to the narrowest side, so it is whole on a 320 px phone.
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const fitDistance = 1.3 / (Math.tan(halfFov) * Math.min(camera.aspect, 1));
  camera.position.set(0, 0.5, 1).normalize().multiplyScalar(fitDistance);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.rotateSpeed = 0.5;
  controls.minDistance = 1.25;
  controls.maxDistance = Math.max(fitDistance * 1.5, 6);
  controls.autoRotate = !reducedMotion;
  controls.autoRotateSpeed = 0.35;

  // Ocean + country borders.
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 64, 64), new THREE.MeshBasicMaterial({ color: 0x0a1628 })));
  const topo = countries as unknown as Topology<{ countries: GeometryCollection }>;
  const borders: number[] = [];
  for (const line of mesh(topo, topo.objects.countries).coordinates) {
    for (let i = 1; i < line.length; i++) {
      borders.push(...latLonToXYZ(line[i - 1][1], line[i - 1][0], 1.001), ...latLonToXYZ(line[i][1], line[i][0], 1.001));
    }
  }
  const bordersGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(borders, 3));
  scene.add(new THREE.LineSegments(bordersGeo, new THREE.LineBasicMaterial({ color: 0x4a7bb5, transparent: true, opacity: 0.55 })));

  // Atmosphere: back faces of a bigger sphere, brighter where they hug the globe's silhouette.
  scene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(1.15, 64, 64),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vNormal = normalize(normalMatrix * normal);
            vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vNormal;
          varying vec3 vView;
          void main() {
            float glow = pow(clamp(-dot(vNormal, vView) * 2.0, 0.0, 1.0), 3.0);
            glow *= 0.8;
            // alpha = glow: the canvas is transparent over the CSS background, alpha 1 would paint a black disc.
            gl_FragColor = vec4(vec3(0.25, 0.55, 1.0) * glow, glow);
          }`,
      }),
    ),
  );

  // Stars.
  const stars: number[] = [];
  for (let i = 0; i < 1500; i++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(40 + Math.random() * 40);
    stars.push(v.x, v.y, v.z);
  }
  scene.add(
    new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(stars, 3)),
      new THREE.PointsMaterial({ color: 0x8fa3c8, size: 0.15, transparent: true, opacity: 0.7 }),
    ),
  );

  // Quake markers: solid dots + expanding rings, animated and time-filtered entirely on the GPU.
  // Times go to the shader as hours relative to `base`: float32 keeps minute precision at that scale.
  const base = Date.now();
  const toHours = (ms: number) => (ms - base) / 3_600_000;
  const uniforms = {
    uTime: { value: 0 },
    uCursor: { value: 0 }, // replay position (hours); markers with aTime > uCursor are hidden
    uPulse: { value: 1 }, // how long a ring lasts during replay (hours)
    uReplay: { value: 0 },
  };
  const dotGeo = new THREE.SphereGeometry(1, 10, 8);
  const dotMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aTime;
      uniform float uCursor;
      uniform float uReplay;
      varying vec3 vColor;
      void main() {
        vColor = instanceColor;
        float on = uReplay > 0.5 ? step(aTime, uCursor) : 1.0; // scale 0 = degenerate, not drawn
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position * on, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() { gl_FragColor = vec4(vColor, 1.0); }`,
  });
  const ringGeo = new THREE.RingGeometry(0.85, 1, 40);
  const ringMat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aPhase;
      attribute float aTime;
      uniform float uTime;
      uniform float uCursor;
      uniform float uPulse;
      uniform float uReplay;
      varying float vFade;
      varying vec3 vColor;
      void main() {
        float t;
        if (uReplay > 0.5) {
          // One ring when the quake happens, then nothing.
          float age = (uCursor - aTime) / uPulse;
          vFade = age >= 0.0 && age <= 1.0 ? 1.0 - age : 0.0;
          t = clamp(age, 0.0, 1.0);
        } else {
          t = fract(uTime * 0.4 + aPhase);
          vFade = 1.0 - t;
        }
        vColor = instanceColor;
        float scale = vFade > 0.0 ? 0.15 + 0.85 * t : 0.0;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position * scale, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying float vFade;
      varying vec3 vColor;
      void main() { gl_FragColor = vec4(vColor * vFade * vFade, 1.0); }`,
  });
  ringMat.visible = !reducedMotion;

  let dots: THREE.InstancedMesh | null = null;
  let rings: THREE.InstancedMesh | null = null;
  let quakes: Quake[] = [];
  let positions: THREE.Vector3[] = [];

  const highlight = new THREE.Mesh(
    new THREE.RingGeometry(0.8, 1, 48),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }),
  );
  highlight.visible = false;
  scene.add(highlight);

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const color = new THREE.Color();

  function setQuakes(next: Quake[]) {
    for (const old of [dots, rings]) if (old) (scene.remove(old), old.dispose());
    quakes = next;
    positions = next.map((qk) => new THREE.Vector3(...latLonToXYZ(qk.lat, qk.lon)));
    const n = Math.max(next.length, 1); // an InstancedMesh needs count >= 1 to allocate
    dots = new THREE.InstancedMesh(dotGeo, dotMat, n);
    rings = new THREE.InstancedMesh(ringGeo, ringMat, n);
    const phases = new Float32Array(n);
    const times = new Float32Array(n);
    next.forEach((qk, i) => {
      times[i] = toHours(qk.time);
      const p = positions[i];
      const size = markerSize(qk.mag);
      q.setFromUnitVectors(Z, p);
      dots!.setMatrixAt(i, m.compose(p, q, s.setScalar(size)));
      rings!.setMatrixAt(i, m.compose(p.clone().multiplyScalar(1.002), q, s.setScalar(size * 4)));
      color.setHSL(magnitudeHue(qk.mag), 0.9, 0.55);
      dots!.setColorAt(i, color);
      rings!.setColorAt(i, color);
      phases[i] = Math.random();
    });
    dots.count = rings.count = next.length;
    ringGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    ringGeo.setAttribute('aTime', new THREE.InstancedBufferAttribute(times, 1));
    dotGeo.setAttribute('aTime', new THREE.InstancedBufferAttribute(times, 1));
    scene.add(dots, rings);
  }

  /** cursor = null: live (everything visible, rings loop). Otherwise only quakes up to `cursor` (ms). */
  let cursorMs: number | null = null;
  function setTimeline(cursor: number | null, pulseMs: number) {
    cursorMs = cursor;
    uniforms.uReplay.value = cursor === null ? 0 : 1;
    uniforms.uCursor.value = cursor === null ? 0 : toHours(cursor);
    uniforms.uPulse.value = Math.max(pulseMs / 3_600_000, 1e-3);
  }

  let flyTo: THREE.Vector3 | null = null;
  function select(quake: Quake | null) {
    const i = quake ? quakes.findIndex((qk) => qk.id === quake.id) : -1;
    highlight.visible = i >= 0;
    if (i < 0) return;
    const p = positions[i];
    q.setFromUnitVectors(Z, p);
    highlight.position.copy(p).multiplyScalar(1.003);
    highlight.quaternion.copy(q);
    highlight.scale.setScalar(markerSize(quakes[i].mag) * 2.2);
    controls.autoRotate = false;
    flyTo = p.clone().normalize();
  }

  // Picking in screen space: tiny markers are hard to hit with a ray, especially by touch.
  const projected = new THREE.Vector3();
  function pickAt(clientX: number, clientY: number, radiusPx: number): Quake | null {
    const rect = renderer.domElement.getBoundingClientRect();
    let best = -1;
    let bestDist = radiusPx * radiusPx;
    positions.forEach((p, i) => {
      if (p.dot(camera.position) <= 1) return; // behind the horizon of the unit sphere
      if (cursorMs !== null && quakes[i].time > cursorMs) return; // not happened yet in the replay
      projected.copy(p).project(camera);
      const dx = ((projected.x + 1) / 2) * rect.width + rect.left - clientX;
      const dy = ((1 - projected.y) / 2) * rect.height + rect.top - clientY;
      const d = dx * dx + dy * dy;
      // Among close markers prefer the stronger one (the array is sorted by magnitude).
      if (d < bestDist && (best < 0 || d < bestDist * 0.25)) (best = i), (bestDist = d);
    });
    return best >= 0 ? quakes[best] : null;
  }

  const canvas = renderer.domElement;
  let down: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
  canvas.addEventListener('pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) {
      onPick(pickAt(e.clientX, e.clientY, e.pointerType === 'touch' ? 28 : 14));
    }
    down = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' && !down) canvas.style.cursor = pickAt(e.clientX, e.clientY, 14) ? 'pointer' : 'grab';
  });
  controls.addEventListener('start', () => {
    controls.autoRotate = false;
    flyTo = null;
  });

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = container;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }).observe(container);

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    uniforms.uTime.value = clock.getElapsedTime();
    if (flyTo) {
      const dist = camera.position.length();
      const dir = camera.position.clone().normalize();
      if (reducedMotion || dir.angleTo(flyTo) < 0.005) (dir.copy(flyTo), (flyTo = null));
      else dir.lerp(flyTo, 0.08).normalize();
      camera.position.copy(dir.multiplyScalar(dist));
    }
    controls.update();
    renderer.render(scene, camera);
  });

  return { setQuakes, select, setTimeline };
}

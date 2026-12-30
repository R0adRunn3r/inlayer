import * as THREE from 'three';
import { OrbitControls } from '../../vendor/OrbitControls.js';
import { TransformControls } from '../../vendor/TransformControls.js';
import { multiply } from '../core/matrix.js';
import { plateOrigin } from '../core/project.js';
import { footprint } from '../core/shapes.js';
import { COLOURS } from './labels.js';

const CLICK_TOLERANCE = 4;
/** Pockets can be tiny on a full plate, so a click this close in pixels is enough. */
const POCKET_REACH = 16;
const BED_COLOUR = 0xa98a55;
const CUT_COLOUR = '#3d5a80';
const OUTLINE_COLOUR = 0xffe3cf;
const VIEWPOINTS = {
  iso: [-0.55, -1, 0.75],
  top: [0, -0.001, 1],
  bottom: [0, -0.001, -1],
  front: [0, -1, 0.02],
};

const toMatrix4 = (m) =>
  new THREE.Matrix4().set(m[0], m[3], m[6], m[9], m[1], m[4], m[7], m[10], m[2], m[5], m[8], m[11], 0, 0, 0, 1);

/** Keeps very light and very dark filaments readable. */
function modelColour(hex) {
  const colour = new THREE.Color(hex.slice(0, 7));
  const { h, s, l } = colour.getHSL({});
  return colour.setHSL(h, s, THREE.MathUtils.clamp(l, 0.22, 0.82));
}

/**
 * 3D view of a plate and its inserts.
 * Reports what the user does through onPlace({ x, y, z, side, instance }), onSelect(insert), onMove({ x, y, z })
 * and onFound(item), for a click on a pocket found in the model.
 */
export class Viewer {
  enabled = false;
  #container;
  #canvas;
  #callbacks;
  #renderer;
  #scene = new THREE.Scene();
  #camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
  #orbit;
  #gizmo;
  #gizmoRoot;
  #arrows;
  #bed = new THREE.Group();
  #models = new THREE.Group();
  #inserts = new THREE.Group();
  #found = new THREE.Group();
  #echoes = new THREE.Group();
  #visuals = new Map();
  #selected = null;
  #isMovable = false;
  #geometries = new Map();
  #instance = null;
  #opacity = 0.45;
  #raycaster = new THREE.Raycaster();
  #pressed = null;
  #dragged = null;
  #dirty = true;

  constructor(container, canvas, callbacks) {
    this.#container = container;
    this.#canvas = canvas;
    this.#callbacks = callbacks;
    this.#renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.#renderer.setPixelRatio(Math.min(devicePixelRatio, 2));

    // OrbitControls reads the up axis only once, when it is created.
    this.#camera.up.set(0, 0, 1);
    this.#orbit = new OrbitControls(this.#camera, canvas);
    this.#orbit.minDistance = 15;
    this.#orbit.maxDistance = 1500;
    this.#orbit.addEventListener('change', () => this.#invalidate());

    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(-60, -120, 160);
    this.#scene.add(new THREE.HemisphereLight(0xffffff, 0x8b9694, 2.2), sun);
    this.#scene.add(this.#bed, this.#models, this.#inserts, this.#found, this.#echoes);
    this.#setUpGizmo();
    this.#listen();

    new ResizeObserver(() => this.#resize()).observe(container);
    this.#renderer.setAnimationLoop(() => {
      this.#orbit.update();
      if (!this.#dirty) return;
      this.#dirty = false;
      this.#renderer.render(this.#scene, this.#camera);
    });
  }

  showPlate(project, instance) {
    this.#instance = instance;
    this.#bed.clear();
    this.#models.clear();
    this.#bed.add(...this.#buildBed(plateOrigin(project, instance.plate), project.settings.bed));
    const { colours } = project.settings;
    for (const item of project.instances.filter(({ plate }) => plate === instance.plate)) {
      const { volumes, settings } = project.objects.get(item.objectId);
      const colour = modelColour(colours[Number(settings.extruder ?? 1) - 1] ?? colours[0]);
      for (const volume of volumes) {
        const isCut = volume.subtype === 'negative_part';
        if (!isCut && volume.subtype !== 'normal_part') continue;
        this.#models.add(this.#buildVolume(volume, item, isCut ? CUT_COLOUR : colour, isCut));
      }
    }
    this.setOpacity(this.#opacity);
  }

  /** `echoes` repeats inserts on the other copies of their object, as { insert, x, y, turn }. */
  updateInserts(entries, selected, echoes = []) {
    for (const [insert, { group }] of this.#visuals) {
      if (entries.some((entry) => entry.insert === insert)) continue;
      this.#inserts.remove(group);
      this.#visuals.delete(insert);
    }
    for (const entry of entries) {
      const { insert, pocket, level } = entry;
      const visual = this.#insertVisual(insert);
      visual.group.position.set(pocket.x, pocket.y, pocket.z0 + insert.h / 2);
      visual.ghost.opacity = entry === selected ? 0.82 : 0.5;
      for (const material of [visual.ghost, visual.solid]) material.color.set(COLOURS[level] ?? COLOURS[insert.kind]);
    }
    this.#echoes.clear();
    for (const { insert, x, y, turn } of echoes) {
      const { group } = this.#visuals.get(insert);
      const echo = group.clone();
      echo.position.set(x, y, group.position.z);
      echo.rotation.z = THREE.MathUtils.degToRad(turn);
      this.#echoes.add(echo);
    }
    this.#selected = selected?.insert ?? null;
    this.#isMovable = Boolean(selected && !selected.insert.cavity);
    if (this.#isMovable) {
      this.#gizmo.showZ = selected.insert.mode === 'closed';
      this.#gizmo.attach(this.#visuals.get(selected.insert).group);
    } else {
      this.#gizmo.detach();
    }
    this.#invalidate();
  }

  /** Highlights the pockets found in the model, through its walls. */
  showCavities(found) {
    for (const { geometry, children } of this.#found.children)
      for (const g of [geometry, children[0].geometry]) g.dispose();
    this.#found.clear();
    for (const item of found) {
      const { points } = footprint(item.shape);
      const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
      const body = new THREE.Mesh(
        new THREE.ExtrudeGeometry(shape, { depth: item.shape.height, bevelEnabled: false }),
        new THREE.MeshBasicMaterial({ color: COLOURS.found, transparent: true, opacity: 0.6, depthTest: false }),
      );
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(body.geometry, 30),
        new THREE.LineBasicMaterial({ color: OUTLINE_COLOUR, transparent: true, depthTest: false }),
      );
      edges.renderOrder = 6;
      body.renderOrder = 5;
      body.add(edges);
      body.position.set(item.shape.x, item.shape.y, item.z);
      body.userData = { item };
      this.#found.add(body);
    }
    this.#invalidate();
  }

  clear() {
    this.updateInserts([], null);
    this.showCavities([]);
    this.#bed.clear();
    this.#models.clear();
    for (const geometry of this.#geometries.values()) geometry.dispose();
    this.#geometries.clear();
    this.#invalidate();
  }

  /** Frames the whole plate. */
  look(viewpoint) {
    this.#models.updateMatrixWorld(true);
    const { min, max } = new THREE.Box3().setFromObject(this.#models);
    const centre = min.clone().add(max).divideScalar(2);
    const radius = min.distanceTo(max) / 2;
    const halfAngle = THREE.MathUtils.degToRad(this.#camera.fov / 2);
    const distance = ((radius / Math.sin(halfAngle)) * 1.12) / Math.min(1, this.#camera.aspect);
    const direction = new THREE.Vector3(...VIEWPOINTS[viewpoint]).normalize();
    this.#camera.position.copy(centre).addScaledVector(direction, distance);
    this.#orbit.target.copy(centre);
    this.#orbit.update();
    this.#invalidate();
  }

  setOpacity(opacity) {
    this.#opacity = opacity;
    for (const { material, userData } of this.#models.children) {
      const own = userData.instance === this.#instance;
      if (userData.isCut) material.opacity = 0.35;
      else material.opacity = own ? opacity : Math.min(opacity, 0.25);
    }
    this.#invalidate();
  }

  #invalidate() {
    this.#dirty = true;
  }

  #resize() {
    const { clientWidth, clientHeight } = this.#container;
    if (!clientWidth || !clientHeight) return;
    this.#renderer.setSize(clientWidth, clientHeight, false);
    this.#camera.aspect = clientWidth / clientHeight;
    this.#camera.updateProjectionMatrix();
    this.#invalidate();
  }

  #buildBed([x, y], [width, depth]) {
    const surface = new THREE.Mesh(
      new THREE.PlaneGeometry(width, depth),
      new THREE.MeshBasicMaterial({
        color: BED_COLOUR,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    surface.position.set(x + width / 2, y + depth / 2, -0.05);
    const points = [];
    for (let i = 0; i <= width; i += 10) points.push(x + i, y, -0.04, x + i, y + depth, -0.04);
    for (let i = 0; i <= depth; i += 10) points.push(x, y + i, -0.04, x + width, y + i, -0.04);
    const grid = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3)),
      new THREE.LineBasicMaterial({ color: 0x8a6d3b, transparent: true, opacity: 0.35 }),
    );
    return [surface, grid];
  }

  #buildVolume({ mesh, transform }, instance, color, isCut) {
    if (!this.#geometries.has(mesh)) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(mesh.index, 1));
      this.#geometries.set(mesh, geometry);
    }
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.75,
      flatShading: true,
      transparent: true,
      depthWrite: !isCut,
    });
    const object = new THREE.Mesh(this.#geometries.get(mesh), material);
    object.matrixAutoUpdate = false;
    object.matrix.copy(toMatrix4(multiply(transform, instance.transform)));
    object.renderOrder = isCut ? 2 : 1;
    object.userData = { instance, isCut };
    return object;
  }

  /** An insert is drawn twice: solid where visible, and as a ghost through the model. */
  #insertVisual(insert) {
    const key = [insert.kind, insert.shape, insert.w, insert.d, insert.h, insert.rot].join();
    const existing = this.#visuals.get(insert);
    if (existing?.key === key) return existing;

    const group = existing?.group ?? new THREE.Group();
    group.clear();
    this.#inserts.add(group);
    const { points, innerRadius } = footprint(insert);
    const outline = (scale) => points.map(([x, y]) => new THREE.Vector2(x * scale, y * scale));
    const shape = new THREE.Shape(outline(1));
    if (insert.kind === 'nut') shape.holes.push(new THREE.Path().absarc(0, 0, insert.w * 0.28, 0, 2 * Math.PI, true));
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: insert.h, bevelEnabled: false });
    geometry.translate(0, 0, -insert.h / 2);
    const ghost = new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false });
    const solid = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, depthWrite: false });
    const body = new THREE.Mesh(geometry, ghost);
    const visible = new THREE.Mesh(geometry, solid);
    body.renderOrder = 5;
    visible.renderOrder = 4;
    body.userData = { insert };
    group.add(body, visible);

    const rings = insert.kind === 'nfc' ? [1, 0.92, 0.83, 0.74, 0.65, 0.56] : [1];
    for (const z of [insert.h / 2 + 0.02, -insert.h / 2 - 0.02]) {
      for (const scale of rings) {
        const line = new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints(outline(scale).map(({ x, y }) => new THREE.Vector3(x, y, z))),
          new THREE.LineBasicMaterial({ color: OUTLINE_COLOUR, transparent: true, opacity: 0.7, depthTest: false }),
        );
        line.renderOrder = 6;
        group.add(line);
      }
    }

    const gripRadius = Math.max(innerRadius * 0.45, Math.min(innerRadius, 2.5));
    const grip = new THREE.Mesh(
      new THREE.CylinderGeometry(gripRadius, gripRadius, Math.max(insert.h, 1), 32).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    group.add(grip);
    const visual = { key, group, body, grip, ghost, solid };
    this.#visuals.set(insert, visual);
    return visual;
  }

  #setUpGizmo() {
    this.#gizmo = new TransformControls(this.#camera, this.#canvas);
    this.#gizmo.setSize(1.25);
    this.#gizmoRoot = this.#gizmo.getHelper();
    this.#scene.add(this.#gizmoRoot);
    this.#gizmoRoot.traverse((object) => {
      if (object.picker) this.#arrows = object;
    });
    for (const handles of [this.#arrows.gizmo.translate, this.#arrows.picker.translate]) {
      handles.remove(...handles.children.filter(({ name }) => !['X', 'Y', 'Z'].includes(name)));
    }
    this.#gizmo.addEventListener('change', () => this.#invalidate());
    this.#gizmo.addEventListener('objectChange', () => {
      if (this.#gizmo.dragging) this.#callbacks.onMove(this.#gizmo.object.position.clone());
    });
  }

  #listen() {
    // Capturing lets this run before the orbit and arrow controls see the event.
    this.#canvas.addEventListener('pointerdown', (event) => this.#onPointerDown(event), true);
    this.#canvas.addEventListener('pointermove', (event) => this.#onPointerMove(event));
    this.#canvas.addEventListener('pointerup', (event) => this.#onPointerUp(event));
    this.#canvas.addEventListener('pointercancel', () => this.#release());
  }

  #pick({ clientX, clientY }, objects) {
    const { left, top, width, height } = this.#canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(((clientX - left) / width) * 2 - 1, 1 - ((clientY - top) / height) * 2);
    this.#raycaster.setFromCamera(pointer, this.#camera);
    return this.#raycaster.intersectObjects(objects, false)[0];
  }

  #isOnArrow(event) {
    if (!this.#isMovable) return false;
    this.#scene.updateMatrixWorld();
    return Boolean(
      this.#pick(
        event,
        this.#arrows.picker.translate.children.filter(({ visible }) => visible),
      ),
    );
  }

  #isOnGrip(event) {
    return this.#isMovable && Boolean(this.#pick(event, [this.#visuals.get(this.#selected).grip]));
  }

  /** The pocket under the pointer, or the nearest one within reach. */
  #foundAt(event) {
    const hit = this.#pick(event, this.#found.children)?.object;
    if (hit) return hit.userData.item;
    const { left, top, width, height } = this.#canvas.getBoundingClientRect();
    let best = { distance: POCKET_REACH };
    for (const { position, userData } of this.#found.children) {
      const { x, y } = position.clone().project(this.#camera);
      const distance = Math.hypot(
        left + ((x + 1) / 2) * width - event.clientX,
        top + ((1 - y) / 2) * height - event.clientY,
      );
      if (distance < best.distance) best = { distance, item: userData.item };
    }
    return best.item;
  }

  #onPointerDown(event) {
    if (!this.enabled || event.button !== 0) return;
    this.#container.focus({ preventScroll: true });
    if (this.#isOnArrow(event)) {
      this.#orbit.enabled = false;
      return;
    }
    this.#pressed = { x: event.clientX, y: event.clientY };
    if (!this.#isOnGrip(event)) return;
    const { position } = this.#visuals.get(this.#selected).group;
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -position.z);
    const { ray } = this.#raycaster;
    const start = ray.intersectPlane(plane, new THREE.Vector3());
    // Seen from the side, a small movement of the pointer would throw the insert far away.
    if (!start || Math.abs(ray.direction.z) < 0.2) return;
    this.#dragged = { plane, offset: position.clone().sub(start) };
    this.#orbit.enabled = false;
    this.#canvas.setPointerCapture(event.pointerId);
    this.#container.classList.add('dragging');
  }

  #onPointerMove(event) {
    if (this.#dragged) {
      this.#pick(event, []);
      const point = this.#raycaster.ray.intersectPlane(this.#dragged.plane, new THREE.Vector3());
      if (point) this.#callbacks.onMove(point.add(this.#dragged.offset));
    } else if (!this.#pressed && !this.#gizmo.dragging) {
      this.#container.classList.toggle(
        'on-insert',
        this.#isOnArrow(event) || this.#isOnGrip(event) || Boolean(this.#foundAt(event)),
      );
    }
  }

  #onPointerUp(event) {
    const start = this.#pressed;
    this.#release();
    if (!start || !this.enabled) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= CLICK_TOLERANCE) return;
    const bodies = [...this.#visuals.values()].map(({ body }) => body);
    const clicked = this.#pick(event, bodies)?.object.userData.insert;
    if (clicked && clicked !== this.#selected) {
      this.#callbacks.onSelect(clicked);
      return;
    }
    if (this.#isOnGrip(event)) return;
    const found = this.#foundAt(event);
    if (found) {
      this.#callbacks.onFound(found);
      return;
    }
    const hit = this.#pick(
      event,
      this.#models.children.filter(({ userData }) => !userData.isCut),
    );
    if (hit) this.#place(hit);
  }

  #place({ point: { x, y, z }, face, object }) {
    const normal = face.normal.clone().transformDirection(object.matrixWorld);
    const side = normal.z > 0.5 ? 'top' : normal.z < -0.5 ? 'bottom' : 'side';
    this.#callbacks.onPlace({ x, y, z, side, instance: object.userData.instance });
  }

  #release() {
    this.#pressed = null;
    this.#dragged = null;
    this.#orbit.enabled = true;
    this.#container.classList.remove('dragging');
  }
}

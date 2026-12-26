import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { fetchBytesWithProgress } from "../dance/kinematics";
import type { BodyPoseMap } from "../sim/simEngine";

interface VisualGeomSpec {
  mesh: string;
  pos: [number, number, number];
  quat: [number, number, number, number]; // [w, x, y, z]
  rgba: [number, number, number, number];
  isJaw: boolean;
}

interface VisualSceneSpec {
  bodies: Array<{
    name: string;
    geoms: VisualGeomSpec[];
  }>;
}
/** Build a crisp 1 m x 1 m tiled MuJoCo-style laboratory floor texture (50 cm checker + 10 cm sub-grid). */
function createLabFloorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;

  // 2x2 high-contrast laboratory checkerboard (each tile = 0.50 m x 0.50 m)
  const half = size / 2;
  const colA = "#5a6d86";
  const colB = "#6c819c";
  ctx.fillStyle = colA;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = colB;
  ctx.fillRect(0, 0, half, half);
  ctx.fillRect(half, half, half, half);

  // 10 cm (0.10 m) fine sub-grid lines so every MiniDuck step (~10 cm) is visually clear
  ctx.strokeStyle = "rgba(226, 232, 240, 0.30)";
  ctx.lineWidth = 2;
  const subStep = size / 10;
  ctx.beginPath();
  for (let i = 1; i < 10; i++) {
    if (i === 5) continue;
    const p = Math.round(i * subStep) + 0.5;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // 50 cm (0.50 m) mid-tile dividers
  ctx.strokeStyle = "rgba(241, 245, 249, 0.58)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(half, 0);
  ctx.lineTo(half, size);
  ctx.moveTo(0, half);
  ctx.lineTo(size, half);
  ctx.stroke();

  // 1.0 m primary border lines + corner crosshairs
  ctx.strokeStyle = "rgba(255, 255, 255, 0.82)";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, size - 4, size - 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(30, 30);
  tex.anisotropy = Math.min(Math.max(maxAnisotropy, 1), 16);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Three.js viewport synced directly to MuJoCo body poses, plus 3D teaching
 * vectors (trunk frame axes, projected gravity arrow, velocity command arrow),
 * visual mouth animation, soccer ball, and mouse-drag perturbation.
 */
export class MiniDuckScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly keyLightTarget = new THREE.Object3D();

  /** MuJoCo (+Z up) -> Three.js (+Y up) root transform. */
  private readonly mjRoot = new THREE.Group();
  private readonly bodyGroups = new Map<string, THREE.Group>();
  /** Mechanical jaw hinge group in `jaw_soft` body frame (aligned with mouth servo + bearing Y axis). */
  private jawPivot: THREE.Group | null = null;
  private readonly raycastMeshes: THREE.Object3D[] = [];
  private ballMesh!: THREE.Mesh;

  // 3D teaching overlays (inside mjRoot so all math stays in MuJoCo coordinates!)
  private readonly overlayGroup = new THREE.Group();
  private readonly trunkOverlayGroup = new THREE.Group();
  private readonly trunkAxes: THREE.AxesHelper;
  private readonly gravityArrow: THREE.ArrowHelper;
  private readonly cmdArrow: THREE.ArrowHelper;
  private readonly grabLine: THREE.Line;
  private readonly grabLineGeo: THREE.BufferGeometry;

  // Dance stage extras (disabled by default in simulator view)
  private readonly beatRing: THREE.Mesh;
  private floorPathGeo: THREE.BufferGeometry;
  private readonly floorPathLine: THREE.Line;
  private beatPulse = 0;

  private mouthAngle = 0;
  private chaseCamera = true;
  private showVectors = true;
  private prevTrunkThreePos = new THREE.Vector3(0, 0.125, 0);
  private hasPrevTrunk = false;

  // Mouse drag perturbation state
  private readonly raycaster = new THREE.Raycaster();
  private readonly dragPlane = new THREE.Plane();
  private readonly pointerNdc = new THREE.Vector2();
  private dragging = false;
  private grabCallback: ((pos: [number, number, number] | null) => void) | null = null;
  private readonly resizeObserver: ResizeObserver;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#212c3c");
    this.scene.fog = new THREE.Fog("#212c3c", 7.0, 24.0);

    const w = Math.max(container.clientWidth, 320);
    const h = Math.max(container.clientHeight, 240);
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.02, 40);
    this.camera.position.set(0.42, 0.28, 0.42);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 0.12, 0);
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 0.25;
    this.controls.maxDistance = 4.0;

    // Studio lighting with high-res shadow frustum that follows the duck
    const hemi = new THREE.HemisphereLight(0xf1f6ff, 0x3b4a5e, 1.25);
    this.scene.add(hemi);
    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.55);
    this.keyLight.position.set(1.5, 2.8, 1.6);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 0.2;
    this.keyLight.shadow.camera.far = 9;
    const d = 0.9;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0003;
    this.keyLight.shadow.normalBias = 0.004;
    this.scene.add(this.keyLightTarget);
    this.keyLight.target = this.keyLightTarget;
    this.scene.add(this.keyLight);

    const rim = new THREE.DirectionalLight(0xc2dcff, 0.45);
    rim.position.set(-1.6, 2.0, -1.8);
    this.scene.add(rim);

    // High-clarity tiled MuJoCo laboratory floor (0.5 m checker + 0.1 m sub-grid)
    const floorTex = createLabFloorTexture(this.renderer.capabilities.getMaxAnisotropy());
    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.85,
      metalness: 0.04,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // Subtle world origin X (+red, forward) / Y (+green, left) floor reference bars
    const axisX = new THREE.Mesh(
      new THREE.PlaneGeometry(0.5, 0.007),
      new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.7 }),
    );
    axisX.rotation.x = -Math.PI / 2;
    axisX.position.set(0.25, 0.0012, 0);
    this.scene.add(axisX);

    const axisY = new THREE.Mesh(
      new THREE.PlaneGeometry(0.007, 0.5),
      new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.7 }),
    );
    axisY.rotation.x = -Math.PI / 2;
    axisY.position.set(0, 0.0012, -0.25);
    this.scene.add(axisY);
    // MuJoCo root (+Z up -> +Y up)
    this.mjRoot.rotation.x = -Math.PI / 2;
    this.scene.add(this.mjRoot);

    // 3D teaching overlays (in MuJoCo frame)
    this.trunkAxes = new THREE.AxesHelper(0.14);
    this.trunkOverlayGroup.add(this.trunkAxes);
    this.gravityArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(0, 0, 0),
      0.18,
      0x38bdf8,
      0.036,
      0.022,
    );
    this.trunkOverlayGroup.add(this.gravityArrow);
    this.overlayGroup.add(this.trunkOverlayGroup);

    this.cmdArrow = new THREE.ArrowHelper(
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 0, 0.012),
      0.2,
      0x4ade80,
      0.04,
      0.026,
    );
    this.cmdArrow.visible = false;
    this.overlayGroup.add(this.cmdArrow);
    this.mjRoot.add(this.overlayGroup);

    // Mouse grab spring tether line
    this.grabLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    this.grabLine = new THREE.Line(
      this.grabLineGeo,
      new THREE.LineBasicMaterial({ color: 0xf97316 }),
    );
    this.grabLine.visible = false;
    this.mjRoot.add(this.grabLine);

    // Dance floor beat pulse ring + choreography XY path trail (in MuJoCo XY plane, z = 0.003)
    const ringGeo = new THREE.RingGeometry(0.11, 0.138, 48);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
    });
    this.beatRing = new THREE.Mesh(ringGeo, ringMat);
    this.beatRing.position.set(0, 0, 0.0025);
    this.beatRing.visible = false;
    this.mjRoot.add(this.beatRing);

    this.floorPathGeo = new THREE.BufferGeometry();
    this.floorPathLine = new THREE.Line(
      this.floorPathGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.78 }),
    );
    this.floorPathLine.visible = false;
    this.mjRoot.add(this.floorPathLine);

    // Soccer ball (70 mm diameter matching ball.xml)
    this.ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.035, 24, 24),
      new THREE.MeshStandardMaterial({
        color: "#f97316",
        roughness: 0.4,
        metalness: 0.08,
      }),
    );
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    this.ballMesh.visible = false;
    this.mjRoot.add(this.ballMesh);

    this.bindPointerDrag();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
  }

  setGrabCallback(cb: (pos: [number, number, number] | null) => void): void {
    this.grabCallback = cb;
  }

  setChaseCamera(enabled: boolean): void {
    this.chaseCamera = enabled;
  }

  setShowVectors(enabled: boolean): void {
    this.showVectors = enabled;
    this.overlayGroup.visible = enabled;
  }

  setBeatRingVisible(visible: boolean): void {
    this.beatRing.visible = visible;
  }

  setBeatPulse(strength: number): void {
    this.beatPulse = Math.max(0, Math.min(1, strength));
  }

  setFloorPath(xyPoints: Array<[number, number]>, visible = true): void {
    if (!visible || xyPoints.length < 2) {
      this.floorPathLine.visible = false;
      return;
    }
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < xyPoints.length; i++) {
      const pair = xyPoints[i];
      if (!pair) continue;
      const x = pair[0];
      const y = pair[1];
      if (Number.isFinite(x) && Number.isFinite(y)) {
        pts.push(new THREE.Vector3(x, y, 0.004));
      }
    }
    if (pts.length < 2) {
      this.floorPathLine.visible = false;
      return;
    }
    const nextGeo = new THREE.BufferGeometry().setFromPoints(pts);
    this.floorPathGeo.dispose();
    this.floorPathGeo = nextGeo;
    this.floorPathLine.geometry = nextGeo;
    this.floorPathLine.visible = true;
  }

  setCameraPreset(preset: "front" | "side" | "top", anchorThree?: [number, number, number]): void {
    const cx = anchorThree ? anchorThree[0] : this.controls.target.x;
    const cy = anchorThree ? anchorThree[1] : 0.12;
    const cz = anchorThree ? anchorThree[2] : this.controls.target.z;
    this.controls.target.set(cx, cy, cz);
    if (preset === "front") {
      this.camera.position.set(cx + 0.56, cy + 0.16, cz + 0.24);
    } else if (preset === "side") {
      this.camera.position.set(cx + 0.12, cy + 0.16, cz + 0.62);
    } else {
      this.camera.position.set(cx + 0.02, cy + 1.05, cz + 0.55);
    }
    this.controls.update();
  }

  resetCameraTracking(): void {
    this.hasPrevTrunk = false;
  }

  async loadVisualAssets(
    onProgress?: (loadedBytes: number, totalBytes: number) => void,
  ): Promise<void> {
    const base = new URL("./", window.location.href);
    const [sceneBytes, glbBytes] = await Promise.all([
      fetchBytesWithProgress(new URL("miniduck/visual_scene.json", base).href),
      fetchBytesWithProgress(new URL("miniduck/visual.glb", base).href, {
        expectedBytes: 5974160,
        onProgress,
      }),
    ]);
    const spec = JSON.parse(new TextDecoder().decode(sceneBytes)) as VisualSceneSpec;
    const glbBuf = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength) as ArrayBuffer;
    const gltf = await new GLTFLoader().parseAsync(glbBuf, "");

    const geomByName = new Map<string, THREE.BufferGeometry>();
    gltf.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        const key = m.name || m.geometry.name;
        if (key && !geomByName.has(key)) {
          const g = m.geometry.clone();
          g.computeVertexNormals();
          geomByName.set(key, g);
        }
      }
    });

    const matCache = new Map<string, THREE.MeshStandardMaterial>();
    const getMat = (rgba: [number, number, number, number]) => {
      const key = rgba.map((v) => v.toFixed(3)).join(",");
      let mat = matCache.get(key);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(rgba[0], rgba[1], rgba[2]),
          roughness: 0.45,
          metalness: 0.1,
          transparent: rgba[3] < 0.99,
          opacity: rgba[3],
        });
        matCache.set(key, mat);
      }
      return mat;
    };

    // Mechanical jaw hinge axis in `jaw_soft` body frame:
    // mouth servo xl330 is at [0.003, +0.0255, -0.018], opposite bearing at [0.0032, -0.04, -0.018].
    // In `jaw_soft` body frame, +X = world +Z (up), +Y = world +Y (left hinge axis), -Z = world +X (forward beak).
    const JAW_HINGE_POS: readonly [number, number, number] = [0.003, 0.0, -0.018];

    for (const body of spec.bodies) {
      const grp = new THREE.Group();
      grp.name = body.name;
      let bodyJawPivot: THREE.Group | null = null;
      for (const g of body.geoms) {
        const geom = geomByName.get(g.mesh);
        if (!geom) continue;
        const mesh = new THREE.Mesh(geom, getMat(g.rgba));
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        if (g.isJaw) {
          if (!bodyJawPivot) {
            bodyJawPivot = new THREE.Group();
            bodyJawPivot.name = "jaw_hinge_pivot";
            bodyJawPivot.position.set(JAW_HINGE_POS[0], JAW_HINGE_POS[1], JAW_HINGE_POS[2]);
            grp.add(bodyJawPivot);
            this.jawPivot = bodyJawPivot;
          }
          mesh.position.set(
            g.pos[0] - JAW_HINGE_POS[0],
            g.pos[1] - JAW_HINGE_POS[1],
            g.pos[2] - JAW_HINGE_POS[2],
          );
          mesh.quaternion.set(g.quat[1], g.quat[2], g.quat[3], g.quat[0]);
          bodyJawPivot.add(mesh);
        } else {
          mesh.position.set(g.pos[0], g.pos[1], g.pos[2]);
          mesh.quaternion.set(g.quat[1], g.quat[2], g.quat[3], g.quat[0]);
          grp.add(mesh);
        }
        this.raycastMeshes.push(mesh);
      }
      this.bodyGroups.set(body.name, grp);
      this.mjRoot.add(grp);
    }
  }

  sync(
    poses: BodyPoseMap,
    mouthOpen: boolean | number,
    projGravity: readonly [number, number, number],
    cmdVel: readonly [number, number, number],
  ): void {
    for (const [name, grp] of this.bodyGroups) {
      const p = poses[name];
      if (!p) continue;
      grp.position.set(p.pos[0], p.pos[1], p.pos[2]);
      grp.quaternion.set(p.quat[1], p.quat[2], p.quat[3], p.quat[0]);
    }

    // Smooth visual mouth open/close (0..30 deg = 0.5236 rad matching firmware MOUTH_OPEN_RAD).
    // Positive rotation around `jaw_soft` body +Y swings the forward (-Z) beak downward (-X = world -Z).
    const mouthFactor = typeof mouthOpen === "number" ? Math.max(0, Math.min(1, mouthOpen)) : mouthOpen ? 1 : 0;
    const targetMouth = mouthFactor * 0.5236;
    this.mouthAngle += (targetMouth - this.mouthAngle) * 0.32;
    if (this.jawPivot) {
      this.jawPivot.rotation.set(0, this.mouthAngle, 0);
    }
    // Ball sync
    const ball = poses.ball;
    if (ball && Math.abs(ball.pos[0]) < 20) {
      this.ballMesh.visible = true;
      this.ballMesh.position.set(ball.pos[0], ball.pos[1], ball.pos[2]);
      this.ballMesh.quaternion.set(
        ball.quat[1],
        ball.quat[2],
        ball.quat[3],
        ball.quat[0],
      );
    } else {
      this.ballMesh.visible = false;
    }

    // Trunk overlays & chase camera
    const trunk = poses.trunk_base;
    if (trunk) {
      if (this.showVectors) {
        this.trunkOverlayGroup.position.set(trunk.pos[0], trunk.pos[1], trunk.pos[2]);
        this.trunkOverlayGroup.quaternion.set(
          trunk.quat[1],
          trunk.quat[2],
          trunk.quat[3],
          trunk.quat[0],
        );
        const gDir = new THREE.Vector3(
          projGravity[0],
          projGravity[1],
          projGravity[2],
        ).normalize();
        this.gravityArrow.setDirection(gDir);

        // Command arrow on floor aligned with trunk yaw
        const speed = Math.hypot(cmdVel[0], cmdVel[1]);
        if (speed > 0.03) {
          const [qw, qx, qy, qz] = trunk.quat;
          const yaw = Math.atan2(
            2 * (qw * qz + qx * qy),
            1 - 2 * (qy * qy + qz * qz),
          );
          const wx = Math.cos(yaw) * cmdVel[0] - Math.sin(yaw) * cmdVel[1];
          const wy = Math.sin(yaw) * cmdVel[0] + Math.cos(yaw) * cmdVel[1];
          this.cmdArrow.visible = true;
          this.cmdArrow.position.set(trunk.pos[0], trunk.pos[1], 0.012);
          this.cmdArrow.setDirection(new THREE.Vector3(wx, wy, 0).normalize());
          this.cmdArrow.setLength(0.12 + speed * 0.45, 0.04, 0.024);
        } else {
          this.cmdArrow.visible = false;
        }
      }

      // Update chase camera & dynamic contact shadow frustum in Three.js coordinates (x, z, -y)
      if (this.beatRing.visible) {
        this.beatRing.position.set(trunk.pos[0], trunk.pos[1], 0.0025);
        const s = 1.0 + 0.28 * this.beatPulse;
        this.beatRing.scale.set(s, s, 1);
        const mat = this.beatRing.material as THREE.MeshBasicMaterial;
        mat.opacity = 0.28 + 0.62 * this.beatPulse;
      }
      const curThree = new THREE.Vector3(trunk.pos[0], trunk.pos[2], -trunk.pos[1]);
      this.keyLightTarget.position.set(curThree.x, 0, curThree.z);
      this.keyLight.position.set(curThree.x + 1.5, 2.8, curThree.z + 1.6);
      if (this.chaseCamera && this.hasPrevTrunk) {
        const dx = curThree.x - this.prevTrunkThreePos.x;
        const dz = curThree.z - this.prevTrunkThreePos.z;
        this.camera.position.x += dx;
        this.camera.position.z += dz;
        this.controls.target.x += dx;
        this.controls.target.z += dz;
      }
      this.prevTrunkThreePos.copy(curThree);
      this.hasPrevTrunk = true;
    }
    this.draw();
  }

  /** Draw the stage as it stands, from wherever the camera has been moved to. */
  draw(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  private bindPointerDrag(): void {
    const dom = this.renderer.domElement;
    const hitPoint = new THREE.Vector3();

    const updateNdc = (e: PointerEvent) => {
      const rect = dom.getBoundingClientRect();
      this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    dom.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !e.shiftKey) return;
      updateNdc(e);
      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      const hits = this.raycaster.intersectObjects(this.raycastMeshes, false);
      if (hits.length === 0) return;

      this.dragging = true;
      this.controls.enabled = false;
      const normal = new THREE.Vector3();
      this.camera.getWorldDirection(normal).negate();
      this.dragPlane.setFromNormalAndCoplanarPoint(normal, hits[0].point);
      dom.setPointerCapture(e.pointerId);
      this.pushGrabFromThreePoint(hits[0].point);
    });

    dom.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      updateNdc(e);
      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      if (this.raycaster.ray.intersectPlane(this.dragPlane, hitPoint)) {
        this.pushGrabFromThreePoint(hitPoint);
      }
    });

    const endDrag = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.controls.enabled = true;
      this.grabLine.visible = false;
      this.grabCallback?.(null);
    };

    dom.addEventListener("pointerup", endDrag);
    dom.addEventListener("pointercancel", endDrag);
  }

  private pushGrabFromThreePoint(threeWorld: THREE.Vector3): void {
    // Inverse of mjRoot.rotation.x = -PI/2: MuJoCo (x, y, z) = Three (x, -z, y)
    const mjPos: [number, number, number] = [
      threeWorld.x,
      -threeWorld.z,
      Math.max(0.04, threeWorld.y),
    ];
    this.grabCallback?.(mjPos);

    const trunk = this.bodyGroups.get("trunk_base");
    if (trunk) {
      const posAttr = this.grabLineGeo.attributes.position as THREE.BufferAttribute;
      posAttr.setXYZ(0, trunk.position.x, trunk.position.y, trunk.position.z);
      posAttr.setXYZ(1, mjPos[0], mjPos[1], mjPos[2]);
      posAttr.needsUpdate = true;
      this.grabLine.visible = true;
    }
  }

  resize(): void {
    const w = Math.max(this.container.clientWidth, 100);
    const h = Math.max(this.container.clientHeight, 100);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.draw(); // a new size empties the canvas
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.renderer.dispose();
  }
}

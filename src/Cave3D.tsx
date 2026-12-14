import { useEffect, useRef } from 'react';
import type * as THREE_NS from 'three';

export type RunMode = 'stop' | 'run' | 'fast';
export type CaveEvent = 'none' | 'fall' | 'feint' | 'clear' | 'rescue';
export type CaveControl = { mode: RunMode; suspense: boolean; paused: boolean; event: CaveEvent; omen?: number };

// 速度(ワールド単位/秒)と枕木間隔。間隔が一定なので速くても規則的に流れる
const SPEED = { stop: 0, run: 7, fast: 17 } as const;
const LENGTH = 56; // 奥行き
const Z_NEAR = 3; // カメラ後方で折り返す位置
const SLEEPER_GAP = 1.4;
const TORCH_GAP = 8;
const TORCH_COUNT = Math.floor(LENGTH / TORCH_GAP);
const EMBERS = 5;
const R = 3.3; // トンネル半径
const FLOOR_Y = -1.2;
const LAVA_Y = -10;
const CAM_Z = Z_NEAR - 1;
const OMEN_S = 0.7; // 不正解/フェイントの予兆(崩落)の長さ
const GRAVITY = 12;
const FEINT_GAP = 9; // フェイント時に床が無くなる長さ(橋渡し)
const OFF = 1e5;
const ROOM_Z = -9; // 財宝の山の中心(到着時の画面座標)
const ROOM_START = -46;
const CATCH_DROP = 6.8; // 溶岩の手前でレールが受け止める高さ(落下量)
const smooth = (k: number) => (k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k));

export const hasWebGL = () => {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
};

/** 3D の洞窟トンネル。three.js は動的 import(読み込み前/失敗時は onFail で CSS 背景へ) */
export function Cave3D({ control, onFail, onCue }: { control: React.MutableRefObject<CaveControl>; onFail: () => void; onCue: (cue: 'fall' | 'impact' | 'arrive' | 'rescued' | 'rescueEnd') => void }) {
  const cueRef = useRef(onCue);
  cueRef.current = onCue;
  const host = useRef<HTMLDivElement>(null);
  const glowEl = useRef<HTMLDivElement>(null);
  const flashEl = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};

    (async () => {
      let T: typeof THREE_NS;
      try {
        T = await import('three');
      } catch {
        onFail();
        return;
      }
      if (disposed || !host.current) return;
      const el = host.current;

      let renderer: THREE_NS.WebGLRenderer;
      try {
        renderer = new T.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
      } catch {
        onFail();
        return;
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      el.insertBefore(renderer.domElement, el.firstChild);
      renderer.localClippingEnabled = true;
      renderer.domElement.className = 'cave3d-canvas';

      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const scene = new T.Scene();
      const FOG = 0x050302;
      scene.background = new T.Color(FOG);
      scene.fog = new T.Fog(FOG, 5, 34);
      const camera = new T.PerspectiveCamera(62, 1, 0.1, 80);
      const disposables: { dispose: () => void }[] = [renderer];

      // ---------- procedural textures ----------
      const canvasTex = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, repeat?: [number, number]) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        draw(c.getContext('2d')!);
        const t = new T.CanvasTexture(c);
        t.colorSpace = T.SRGBColorSpace;
        t.wrapS = t.wrapT = T.RepeatWrapping;
        t.anisotropy = 4;
        if (repeat) t.repeat.set(...repeat);
        disposables.push(t);
        return t;
      };
      const rnd = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

      const brickTex = canvasTex(
        512,
        256,
        (g) => {
          const r = rnd(7);
          g.fillStyle = '#1a120a';
          g.fillRect(0, 0, 512, 256);
          const rows = 4;
          const cols = 4;
          const bh = 256 / rows;
          const bw = 512 / cols;
          for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols + 1; x++) {
              const ox = (y % 2 ? bw / 2 : 0) + x * bw - bw / 2 * 0;
              const l = 38 + r() * 18;
              g.fillStyle = `hsl(${28 + r() * 10},${28 + r() * 14}%,${l}%)`;
              g.fillRect(ox + 4, y * bh + 4, bw - 8, bh - 8);
              // ざらつき
              for (let i = 0; i < 90; i++) {
                g.fillStyle = `rgba(${r() > 0.5 ? '0,0,0' : '255,230,190'},${r() * 0.12})`;
                g.fillRect(ox + 4 + r() * (bw - 8), y * bh + 4 + r() * (bh - 8), 2 + r() * 5, 2 + r() * 4);
              }
              // 縁の影
              g.fillStyle = 'rgba(0,0,0,.25)';
              g.fillRect(ox + 4, y * bh + bh - 12, bw - 8, 8);
            }
          }
        },
        [6, LENGTH / 1.7],
      );
      const woodTex = canvasTex(128, 64, (g) => {
        const r = rnd(3);
        g.fillStyle = '#7a4f28';
        g.fillRect(0, 0, 128, 64);
        for (let i = 0; i < 26; i++) {
          g.strokeStyle = `rgba(${r() > 0.5 ? '40,20,5' : '170,120,70'},${0.15 + r() * 0.25})`;
          g.lineWidth = 1 + r() * 2;
          g.beginPath();
          const y = r() * 64;
          g.moveTo(0, y);
          g.bezierCurveTo(40, y + r() * 6 - 3, 90, y + r() * 6 - 3, 128, y + r() * 4 - 2);
          g.stroke();
        }
      });
      const gravelTex = canvasTex(
        256,
        256,
        (g) => {
          const r = rnd(11);
          g.fillStyle = '#2b2118';
          g.fillRect(0, 0, 256, 256);
          for (let i = 0; i < 900; i++) {
            const l = 18 + r() * 28;
            g.fillStyle = `hsl(30,${10 + r() * 15}%,${l}%)`;
            g.beginPath();
            g.ellipse(r() * 256, r() * 256, 1 + r() * 3.5, 1 + r() * 2.5, r() * 3, 0, 7);
            g.fill();
          }
        },
        [3, LENGTH / 2],
      );
      const flameTex = canvasTex(64, 64, (g) => {
        const grd = g.createRadialGradient(32, 38, 2, 32, 34, 30);
        grd.addColorStop(0, 'rgba(255,250,200,1)');
        grd.addColorStop(0.25, 'rgba(255,190,60,.95)');
        grd.addColorStop(0.6, 'rgba(255,90,10,.5)');
        grd.addColorStop(1, 'rgba(255,60,0,0)');
        g.fillStyle = grd;
        g.beginPath();
        g.moveTo(32, 2);
        g.bezierCurveTo(52, 22, 58, 34, 32, 62);
        g.bezierCurveTo(6, 34, 12, 22, 32, 2);
        g.fill();
        g.globalCompositeOperation = 'source-in';
        g.fillStyle = grd;
        g.fillRect(0, 0, 64, 64);
      });
      flameTex.wrapS = flameTex.wrapT = T.ClampToEdgeWrapping;
      const glowTex = canvasTex(64, 64, (g) => {
        const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
        grd.addColorStop(0, 'rgba(255,200,120,.9)');
        grd.addColorStop(1, 'rgba(255,120,30,0)');
        g.fillStyle = grd;
        g.fillRect(0, 0, 64, 64);
      });
      glowTex.wrapS = glowTex.wrapT = T.ClampToEdgeWrapping;

      // 崖(奈落): 画面座標 z=e1 より奥〜e2 の範囲の床/レール/トンネル下半分を消す(クリッピング)
      const mkPlane = (nz: number) => new T.Plane(new T.Vector3(0, 0, nz), 0);
      const pNear = mkPlane(1); // 保持: z >= e1
      const pFar = mkPlane(-1); // 保持: z <= e2
      const rNear = mkPlane(1);
      const rFar = mkPlane(-1);
      const pitNear = mkPlane(-1); // 穴の壁: e2 <= z <= e1 だけ表示
      const pitFar = mkPlane(1);
      const pFloorY = new T.Plane(new T.Vector3(0, 1, 0), -FLOOR_Y);
      const setGap = (e1: number, e2: number, railsToo: boolean) => {
        pNear.constant = -e1;
        pFar.constant = e2;
        rNear.constant = railsToo ? -e1 : OFF;
        rFar.constant = railsToo ? e2 : -OFF;
        pitNear.constant = e1;
        pitFar.constant = -e2;
      };
      setGap(-OFF, -OFF * 2, false);

      // ---------- tunnel ----------
      scene.add(new T.AmbientLight(0x3a2616, 1.1));
      const tunnelGeo = new T.CylinderGeometry(R, R, LENGTH, 28, 1, true);
      tunnelGeo.rotateX(Math.PI / 2);
      const tunnelMat = new T.MeshLambertMaterial({ map: brickTex, side: T.BackSide, clippingPlanes: [pNear, pFar, pFloorY], clipIntersection: true });
      const tunnel = new T.Mesh(tunnelGeo, tunnelMat);
      tunnel.position.set(0, 0.3, Z_NEAR - LENGTH / 2);
      scene.add(tunnel);
      disposables.push(tunnelGeo, tunnelMat);

      const floorGeo = new T.PlaneGeometry(6, LENGTH);
      floorGeo.rotateX(-Math.PI / 2);
      const floorMat = new T.MeshLambertMaterial({ map: gravelTex, clippingPlanes: [pNear, pFar], clipIntersection: true });
      const floor = new T.Mesh(floorGeo, floorMat);
      floor.position.set(0, FLOOR_Y, Z_NEAR - LENGTH / 2);
      scene.add(floor);
      disposables.push(floorGeo, floorMat);

      // ---------- rails (連続した2本) と枕木(流れる) ----------
      const GAUGE = 0.62;
      const railGeo = new T.BoxGeometry(0.09, 0.12, LENGTH);
      const railMat = new T.MeshPhongMaterial({ color: 0xd8dde6, emissive: 0x3c414c, specular: 0xffffff, shininess: 140, clippingPlanes: [rNear, rFar], clipIntersection: true });
      [-GAUGE, GAUGE].forEach((x) => {
        const m = new T.Mesh(railGeo, railMat);
        m.position.set(x, FLOOR_Y + 0.17, Z_NEAR - LENGTH / 2);
        scene.add(m);
      });
      disposables.push(railGeo, railMat);

      const sleeperCount = Math.ceil(LENGTH / SLEEPER_GAP);
      const sleeperGeo = new T.BoxGeometry(2.1, 0.11, 0.3);
      const sleeperMat = new T.MeshLambertMaterial({ map: woodTex, clippingPlanes: [rNear, rFar], clipIntersection: true });
      const sleepers = new T.InstancedMesh(sleeperGeo, sleeperMat, sleeperCount);
      sleepers.frustumCulled = false;
      scene.add(sleepers);
      disposables.push(sleeperGeo, sleeperMat);
      const mtx = new T.Matrix4();

      // ---------- torches ----------
      const stickGeo = new T.CylinderGeometry(0.05, 0.07, 0.9, 6);
      const stickMat = new T.MeshLambertMaterial({ color: 0x4b2d12 });
      const flameMat = new T.SpriteMaterial({ map: flameTex, blending: T.AdditiveBlending, depthWrite: false, fog: false });
      const glowMat = new T.SpriteMaterial({ map: glowTex, blending: T.AdditiveBlending, depthWrite: false, fog: false, transparent: true });
      disposables.push(stickGeo, stickMat, flameMat, glowMat);
      type Torch = { group: THREE_NS.Group; flame: THREE_NS.Sprite; glow: THREE_NS.Sprite; side: number; phase: number; z: number };
      const torches: Torch[] = [];
      for (let i = 0; i < TORCH_COUNT; i++) {
        const side = i % 2 ? 1 : -1;
        const group = new T.Group();
        const stick = new T.Mesh(stickGeo, stickMat);
        stick.rotation.z = -side * 0.25;
        group.add(stick);
        const flame = new T.Sprite(flameMat);
        flame.position.set(-side * 0.1, 0.65, 0);
        const glow = new T.Sprite(glowMat);
        glow.position.copy(flame.position);
        group.add(glow, flame);
        group.position.set(side * (R - 0.42), 0.35, 0);
        scene.add(group);
        torches.push({ group, flame, glow, side, phase: i * 1.7, z: 0 });
      }
      const LIGHTS = 3;
      const lights: THREE_NS.PointLight[] = [];
      for (let i = 0; i < LIGHTS; i++) {
        const l = new T.PointLight(0xff8a2a, 30, 0, 2);
        scene.add(l);
        lights.push(l);
      }
      const headlight = new T.PointLight(0xffd9a0, 5, 0, 2);
      headlight.position.set(0, 0.4, 0.5);
      scene.add(headlight);

      // 火の粉(1つの Points に集約)
      const emberN = TORCH_COUNT * EMBERS;
      const emberGeo = new T.BufferGeometry();
      const emberPos = new Float32Array(emberN * 3);
      const emberLife = new Float32Array(emberN).map((_, i) => (i * 0.37) % 1);
      emberGeo.setAttribute('position', new T.BufferAttribute(emberPos, 3));
      const emberMat = new T.PointsMaterial({ map: glowTex, size: 0.18, blending: T.AdditiveBlending, depthWrite: false, transparent: true, fog: false, color: 0xffb040 });
      const embers = new T.Points(emberGeo, emberMat);
      embers.frustumCulled = false;
      scene.add(embers);
      disposables.push(emberGeo, emberMat);

      // ---------- 奈落: 穴の壁と溶岩の海 ----------
      const pitWallGeo = new T.PlaneGeometry(LENGTH * 1.5, 12);
      const pitWalls = [-1, 1].map((side) => {
        const tex = brickTex.clone();
        tex.repeat.set((LENGTH * 1.5) / 3.45, 12 / 1.72);
        tex.needsUpdate = true;
        disposables.push(tex);
        const mat = new T.MeshLambertMaterial({ map: tex, clippingPlanes: [pitNear, pitFar] });
        disposables.push(mat);
        const m = new T.Mesh(pitWallGeo, mat);
        m.geometry = pitWallGeo;
        m.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
        m.position.set(side * 2.95, FLOOR_Y - 6, Z_NEAR - LENGTH / 2);
        m.visible = false;
        scene.add(m);
        return { m, tex, side };
      });
      disposables.push(pitWallGeo);
      const lavaGeo = new T.PlaneGeometry(14, 90);
      lavaGeo.rotateX(-Math.PI / 2);
      const lavaMat = new T.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uGlow: { value: 0.5 } },
        vertexShader: 'varying vec3 vP;void main(){vP=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(vP,1.);}',
        fragmentShader: `uniform float uTime;uniform float uGlow;varying vec3 vP;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*n(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return v;}
void main(){
  vec2 p=vP.xz*.32;float t=uTime*.16;
  float a=fbm(p+vec2(t,-t*.7));
  float b=fbm(p*1.7-vec2(t*1.3,t)+a*1.6);
  vec3 col=mix(vec3(.10,.015,.0),vec3(.85,.10,.0),smoothstep(.2,.5,b));
  col=mix(col,vec3(1.,.5,.05),smoothstep(.45,.7,b));
  col=mix(col,vec3(1.,.9,.4),smoothstep(.72,.9,b));
  vec2 q=p*6.;float bub=smoothstep(.9,.96,n(q+vec2(0.,uTime*.7)))*(.5+.5*sin(uTime*5.+h(floor(q))*6.28));
  col+=vec3(1.,.6,.2)*bub;
  gl_FragColor=vec4(col*uGlow,1.);}`,
        fog: false,
      });
      const lava = new T.Mesh(lavaGeo, lavaMat);
      lava.position.set(0, LAVA_Y, -20);
      lava.visible = false;
      lava.frustumCulled = false;
      scene.add(lava);
      disposables.push(lavaGeo, lavaMat);
      const lavaLight = new T.PointLight(0xff5a10, 0, 16, 2);
      lavaLight.position.set(0, LAVA_Y + 3, 0);
      scene.add(lavaLight);
      const SPARKS = 56;
      const sparkGeo = new T.BufferGeometry();
      const sparkPos = new Float32Array(SPARKS * 3);
      const sparkSeed = new Float32Array(SPARKS).map((_, i) => ((i * 0.6180339) % 1));
      sparkGeo.setAttribute('position', new T.BufferAttribute(sparkPos, 3));
      const sparkMat = new T.PointsMaterial({ map: glowTex, size: 0.3, blending: T.AdditiveBlending, depthWrite: false, transparent: true, fog: false, color: 0xff8a30 });
      const sparks = new T.Points(sparkGeo, sparkMat);
      sparks.frustumCulled = false;
      sparks.visible = false;
      scene.add(sparks);
      disposables.push(sparkGeo, sparkMat);

      // ---------- 救済: 下からせり上がる新しいレール ----------
      const qPlane = new T.Plane(new T.Vector3(0, 0, 1), 0); // 保持: z >= zf(手前から奥へ組み上がる)
      const qRailMat = railMat.clone();
      qRailMat.clippingPlanes = [qPlane];
      qRailMat.clipIntersection = false;
      const qSleeperMat = sleeperMat.clone();
      qSleeperMat.clippingPlanes = [qPlane];
      qSleeperMat.clipIntersection = false;
      const rescueGroup = new T.Group();
      rescueGroup.visible = false;
      [-GAUGE, GAUGE].forEach((x) => {
        const m = new T.Mesh(railGeo, qRailMat);
        m.position.set(x, FLOOR_Y + 0.17, Z_NEAR - LENGTH / 2);
        rescueGroup.add(m);
      });
      const qSleepers = new T.InstancedMesh(sleeperGeo, qSleeperMat, sleeperCount);
      qSleepers.frustumCulled = false;
      rescueGroup.add(qSleepers);
      scene.add(rescueGroup);
      disposables.push(qRailMat, qSleeperMat);
      let dropC = 0;
      let dropV = 0;
      let dropFinal = 0;
      let rescued = false;

      // ---------- 財宝部屋(クリア演出): 金貨・金塊の山と宝箱 ----------
      const room = new T.Group();
      room.visible = false;
      room.scale.setScalar(1.35);
      scene.add(room);
      const small = window.innerWidth < 700;
      const COINS = small ? 200 : 380;
      const RAIN = small ? 28 : 48;
      const goldMat = new T.MeshPhongMaterial({ color: 0xffc830, emissive: 0x8a5600, specular: 0xfff2a8, shininess: 90 });
      const coinGeo = new T.CylinderGeometry(0.17, 0.17, 0.04, 12);
      const coins = new T.InstancedMesh(coinGeo, goldMat, COINS);
      const barGeo = new T.BoxGeometry(0.55, 0.2, 0.28);
      const barMat = new T.MeshPhongMaterial({ color: 0xffdc68, emissive: 0x8a5a00, specular: 0xffffff, shininess: 130 });
      const BARS = small ? 24 : 44;
      const bars = new T.InstancedMesh(barGeo, barMat, BARS);
      const moundGeo = new T.SphereGeometry(1, 18, 10);
      const moundMat = new T.MeshPhongMaterial({ color: 0xb87a10, emissive: 0x6a4000, specular: 0xffe080, shininess: 40 });
      const mound = new T.Mesh(moundGeo, moundMat);
      mound.scale.set(3.5, 2.2, 3.4);
      mound.position.set(0, FLOOR_Y - 0.1, 0);
      const rr = rnd(21);
      const dummy = new T.Object3D();
      const heapY = (x: number, z: number) => Math.max(0, 2.35 * (1 - (Math.hypot(x / 3.4, z / 3.3) ** 2)));
      for (let i = 0; i < COINS; i++) {
        const a = rr() * Math.PI * 2;
        const rad = Math.sqrt(rr()) * 0.98;
        const x = Math.cos(a) * rad * 3.4;
        const z = Math.sin(a) * rad * 3.3;
        dummy.position.set(x, FLOOR_Y + heapY(x, z) + 0.08 + rr() * 0.12, z);
        dummy.rotation.set(0.4 + rr() * 1.0, rr() * 6.28, (rr() - 0.5) * 1.4);
        dummy.scale.setScalar(0.8 + rr() * 0.6);
        dummy.updateMatrix();
        coins.setMatrixAt(i, dummy.matrix);
      }
      for (let i = 0; i < BARS; i++) {
        const a = rr() * Math.PI * 2;
        const rad = Math.sqrt(rr()) * 0.9;
        const x = Math.cos(a) * rad * 3.3;
        const z = Math.sin(a) * rad * 3.2;
        dummy.position.set(x, FLOOR_Y + heapY(x, z) + 0.12, z);
        dummy.rotation.set((rr() - 0.5) * 0.5, rr() * 6.28, (rr() - 0.5) * 0.5);
        dummy.scale.setScalar(0.9 + rr() * 0.5);
        dummy.updateMatrix();
        bars.setMatrixAt(i, dummy.matrix);
      }
      coins.frustumCulled = bars.frustumCulled = false;
      // 宝箱(赤い蓋が開いて光が差す)
      const chest = new T.Group();
      chest.position.set(0, FLOOR_Y + 1.55, 1.7);
      const chestBodyMat = new T.MeshPhongMaterial({ color: 0x6a3a14, emissive: 0x2a1204, shininess: 20 });
      const body = new T.Mesh(new T.BoxGeometry(1.7, 0.75, 1.05), chestBodyMat);
      const band = new T.Mesh(new T.BoxGeometry(1.74, 0.16, 1.09), goldMat);
      band.position.y = 0.1;
      const inner = new T.Mesh(new T.PlaneGeometry(1.5, 0.85), new T.MeshBasicMaterial({ color: 0xfff0b0, fog: false }));
      inner.rotation.x = -Math.PI / 2;
      inner.position.y = 0.38;
      const lidPivot = new T.Group();
      lidPivot.position.set(0, 0.375, -0.52);
      const lidMat = new T.MeshPhongMaterial({ color: 0xd02a1e, emissive: 0x4a0804, specular: 0xffb0a0, shininess: 60 });
      const lid = new T.Mesh(new T.BoxGeometry(1.7, 0.16, 1.1), lidMat);
      lid.position.set(0, 0.08, 0.55);
      const lidBand = new T.Mesh(new T.BoxGeometry(1.74, 0.05, 0.18), goldMat);
      lidBand.position.set(0, 0.17, 0.55);
      lidPivot.add(lid, lidBand);
      chest.add(body, band, inner, lidPivot);
      const beamMat = new T.MeshBasicMaterial({ color: 0xffe9a0, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, fog: false });
      const beam = new T.Mesh(new T.ConeGeometry(1.5, 6, 20, 1, true), beamMat);
      beam.rotation.x = Math.PI;
      beam.position.set(0, 3.4, 0);
      chest.add(beam);
      // 背景の壁と後光
      const backTex = brickTex.clone();
      backTex.repeat.set(3, 3);
      backTex.needsUpdate = true;
      const backMat = new T.MeshLambertMaterial({ map: backTex });
      const back = new T.Mesh(new T.PlaneGeometry(10, 9), backMat);
      back.position.set(0, 1.2, -4.2);
      const haloMat = new T.SpriteMaterial({ map: glowTex, color: 0xffd060, blending: T.AdditiveBlending, depthWrite: false, fog: false, transparent: true, opacity: 0 });
      const halo = new T.Sprite(haloMat);
      halo.scale.set(11, 8, 1);
      halo.position.set(0, FLOOR_Y + 3, -2.5);
      // キラキラ(2組を交互に明滅)
      const mkSparkle = (seed: number) => {
        const n = small ? 22 : 40;
        const r2 = rnd(seed);
        const pos = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          pos[i * 3] = (r2() - 0.5) * 7;
          pos[i * 3 + 1] = FLOOR_Y + 0.4 + r2() * 4.6;
          pos[i * 3 + 2] = (r2() - 0.5) * 6;
        }
        const g = new T.BufferGeometry();
        g.setAttribute('position', new T.BufferAttribute(pos, 3));
        const m = new T.PointsMaterial({ map: glowTex, size: 0.42, color: 0xfff2b0, blending: T.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
        disposables.push(g, m);
        const pts = new T.Points(g, m);
        pts.frustumCulled = false;
        return { pts, m };
      };
      const spA = mkSparkle(31);
      const spB = mkSparkle(77);
      // 舞い上がる金貨
      const rain = new T.InstancedMesh(coinGeo, goldMat, RAIN);
      rain.frustumCulled = false;
      const rp = Array.from({ length: RAIN }, (_, i) => ({ x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, spin: 0, delay: (i / RAIN) * 1.8 }));
      room.add(mound, coins, bars, chest, back, halo, spA.pts, spB.pts, rain);
      disposables.push(coinGeo, goldMat, barGeo, barMat, moundGeo, moundMat, chestBodyMat, lidMat, beamMat, backTex, backMat, haloMat);
      const launch = (c: (typeof rp)[number]) => {
        c.x = (Math.random() - 0.5) * 1.2;
        c.y = FLOOR_Y + 2.0;
        c.z = 1.7 + (Math.random() - 0.5) * 0.8;
        c.vx = (Math.random() - 0.5) * 2.6;
        c.vy = 5 + Math.random() * 4.5;
        c.vz = (Math.random() - 0.2) * 1.8;
        c.spin = 4 + Math.random() * 8;
      };
      const roomState = { open: 0, rain: false };

      // ---------- resize / loop ----------
      let baseFov = 62;
      let fovX = 0;
      const resize = () => {
        const w = el.clientWidth || 1;
        const h = el.clientHeight || 1;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        baseFov = w / h < 1 ? 74 : 62;
        camera.fov = baseFov + fovX;
        camera.updateProjectionMatrix();
      };
      const ro = new ResizeObserver(resize);
      ro.observe(el);
      resize();

      let dist = 0;
      let speed = 0;
      let shake = 0;
      let last = performance.now();
      let time = 0;
      let raf = 0;
      const tmp = new T.Vector3();

      // ---- 不正解(fall)/フェイント(feint)の演出状態 ----
      let ev: CaveEvent = 'none';
      let evT = 0;
      let stage = 0;
      let stageT = 0;
      let edgeW = 0;
      let distStart = 0;
      let omenS = OMEN_S;
      const stageT0 = (dr: number) => Math.sqrt((2 * dr) / GRAVITY); // 落下量から経過時間を逆算
      let wasRescue = false;
      let drop = 0;
      let dropHold = 0;
      let pitchX = 0;
      let evShake = 0;
      let glow = 0;
      let flashV = 0;
      let omenK = 0;
      const ANG0 = Math.atan(0.55 / 14);
      const startEvent = () => {
        evT = stage = stageT = 0;
        drop = dropHold = pitchX = fovX = evShake = glow = flashV = omenK = 0;
        setGap(-OFF, -OFF * 2, false);
        const on = ev === 'fall' || ev === 'feint' || ev === 'rescue';
        lava.visible = sparks.visible = on;
        pitWalls.forEach((w) => (w.m.visible = on));
        (scene.fog as THREE_NS.Fog).near = 5;
        (scene.fog as THREE_NS.Fog).far = 34;
        lavaLight.intensity = 0;
        lavaLight.color.set(0xff5a10);
        room.visible = ev === 'clear';
        lidPivot.rotation.x = 0;
        beamMat.opacity = 0;
        haloMat.opacity = 0;
        roomState.open = 0;
        roomState.rain = false;
        rp.forEach((c) => (c.y = -99));
        distStart = dist;
        omenS = control.current.omen ?? OMEN_S; // 予兆の長さは毎回ばらつかせる
        rescueGroup.visible = false;
        rescued = false;
        dropV = 0;
        camera.fov = baseFov;
        camera.updateProjectionMatrix();
        if (glowEl.current) glowEl.current.style.opacity = '0';
        if (flashEl.current) {
          // 救済演出の後はオレンジのフラッシュからゆっくり戻す(場面転換を隠す)
          flashEl.current.style.transition = ev === 'none' && wasRescue ? 'opacity .55s' : 'none';
          flashEl.current.style.opacity = '0';
        }
        wasRescue = ev === 'rescue';
      };

      const frame = () => {
        raf = requestAnimationFrame(frame);
        const now = performance.now();
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        const c = control.current;
        if (c.paused) return;
        time += dt;
        if (c.event !== ev) {
          ev = c.event;
          startEvent();
        }

        let override: number | null = null;
        if (ev === 'clear') {
          evT += dt;
          const zRoom = ROOM_START + (dist - distStart);
          if (stage === 0) {
            const gapZ = ROOM_Z - zRoom; // 残り距離
            override = Math.max(0, Math.min(15, gapZ * 1.8));
            if ((gapZ < 0.4 && speed < 1) || evT > 6) {
              stage = 1;
              stageT = 0;
              cueRef.current('arrive');
            }
          } else {
            stageT += dt;
            override = 0;
            roomState.open = smooth(stageT / 0.9);
            roomState.rain = stageT > 0.25;
            pitchX = -0.07 * smooth(stageT / 1.2);
            fovX = 5 * smooth(stageT / 1.0);
          }
          room.position.z = stage === 0 ? zRoom : ROOM_Z;
          lidPivot.rotation.x = -1.95 * roomState.open;
          beamMat.opacity = 0.32 * roomState.open;
          haloMat.opacity = 0.9 * roomState.open + (0.1 * Math.sin(time * 5) * roomState.open);
          lavaLight.color.set(0xffc040);
          lavaLight.position.set(0, FLOOR_Y + 2.4, room.position.z + 2.4);
          lavaLight.intensity = (60 + 60 * roomState.open) * (0.9 + 0.1 * Math.sin(time * 9));
          const fogC = scene.fog as THREE_NS.Fog;
          fogC.near = 8;
          fogC.far = 70;
          spA.m.opacity = 0.5 + 0.5 * Math.sin(time * 7);
          spB.m.opacity = 0.5 + 0.5 * Math.cos(time * 7);
          if (roomState.rain) {
            for (let i = 0; i < RAIN; i++) {
              const c = rp[i];
              if (c.delay > 0) {
                c.delay -= dt;
                continue;
              }
              if (c.y < FLOOR_Y + 0.4 || c.y === -99) launch(c);
              c.vy -= 9 * dt;
              c.x += c.vx * dt;
              c.y += c.vy * dt;
              c.z += c.vz * dt;
              dummy.position.set(c.x, c.y, c.z);
              dummy.rotation.set(time * c.spin, time * c.spin * 0.7, 0);
              dummy.scale.setScalar(1.3);
              dummy.updateMatrix();
              rain.setMatrixAt(i, dummy.matrix);
            }
            rain.instanceMatrix.needsUpdate = true;
          }
        } else if (ev !== 'none') {
          evT += dt;
          const k = Math.min(1, evT / omenS);
          omenK = smooth(k);
          const fallish = ev === 'fall' || ev === 'rescue';
          const eEnd = fallish ? -9 : -6;
          if (evT < omenS) edgeW = -38 + (eEnd + 38) * (1 - (1 - k) * (1 - k)) - dist; // 崩落が手前へ迫る
          const e1 = edgeW + dist;
          const e2 = fallish ? -OFF * 2 : e1 - FEINT_GAP;
          if (fallish) {
            setGap(e1, e2, true);
            if (stage === 0) {
              override = evT < omenS ? 7 : 8.5;
              glow = 0.12 + 0.2 * omenK;
              if (e1 >= CAM_Z - 0.25 || evT > 3.2) {
                stage = 1;
                cueRef.current('fall'); // 崖を越えて落下開始
              }
            } else if (stage === 1) {
              stageT += dt;
              override = 2.5;
              drop = 0.5 * GRAVITY * stageT * stageT;
              pitchX = 1.25 * smooth(stageT / 1.1);
              fovX = 16 * smooth(stageT / 1.2);
              evShake = 0.12 + 0.25 * Math.min(1, stageT / 1.2);
              glow = Math.min(1, 0.3 + stageT * 0.7);
              if (ev === 'rescue' && drop >= CATCH_DROP) {
                // 溶岩の手前で下から新しいレールがせり上がり、ガクンと受け止める
                stage = 3;
                stageT = 0;
                dropC = drop;
                dropV = GRAVITY * stageT0(drop);
                dropFinal = drop + 0.6;
                rescued = true;
                cueRef.current('rescued');
              } else if (ev === 'fall' && 0.05 - drop <= LAVA_Y + 1.4) {
                stage = 2;
                stageT = 0;
                dropHold = drop;
                cueRef.current('impact'); // 溶岩に突入
              }
            } else if (stage === 3) {
              // 救済: ばねで受け止める + レールの組み上がり + 水平に戻る
              stageT += dt;
              const k2 = Math.min(1, stageT / 0.8);
              const rise = 1 - (1 - k2) * (1 - k2) * (1 - k2);
              rescueGroup.visible = true;
              rescueGroup.position.y = 0.05 - dropFinal - 0.05 + (1 - rise) * -6.5;
              qPlane.constant = -(CAM_Z - (2 + stageT * 45));
              const acc = 140 * (dropFinal - drop) - 15 * dropV;
              dropV += acc * dt;
              drop += dropV * dt;
              pitchX -= pitchX * Math.min(1, dt * 3.2);
              fovX -= fovX * Math.min(1, dt * 2.5);
              evShake = Math.max(evShake - dt * 0.35, 0.18) + (stageT < 0.08 ? 0.4 : 0);
              glow -= (glow - 0.6) * Math.min(1, dt * 2);
              override = 2.5 + Math.min(1, stageT / 0.9) * 8;
              if (stageT > 1.9) {
                stage = 4;
                stageT = 0;
              }
            } else if (stage === 4) {
              // 場面転換: オレンジのフラッシュで隠してから通常のトンネルへ
              stageT += dt;
              override = 10;
              flashV = Math.min(1, stageT / 0.3);
              if (stageT > 0.35) {
                stage = 5;
                cueRef.current('rescueEnd');
              }
            } else if (stage === 5) {
              override = 10;
              flashV = 1;
            } else {
              stageT += dt;
              override = 0;
              drop = dropHold + stageT * 1.5;
              evShake = 0.3 * Math.max(0, 1 - stageT * 2);
              glow = 1.1;
              flashV = stageT < 0.28 ? stageT / 0.28 : Math.max(0.45, 1 - (stageT - 0.28) * 0.8);
            }
          } else {
            // 橋: 落下と同じ予兆(レールが途切れる)から始まり、崖の手前で橋が組み上がって渡り切る
            setGap(e1, e2, stage < 2);
            if (stage === 0) {
              override = evT < omenS ? 7 : 8.5;
              glow = 0.12 + 0.2 * omenK;
              if (e1 >= CAM_Z - 3.2 || evT > 3.2) {
                stage = 1;
                stageT = 0;
                rescueGroup.visible = true;
                rescueGroup.position.y = 0;
                cueRef.current('rescued'); // 橋が現れた = 正解の確定
              }
            } else if (stage === 1) {
              stageT += dt;
              qPlane.constant = -(CAM_Z - (2 + stageT * 45));
              override = 6;
              glow = Math.min(0.8, 0.32 + stageT);
              pitchX = 0.3 * smooth(stageT / 0.6);
              fovX = 6 * smooth(stageT / 0.6);
              evShake = 0.25;
              drop = 0.08 * Math.abs(Math.sin(stageT * 4));
              if (e2 >= CAM_Z) {
                stage = 2;
                stageT = 0;
                rescueGroup.visible = false; // 以降は本物のレールに切り替え(見た目は同じ)
              }
            } else {
              stageT += dt;
              override = 6;
              setGap(-OFF, -OFF * 2, false);
              const r = Math.min(1, dt * 4);
              pitchX -= pitchX * r;
              fovX -= fovX * r;
              evShake -= evShake * r;
              drop -= drop * r;
              glow -= glow * Math.min(1, dt * 3);
              if (stage === 2 && stageT > 0.3) {
                stage = 3;
                cueRef.current('rescueEnd');
              }
            }
          }
          const fog = scene.fog as THREE_NS.Fog; // 先が暗くなる
          fog.near = 5 - 2 * omenK;
          fog.far = 34 - 16 * omenK;
          lavaMat.uniforms.uTime.value = time;
          lavaMat.uniforms.uGlow.value = 0.35 + glow * 1.2;
          lavaLight.intensity = glow * 150;
          if (glowEl.current) glowEl.current.style.opacity = String(Math.min(1, glow * 0.95));
          if (flashEl.current) flashEl.current.style.opacity = String(flashV);
          pitWalls.forEach((w) => (w.tex.offset.x = (w.side < 0 ? 1 : -1) * (dist / 3.45)));
          for (let i = 0; i < SPARKS; i++) {
            const life = (sparkSeed[i] + time * (0.25 + (i % 5) * 0.07)) % 1;
            sparkPos[i * 3] = Math.sin(i * 12.99) * 3.2;
            sparkPos[i * 3 + 1] = LAVA_Y + life * 6;
            sparkPos[i * 3 + 2] = -1 - ((i * 37) % 15) + Math.sin(life * 6 + i) * 0.3;
          }
          sparkGeo.attributes.position.needsUpdate = true;
        }

        const target = override ?? (reduce ? 0 : SPEED[c.mode]);
        speed += (target - speed) * Math.min(1, dt * (target > speed ? 3 : 6));
        dist += speed * dt;
        const shakeTarget = reduce ? 0 : c.suspense ? 1 : c.mode === 'fast' ? 0.55 : c.mode === 'run' ? 0.3 : 0;
        shake += (shakeTarget - shake) * Math.min(1, dt * 5);

        // 壁・床のテクスチャと枕木・松明を手前へ流す
        brickTex.offset.y = (-dist * brickTex.repeat.y) / LENGTH;
        gravelTex.offset.y = (dist * gravelTex.repeat.y) / LENGTH;
        for (let i = 0; i < sleeperCount; i++) {
          const z = Z_NEAR - LENGTH + ((dist + i * SLEEPER_GAP) % LENGTH);
          mtx.makeTranslation(0, FLOOR_Y + 0.06, z);
          sleepers.setMatrixAt(i, mtx);
        }
        sleepers.instanceMatrix.needsUpdate = true;
        if (rescueGroup.visible) {
          for (let i = 0; i < sleeperCount; i++) {
            const z = Z_NEAR - LENGTH + ((dist + i * SLEEPER_GAP) % LENGTH);
            mtx.makeTranslation(0, FLOOR_Y + 0.06, z);
            qSleepers.setMatrixAt(i, mtx);
          }
          qSleepers.instanceMatrix.needsUpdate = true;
        }

        torches.forEach((t, i) => {
          t.z = Z_NEAR - LENGTH + ((dist + i * TORCH_GAP + 4) % LENGTH);
          t.group.position.z = t.z;
          const f = 0.85 + 0.15 * Math.sin(time * 11 + t.phase) + 0.1 * Math.sin(time * 23 + t.phase * 2.1);
          t.flame.scale.set(0.8 * f, 1.3 * (0.9 + 0.2 * f), 1);
          t.glow.scale.setScalar(2.6 * f);
        });
        // 手前から3本の松明にライトを割り当てる(ちらつき付き)
        const ahead = torches.filter((t) => t.z < -0.5).sort((a, b) => b.z - a.z);
        lights.forEach((l, i) => {
          const t = ahead[i];
          if (!t) return l.position.set(0, -50, 0);
          t.flame.getWorldPosition(tmp);
          l.position.copy(tmp).setX(tmp.x - t.side * 0.5);
          const f = 0.78 + 0.22 * Math.sin(time * 13 + t.phase) + 0.12 * Math.sin(time * 29 + t.phase * 1.3);
          l.intensity = 34 * f * (1 - 0.5 * omenK);
        });
        // 火の粉
        for (let i = 0; i < torches.length; i++) {
          const t = torches[i];
          for (let k = 0; k < EMBERS; k++) {
            const idx = i * EMBERS + k;
            emberLife[idx] = (emberLife[idx] + dt * (0.35 + k * 0.08)) % 1;
            const life = emberLife[idx];
            emberPos[idx * 3] = t.group.position.x - t.side * 0.1 + Math.sin(life * 7 + k * 2 + t.phase) * 0.18;
            emberPos[idx * 3 + 1] = 0.35 + 0.8 + life * 1.1;
            emberPos[idx * 3 + 2] = t.z + Math.cos(life * 5 + k) * 0.1;
          }
        }
        emberGeo.attributes.position.needsUpdate = true;

        // カメラ(前進中の揺れ。溜め中は強く)
        const amp = shake * (c.suspense ? 0.1 : 0.045) + (reduce ? 0 : evShake * 0.3);
        const sx = Math.sin(time * (c.suspense ? 34 : 17)) * amp * 0.6;
        const sy = Math.sin(time * (c.suspense ? 41 : 21) + 1) * amp;
        const camY = 0.05 + sy - drop;
        camera.position.set(sx, camY, CAM_Z);
        headlight.position.y = camY + 0.35;
        const pitch = ANG0 + pitchX;
        camera.lookAt(sx * 0.3, camY - Math.sin(pitch) * 14, CAM_Z - Math.cos(pitch) * 14);
        if (Math.abs(camera.fov - (baseFov + fovX)) > 0.01) {
          camera.fov = baseFov + fovX;
          camera.updateProjectionMatrix();
        }
        camera.rotation.z = Math.sin(time * 15) * shake * (c.suspense ? 0.025 : 0.006);

        renderer.render(scene, camera);
      };
      raf = requestAnimationFrame(frame);

      cleanup = () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
        disposables.forEach((d) => d.dispose());
        renderer.domElement.remove();
      };
    })();

    return () => {
      disposed = true;
      cleanup();
    };
  }, [control, onFail]);

  return (
    <div className="cave cave3d" ref={host} aria-hidden>
      <div className="lava-glow" ref={glowEl} />
      <div className="lava-flash" ref={flashEl} />
    </div>
  );
}

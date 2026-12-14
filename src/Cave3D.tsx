import { useEffect, useRef } from 'react';
import type * as THREE_NS from 'three';

export type RunMode = 'stop' | 'run' | 'fast';
export type CaveControl = { mode: RunMode; suspense: boolean; paused: boolean };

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

export const hasWebGL = () => {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
};

/** 3D の洞窟トンネル。three.js は動的 import(読み込み前/失敗時は onFail で CSS 背景へ) */
export function Cave3D({ control, onFail }: { control: React.MutableRefObject<CaveControl>; onFail: () => void }) {
  const host = useRef<HTMLDivElement>(null);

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
      el.appendChild(renderer.domElement);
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

      // ---------- tunnel ----------
      scene.add(new T.AmbientLight(0x3a2616, 1.1));
      const tunnelGeo = new T.CylinderGeometry(R, R, LENGTH, 28, 1, true);
      tunnelGeo.rotateX(Math.PI / 2);
      const tunnelMat = new T.MeshLambertMaterial({ map: brickTex, side: T.BackSide });
      const tunnel = new T.Mesh(tunnelGeo, tunnelMat);
      tunnel.position.set(0, 0.3, Z_NEAR - LENGTH / 2);
      scene.add(tunnel);
      disposables.push(tunnelGeo, tunnelMat);

      const floorGeo = new T.PlaneGeometry(6, LENGTH);
      floorGeo.rotateX(-Math.PI / 2);
      const floorMat = new T.MeshLambertMaterial({ map: gravelTex });
      const floor = new T.Mesh(floorGeo, floorMat);
      floor.position.set(0, FLOOR_Y, Z_NEAR - LENGTH / 2);
      scene.add(floor);
      disposables.push(floorGeo, floorMat);

      // ---------- rails (連続した2本) と枕木(流れる) ----------
      const GAUGE = 0.62;
      const railGeo = new T.BoxGeometry(0.09, 0.12, LENGTH);
      const railMat = new T.MeshPhongMaterial({ color: 0xd8dde6, emissive: 0x3c414c, specular: 0xffffff, shininess: 140 });
      [-GAUGE, GAUGE].forEach((x) => {
        const m = new T.Mesh(railGeo, railMat);
        m.position.set(x, FLOOR_Y + 0.17, Z_NEAR - LENGTH / 2);
        scene.add(m);
      });
      disposables.push(railGeo, railMat);

      const sleeperCount = Math.ceil(LENGTH / SLEEPER_GAP);
      const sleeperGeo = new T.BoxGeometry(2.1, 0.11, 0.3);
      const sleeperMat = new T.MeshLambertMaterial({ map: woodTex });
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

      // ---------- resize / loop ----------
      const resize = () => {
        const w = el.clientWidth || 1;
        const h = el.clientHeight || 1;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.fov = w / h < 1 ? 74 : 62;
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

      const frame = () => {
        raf = requestAnimationFrame(frame);
        const now = performance.now();
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        const c = control.current;
        if (c.paused) return;
        time += dt;

        const target = reduce ? 0 : SPEED[c.mode];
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
          l.intensity = 34 * f;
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
        const amp = shake * (c.suspense ? 0.1 : 0.045);
        const sx = Math.sin(time * (c.suspense ? 34 : 17)) * amp * 0.6;
        const sy = Math.sin(time * (c.suspense ? 41 : 21) + 1) * amp;
        camera.position.set(sx, 0.05 + sy, Z_NEAR - 1);
        camera.lookAt(sx * 0.3, -0.5, -12);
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

  return <div className="cave cave3d" ref={host} aria-hidden />;
}

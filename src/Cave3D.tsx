import { memo, useEffect, useRef } from 'react';
import type * as THREE_NS from 'three';

export type RunMode = 'stop' | 'run' | 'fast';
export type CaveEvent = 'none' | 'fall' | 'feint' | 'clear' | 'rescue';
export type CaveControl = { mode: RunMode; suspense: boolean; paused: boolean; event: CaveEvent; scenery: number; omen?: number };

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
export const Cave3D = memo(function Cave3D({ control, onFail, onCue }: { control: React.MutableRefObject<CaveControl>; onFail: () => void; onCue: (cue: 'fall' | 'impact' | 'arrive' | 'rescued' | 'rescueEnd') => void }) {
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
      const mobile = window.innerWidth < 700;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.2 : 1.5));
      el.insertBefore(renderer.domElement, el.firstChild);
      renderer.localClippingEnabled = true;
      renderer.domElement.className = 'cave3d-canvas';

      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const scene = new T.Scene();
      const FOG = 0x101d29;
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
              const l = 25 + r() * 18;
              g.fillStyle = `hsl(${28 + r() * 10},${28 + r() * 14}%,${l}%)`;
              g.fillRect(ox + 4, y * bh + 4, bw - 8, bh - 8);
              // Uneven mineral seams catch the moving lantern light.
              g.strokeStyle = 'rgba(20,17,15,.42)';
              g.lineWidth = 1 + r() * 2;
              g.beginPath();
              const seamX = ox + 12 + r() * (bw - 24);
              g.moveTo(seamX, y * bh + 7);
              g.lineTo(seamX + 8 - r() * 16, y * bh + bh * 0.48);
              g.lineTo(seamX + 10 - r() * 20, y * bh + bh - 9);
              g.stroke();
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
      scene.add(new T.AmbientLight(0x52483f, 0.8));
      // A cool fill recedes into the fog while the existing moving torches warm the foreground.
      const caveFill = new T.HemisphereLight(0x6a93a8, 0x27160e, 0.65);
      scene.add(caveFill);
      const tunnelGeo = new T.CylinderGeometry(R, R, LENGTH, 28, 1, true);
      tunnelGeo.rotateX(Math.PI / 2);
      const tunnelMat = new T.MeshPhongMaterial({ map: brickTex, color: 0xc0b9ad, specular: 0x454c4e, shininess: 12, side: T.BackSide, clippingPlanes: [pNear, pFar, pFloorY], clipIntersection: true });
      const tunnel = new T.Mesh(tunnelGeo, tunnelMat);
      tunnel.position.set(0, 0.3, Z_NEAR - LENGTH / 2);
      // The original tunnel is retained for its resources but no longer encloses the scenery.
      tunnel.visible = false;
      scene.add(tunnel);
      disposables.push(tunnelGeo, tunnelMat);

      const floorGeo = new T.PlaneGeometry(6, LENGTH);
      floorGeo.rotateX(-Math.PI / 2);
      const floorMat = new T.MeshLambertMaterial({ map: gravelTex, clippingPlanes: [pNear, pFar], clipIntersection: true });
      const floor = new T.Mesh(floorGeo, floorMat);
      floor.position.set(0, FLOOR_Y, Z_NEAR - LENGTH / 2);
      scene.add(floor);
      disposables.push(floorGeo, floorMat);

      // Repeating scenery modules move with exactly the same distance as the sleepers.
      // Shared low-poly geometry and materials keep the five worlds inexpensive on phones.
      const worlds = Array.from({ length: 5 }, () => new T.Group());
      worlds.forEach((world) => scene.add(world));
      const palettes = [0xa9dcea, 0x282a32, 0x123750, 0xe89b70, 0x30140f];
      const fogFar = [55, 37, 45, 60, 50];
      const material = (color: number, emissive = 0x000000) => {
        const m = new T.MeshLambertMaterial({ color, emissive });
        disposables.push(m);
        return m;
      };
      const mats = {
        trunk: material(0x60472e), leaf: material(0x467a35), leaf2: material(0x83a84f), grass: material(0x68984d),
        rock: material(0x55535a), rock2: material(0x777079), crystal: material(0x49d6f5, 0x1683a6),
        water: material(0x176884, 0x06364c), canyon: material(0xad6043), canyon2: material(0xd68d5c),
        stone: material(0x8b9180), moss: material(0x527043), light: material(0xffe5a2, 0x8f6025),
      };
      // Small repeating procedural maps give natural surfaces detail without image assets.
      const surface = (base: string, seed: number, kind: 'rock' | 'bark' | 'leaf' | 'ground' | 'strata') => canvasTex(256, 256, (g) => {
        const r = rnd(seed);
        g.fillStyle = base; g.fillRect(0, 0, 256, 256);
        for (let i = 0; i < (kind === 'rock' ? 6500 : 1800); i++) {
          const x = r() * 256, y = r() * 256;
          g.fillStyle = r() > .5 ? `rgba(255,235,190,${r() * .12})` : `rgba(10,9,6,${r() * .18})`;
          const w = kind === 'strata' ? 8 + r() * 45 : kind === 'rock' ? .4 + r() * 2.4 : 1 + r() * 7;
          const h = kind === 'bark' ? 4 + r() * 25 : 1 + r() * 5;
          g.fillRect(x, y, w, h);
        }
        if (kind === 'strata') for (let i = 0; i < 26; i++) {
          const y = i * 10 + r() * 5;
          g.strokeStyle = i % 3 ? 'rgba(68,31,22,.20)' : 'rgba(255,201,156,.19)';
          g.lineWidth = 1 + r() * 4; g.beginPath(); g.moveTo(0, y);
          g.bezierCurveTo(70, y - 3 + r() * 6, 170, y - 4 + r() * 8, 256, y + r() * 3); g.stroke();
        }
        if (kind === 'rock' || kind === 'bark') for (let i = 0; i < 36; i++) {
          let x = r() * 256, y = r() * 256;
          g.strokeStyle = 'rgba(16,12,10,.28)'; g.lineWidth = .35 + r() * .7; g.beginPath(); g.moveTo(x, y);
          for (let j = 0; j < 5; j++) { x += (r() - .5) * (kind === 'bark' ? 5 : 18); y += 5 + r() * 12; g.lineTo(x, y); }
          g.stroke();
        }
      });
      mats.trunk.map = surface('#795a3a', 121, 'bark');
      mats.leaf.map = mats.leaf2.map = surface('#85a86b', 122, 'leaf');
      mats.rock.map = mats.rock2.map = surface('#a59c91', 123, 'rock');
      mats.rock.bumpMap = mats.rock2.bumpMap = mats.rock.map;
      mats.rock.bumpScale = mats.rock2.bumpScale = .12;
      mats.trunk.bumpMap = mats.trunk.map; mats.trunk.bumpScale = .08;
      mats.canyon.map = mats.canyon2.map = surface('#c69a7b', 124, 'strata');
      const forestGround = material(0x779b58);
      forestGround.map = surface('#8b9e65', 125, 'ground');
      forestGround.map.repeat.set(6, 14);
      const darkRock = material(0x3c2923, 0x1a0702);
      darkRock.map = surface('#7a5140', 126, 'rock');
      darkRock.bumpMap = darkRock.map; darkRock.bumpScale = .14;
      const lavaFlow = new T.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uDistance: { value: 0 }, uVertical: { value: 0 } },
        vertexShader: 'uniform float uTime; uniform float uVertical; varying vec2 vUv; void main(){vUv=uv; vec3 p=position; if(uVertical>.5){float k=1.0-uv.y; p.x*=1.0+0.12*sin(uv.y*10.0+uTime*2.0); p.z*=1.0+0.10*sin(uv.y*8.0-uTime*1.7);p.x+=k*0.10*sin(uv.y*8.0+uTime*1.4);} gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}',
        fragmentShader: `uniform float uTime; uniform float uDistance; uniform float uVertical; varying vec2 vUv;
          float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
          float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.)),f.x),f.y);}
          float fbm(vec2 p){return .52*n(p)+.26*n(p*2.03)+.14*n(p*4.1)${mobile ? '' : '+.08*n(p*8.2)'};}
          void main(){
            vec2 p=vUv*(uVertical>.5 ? vec2(8.,4.) : vec2(7.,12.));
            p.y+=uVertical>.5 ? uTime*1.1 : -uDistance*.20+uTime*.12;
            float warp=fbm(p*.7+vec2(uTime*.07,0.));
            vec2 q=p+vec2(warp*1.7,fbm(p*.5+4.)*1.2);
            float detail=fbm(q*1.35+vec2(0.,uTime*.09));
            float flow=fbm(q*.7+vec2(8.,3.));
            if(uVertical>.5){
              float streak=fbm(vec2(q.x*2.6,q.y*.23));
              detail=mix(detail,streak,.55);
            }
            float heat=clamp(detail*.75+flow*.35,0.,1.);
            vec3 c=mix(vec3(.09,.009,.004),vec3(.38,.025,.004),smoothstep(.18,.38,heat));
            c=mix(c,vec3(.78,.07,.004),smoothstep(.34,.50,heat));
            c=mix(c,vec3(1.,.25,.012),smoothstep(.46,.61,heat));
            c=mix(c,vec3(1.,.53,.06),smoothstep(.58,.72,heat));
            c=mix(c,vec3(1.,.91,.53),smoothstep(.82,.94,heat));
            if(uVertical<.5){float crust=smoothstep(.53,.72,fbm(q*3.8+11.))*(1.-smoothstep(.40,.62,heat));c=mix(c,vec3(.055,.018,.013),crust*.7);}
            gl_FragColor=vec4(c,1.);}`,
        side: T.DoubleSide,
      });
      const waterFlow = new T.ShaderMaterial({ uniforms: { uTime: { value: 0 } },
        vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader: `uniform float uTime; varying vec2 vUv; void main(){vec2 p=vUv*vec2(25.,35.); float w=sin(p.x+sin(p.y*.8+uTime)*1.2+uTime)*sin(p.y*1.4-uTime*.7); float fine=sin(p.x*3.7+p.y*2.1+uTime*2.)*sin(p.y*4.3-uTime); float glint=pow(max(0.,w*.7+fine*.3),5.);gl_FragColor=vec4(mix(vec3(.01,.16,.22),vec3(.06,.42,.47),w*.22+.35)+glint*vec3(.25,.45,.42),1.);}` });
      disposables.push(lavaFlow, waterFlow);
      const waterfallFlow = lavaFlow.clone(); waterfallFlow.uniforms.uVertical.value = 1; disposables.push(waterfallFlow);
      const sky = (top: string, bottom: string, clouds: boolean) => canvasTex(512, 256, (g) => {
        const gradient = g.createLinearGradient(0, 0, 0, 256); gradient.addColorStop(0, top); gradient.addColorStop(1, bottom); g.fillStyle = gradient; g.fillRect(0, 0, 512, 256);
        if (clouds) { const r = rnd(615); for (let cluster = 0; cluster < 12; cluster++) {
          const x = r()*512, y = 40+r()*135;
          for (let i = 0; i < 22; i++) { g.fillStyle = `rgba(255,248,230,${.012 + r()*.025})`; g.beginPath(); g.ellipse(x+(r()-.5)*100, y+(r()-.5)*16, 5+r()*24, 1+r()*4, (r()-.5)*.15, 0, 7); g.fill(); }
        } }
      });
      const skies = [sky('#539fc9', '#e2f3d4', true), null, null, sky('#823e5b', '#ffca86', true), null];
      const box = new T.BoxGeometry(1, 1, 1);
      const cone = new T.ConeGeometry(1, 1, 6);
      // A shared, irregular rounded rock breaks the repeated faceted silhouette.
      const rock = new T.IcosahedronGeometry(1, 2);
      const positions = rock.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        const rough = 1 + .13 * Math.sin(x * 7 + y * 4) * Math.sin(z * 8 - y * 3) + .07 * Math.sin(x * 15 + z * 12);
        positions.setXYZ(i, x * rough, y * rough, z * rough);
      }
      rock.computeVertexNormals();
      const canopy = new T.IcosahedronGeometry(1, 1);
      const treeBranch = new T.CylinderGeometry(.055, .15, 1, 6);
      const treeTrunk = new T.CylinderGeometry(.22, .43, 1, 8);
      const disc = new T.CircleGeometry(1, 12);
      const waterfallGeo = new T.CylinderGeometry(.38, .55, 1, 10, 12, true);
      const crystalGeo = new T.LatheGeometry([new T.Vector2(0, -.5), new T.Vector2(.42, -.5), new T.Vector2(.42, .22), new T.Vector2(0, .5)], 6);
      const crystalPositions = crystalGeo.getAttribute('position');
      const crystalColors: number[] = [];
      for (let i = 0; i < crystalPositions.count; i++) {
        const a = Math.atan2(crystalPositions.getZ(i), crystalPositions.getX(i));
        const color = new T.Color().setHSL(.53 + .025 * Math.sin(a), .78, .50 + .14 * Math.cos(a + 1));
        crystalColors.push(color.r, color.g, color.b);
      }
      crystalGeo.setAttribute('color', new T.Float32BufferAttribute(crystalColors, 3));
      const prismMat = new T.MeshLambertMaterial({ vertexColors: true, emissive: 0x075b76 });
      disposables.push(crystalGeo, prismMat);
      const splashRing = new T.RingGeometry(.65, .74, 24);
      const beamGeo = new T.BufferGeometry();
      beamGeo.setAttribute('position', new T.Float32BufferAttribute([-.15, 1, 0, .15, 1, 0, -1, 0, 0, .15, 1, 0, 1, 0, 0, -1, 0, 0], 3));
      const beamLightMat = new T.MeshBasicMaterial({ color: 0xfff6bd, transparent: true, opacity: .075, depthWrite: false, side: T.DoubleSide });
      disposables.push(beamGeo, beamLightMat);
      disposables.push(canopy, treeBranch, treeTrunk, disc, waterfallGeo, splashRing);
      const shadowMat = new T.MeshBasicMaterial({ color: 0x172e16, transparent: true, opacity: .25, depthWrite: false });
      const sunspotMat = new T.MeshBasicMaterial({ color: 0xf4e8a0, transparent: true, opacity: .17, depthWrite: false });
      const splashMat = new T.MeshBasicMaterial({ color: 0xffa43d, transparent: true, opacity: .65, depthWrite: false, side: T.DoubleSide });
      disposables.push(shadowMat, sunspotMat, splashMat);
      const forestFloorMat = forestGround.clone();
      forestFloorMat.clippingPlanes = [pNear, pFar]; forestFloorMat.clipIntersection = true;
      const forestFloorGeo = new T.PlaneGeometry(58, LENGTH + 14); forestFloorGeo.rotateX(-Math.PI / 2);
      const forestFloor = new T.Mesh(forestFloorGeo, forestFloorMat);
      forestFloor.position.set(0, FLOOR_Y - .055, Z_NEAR - LENGTH / 2 + 2);
      worlds[0].add(forestFloor);
      disposables.push(forestFloorGeo, forestFloorMat);
      // Crossed foliage cards retain fine silhouettes while sharing a single draw per module.
      const leavesTex = canvasTex(256, 256, (g) => {
        const r = rnd(483); g.clearRect(0, 0, 256, 256);
        g.strokeStyle = '#30482b'; g.lineWidth = 3;
        for (let b = 0; b < 8; b++) {
          const x = 40 + r() * 175, y = 115 + r() * 90;
          g.beginPath(); g.moveTo(128, 245); g.quadraticCurveTo((x+128)/2, y + 35, x, y - 45); g.stroke();
          for (let n = 0; n < 22; n++) {
            const px = x + (r() - .5) * 90, py = y - 35 + (r() - .5) * 105;
            const light = 24 + r() * 35; g.fillStyle = `hsl(${83 + r()*55},${40+r()*22}%,${light}%)`;
            g.beginPath(); g.ellipse(px, py, 4 + r()*8, 2 + r()*4, r()*3.14, 0, 7); g.fill();
          }
        }
      });
      leavesTex.wrapS = leavesTex.wrapT = T.ClampToEdgeWrapping;
      const leafCard = new T.MeshLambertMaterial({ map: leavesTex, alphaTest: .35, side: T.DoubleSide, color: 0xc8e6a3 });
      const leafShade = new T.MeshLambertMaterial({ map: leavesTex, alphaTest: .35, side: T.DoubleSide, color: 0x7cb9a0 });
      // Tree crowns have their own irregular leaf texture, without the shrub's stems.
      const crownTex = canvasTex(256, 256, (g) => {
        const r = rnd(2183); g.clearRect(0, 0, 256, 256);
        for (let i = 0; i < 320; i++) {
          const angle = r() * Math.PI * 2, radius = Math.sqrt(r());
          const x = 128 + Math.cos(angle) * radius * 112, y = 128 + Math.sin(angle) * radius * 92;
          const light = 28 + r() * 32;
          g.fillStyle = `hsl(${85 + r() * 65},${38 + r() * 25}%,${light}%)`;
          g.beginPath(); g.ellipse(x, y, 4 + r() * 9, 2 + r() * 4, r() * 3.14, 0, 7); g.fill();
        }
      });
      crownTex.wrapS = crownTex.wrapT = T.ClampToEdgeWrapping;
      const crownLight = new T.MeshLambertMaterial({ map: crownTex, alphaTest: .3, side: T.DoubleSide, color: 0xd5e9a7 });
      const crownDark = new T.MeshLambertMaterial({ map: crownTex, alphaTest: .3, side: T.DoubleSide, color: 0x8bc4a5 });
      disposables.push(crownLight, crownDark);
      const foliagePlane = new T.PlaneGeometry(1, 1);
      // Curved, tapered blades in small tufts replace the triangular cones.
      const grassGeometry = new T.BufferGeometry();
      const bladeVertices: number[] = [];
      for (let blade = 0; blade < 7; blade++) {
        const a = blade * 2.4, dx = Math.cos(a), dz = Math.sin(a), bend = .25 + blade % 3 * .08;
        const bx = dx * .08, bz = dz * .08;
        bladeVertices.push(bx-.035,0,bz, bx+.035,0,bz, bx+dx*bend*.45,.45,bz+dz*bend*.45,
          bx+.035,0,bz, bx+dx*bend*.45,.45,bz+dz*bend*.45, bx+dx*bend,.75,bz+dz*bend);
      }
      grassGeometry.setAttribute('position', new T.Float32BufferAttribute(bladeVertices, 3)); grassGeometry.computeVertexNormals();
      const grassMat = new T.MeshLambertMaterial({ color: 0x6d9b48, side: T.DoubleSide });
      disposables.push(leafCard, leafShade, foliagePlane, grassGeometry, grassMat);
      const dappleTex = canvasTex(128, 128, (g) => {
        const r = rnd(994); g.clearRect(0,0,128,128);
        for (let j=0; j<75; j++) { g.fillStyle=`rgba(255,242,168,${.08+r()*.18})`; g.beginPath();g.ellipse(r()*128,r()*128,1+r()*5,1+r()*2,r()*3,0,7);g.fill(); }
      });
      dappleTex.wrapS = dappleTex.wrapT = T.ClampToEdgeWrapping;
      const dappleMat = new T.MeshBasicMaterial({ map:dappleTex, transparent:true, depthWrite:false, opacity:.8 });
      disposables.push(dappleMat);
      const splashRings: THREE_NS.Mesh[] = [];
      const reflectionTex = canvasTex(64, 64, (g) => {
        const gradient = g.createRadialGradient(32, 32, 1, 32, 32, 32);
        gradient.addColorStop(0, 'rgba(130,245,255,.7)'); gradient.addColorStop(1, 'rgba(30,180,220,0)');
        g.fillStyle = gradient; g.fillRect(0, 0, 64, 64);
      });
      reflectionTex.wrapS = reflectionTex.wrapT = T.ClampToEdgeWrapping;
      const reflectionMat = new T.MeshBasicMaterial({ map: reflectionTex, transparent: true, opacity: .32, depthWrite: false, blending: T.AdditiveBlending });
      disposables.push(reflectionMat);
      const crystalGlowMat = new T.SpriteMaterial({ map: glowTex, color: 0x38cfff, transparent: true, opacity: .42, blending: T.AdditiveBlending, depthWrite: false, fog: false });
      disposables.push(crystalGlowMat);
      const falls: { mesh: THREE_NS.Mesh; group: THREE_NS.Group }[] = [];
      const cylinder = new T.CylinderGeometry(1, 1, 1, 7);
      disposables.push(box, cone, rock, cylinder);
      const add = (parent: THREE_NS.Object3D, geo: THREE_NS.BufferGeometry, mat: THREE_NS.Material, x: number, y: number, z: number, sx: number, sy: number, sz: number, rz = 0) => {
        const mesh = new T.Mesh(geo, mat);
        mesh.position.set(x, y, z);
        mesh.scale.set(sx, sy, sz);
        mesh.rotation.z = rz;
        parent.add(mesh);
        return mesh;
      };
      const modules: { group: THREE_NS.Group; offset: number; nearMargin: number }[] = [];
      const spacing = 9;
      const count = 7;
      for (let worldIndex = 0; worldIndex < worlds.length; worldIndex++) {
        for (let i = 0; i < count; i++) {
          const group = new T.Group();
          worlds[worldIndex].add(group);
          // Water and lava must wrap well behind the camera, including the instant a segment disappears.
          modules.push({ group, offset: i * spacing, nearMargin: worldIndex === 2 || worldIndex === 4 ? spacing : 0 });
          const random = rnd(101 + worldIndex * 97 + i * 17);
          for (const side of [-1, 1]) {
            const x = side * (3.5 + random() * 1.2);
            if (worldIndex === 0) {

              // Trees in two depth layers, with uneven crowns and low grass.
              for (let layer = 0; layer < 4; layer++) {
                const tx = x + side * (layer * 4.4 + random() * 1.6);
                const z = (random() - .5) * 6;
                const h = 4.8 + random() * 3.8;
                const trunk = add(group, treeTrunk, mats.trunk, tx, FLOOR_Y + h / 2, z, 1, h, 1, side * .025);
                trunk.rotation.x = (random() - .5) * .08;
                for (let root = 0; root < 3; root++) {
                  const angle = root * 2.1 + random() * .3;
                  const rootMesh = add(group, treeBranch, mats.trunk, tx + Math.cos(angle) * .25, FLOOR_Y + .08, z + Math.sin(angle) * .25, .8, .65, .8, Math.cos(angle) * 1.25);
                  rootMesh.rotation.x = Math.sin(angle) * 1.25;
                }
                const shadow = add(group, disc, shadowMat, tx, FLOOR_Y - .045, z, 1.5, 1.1, 1);
                shadow.rotation.x = -Math.PI / 2;
                for (let branch = 0; branch < 3; branch++) {
                  const angle = branch * 2.1 + random() * .6;
                  const dx = Math.cos(angle), dz = Math.sin(angle);
                  const limb = add(group, treeBranch, mats.trunk, tx + dx * .65, FLOOR_Y + h * (.62 + branch * .07), z + dz * .65, 1, 2.1, 1, -dx * .75);
                  limb.rotation.x = dz * .75;
                  const leafMat = branch % 2 ? crownDark : crownLight;
                  const cluster = add(group, foliagePlane, leafMat, tx + dx * .9, FLOOR_Y + h * (.69 + branch * .07), z + dz * .9, 3.8, 3.6, 1);
                  cluster.rotation.y = angle;
                  const cross = add(group, foliagePlane, leafMat, cluster.position.x, cluster.position.y, cluster.position.z, 3.6, 3.5, 1);
                  cross.rotation.y = angle + Math.PI / 2;
                }
                const crown = add(group, foliagePlane, layer % 2 ? crownDark : crownLight, tx, FLOOR_Y + h, z, 4.2, 3.9, 1);
                crown.rotation.y = random() * 3;
                const crownCross = add(group, foliagePlane, layer % 2 ? crownDark : crownLight, tx, FLOOR_Y + h, z, 4.2, 3.9, 1);
                crownCross.rotation.y = crown.rotation.y + Math.PI / 2;
              }
              for (let j = 0; j < 16; j++) {
                const tuft = add(group, grassGeometry, grassMat, side * (2.4 + random() * 9), FLOOR_Y, (random() - .5) * 8, .5 + random() * .5, .5 + random() * .5, .5 + random() * .5);
                tuft.rotation.y = random() * 6;
              }
              for (let j = 0; j < 4; j++) add(group, rock, mats.rock2, side * (2.4 + random() * 9), FLOOR_Y + .08, (random() - .5) * 8, .15 + random()*.25, .12, .2 + random()*.2);
              for (let j = 0; j < 3; j++) {
                const bx = side * (3.2 + random() * 10), bz = (random() - .5) * 8;
                const shrub = add(group, foliagePlane, j % 2 ? leafShade : leafCard, bx, FLOOR_Y + .65, bz, 1.8, 1.5, 1);
                shrub.rotation.y = random() * 6;
                const shrubCross = add(group, foliagePlane, j % 2 ? leafShade : leafCard, bx, FLOOR_Y + .65, bz, 1.8, 1.5, 1);
                shrubCross.rotation.y = shrub.rotation.y + Math.PI / 2;
              }
              if (i % 2 === 0) add(group, beamGeo, beamLightMat, side * 5, FLOOR_Y, -1, 2.2, 8, 1, side * -.12);
              const dapple = add(group, foliagePlane, dappleMat, side * 6.5, FLOOR_Y - .025, 0, 8, 8, 1);
              dapple.rotation.x = -Math.PI / 2;
              // Low terrain beyond the trunks conceals the forest edge.
              add(group, rock, forestGround, side * (15 + random()*3), FLOOR_Y - .45, 0, 7, 1.6 + random(), 6);

            } else if (worldIndex === 1 || worldIndex === 2) {
              const base = worldIndex === 1 ? mats.rock : mats.rock2;
              add(group, rock, base, side * 2.2, 6.1, 0, 3.7, 1.8, 5.7, side * .08);
              for (let j = 0; j < 3; j++) {
                const z = (j - 1) * 3 + random();
                add(group, rock, base, side * (4.8 + random()), .1 + random(), z, 2.4, 3 + random(), 2.4, side * .2);
                const stalactiteX = side * (2.9 + random() * 3);
                const stalactiteHeight = 2 + random() * 2;
                add(group, cone, base, stalactiteX, 4, z, .5 + random() * .5, stalactiteHeight, .6, Math.PI);
                add(group, rock, base, stalactiteX, 4 + stalactiteHeight / 2 + .45, z, 1.7, 1.1, 1.7);
              }
              if (worldIndex === 2) {
                add(group, rock, base, side * 8, FLOOR_Y - .25, 0, 2.5, .55, 4.8);
                add(group, box, waterFlow, side * 5.5, FLOOR_Y - .15, 0, 9, .12, 9);
                for (let j = 0; j < 3; j++) {
                  const cx = side * (1.55 + random() * 1.2), cz = (random() - .5) * 7;
                  const height = 1.2 + random() * 2;
                  add(group, crystalGeo, prismMat, cx, FLOOR_Y + height / 2, cz, .32 + random() * .3, height, .4, side * .18);
                  add(group, crystalGeo, prismMat, cx + side * .4, FLOOR_Y + height * .23, cz + .2, .18, height * .55, .2, side * -.3);
                  if (j === 0) {
                    const halo = new T.Sprite(crystalGlowMat); halo.position.set(cx, FLOOR_Y + .8, cz); halo.scale.set(2.8, 2.8, 1); group.add(halo);
                    const reflection = add(group, foliagePlane, reflectionMat, cx, FLOOR_Y - .075, cz, 1.5, 3.5, 1);
                    reflection.rotation.x = -Math.PI / 2;
                  }
                }
              }
            } else if (worldIndex === 3) {
              // Tall broken canyon walls and the trestle under the rails.
              add(group, rock, mats.canyon, side * (8 + random() * 2), -1, 0, 4, 7 + random() * 3, 5);
              add(group, rock, mats.canyon2, side * 13, 2, -2, 5, 6, 5);
              add(group, box, mats.trunk, side * 1.4, FLOOR_Y - 3, 0, .25, 6, .25, side * -.12);
              add(group, box, mats.trunk, side * 1.4, FLOOR_Y - 3, 0, .2, 6, .2, side * .5);
            } else {
              // A narrow track crosses glowing lava, framed by rough walls and cascades.
              add(group, box, lavaFlow, side * 4.15, FLOOR_Y + .015, 0, 6.1, .03, 9);
              add(group, rock, darkRock, side * (7.5 + random()), 1.4, 0, 3.2, 4.5, 4.6, side * .15);
              add(group, rock, darkRock, side * 2.6, 6, 0, 4.3, 2.1, 5.8, side * .1);
              add(group, rock, darkRock, side * 6.3, 4.5, (random() - .5) * 4, 2.8, 2.8, 4.8, side * .15);
              if ((i + (side > 0 ? 2 : 0)) % 4 !== 0) {
              const height = 9.3 + random() * 1.5;
              const fall = add(group, waterfallGeo, waterfallFlow, side * (2.3 + random() * 4.5), FLOOR_Y + height / 2, (random() - .5) * 8, .35 + random() * 2.1, height, .16 + random()*.22);
              fall.rotation.y = side * .2;
              // Wide lips overlap the animated stream and the solid ceiling at every phase.
              add(group, rock, darkRock, fall.position.x, 6.45, fall.position.z, 1.6 + fall.scale.x, 1.25, 1.3);
              const lipGlow = new T.Sprite(crystalGlowMat.clone());
              lipGlow.material.color.set(0xff5911); lipGlow.material.opacity = .55;
              lipGlow.position.set(fall.position.x, 5.75, fall.position.z + .2); lipGlow.scale.set(3.3 + fall.scale.x, 2.5, 1);
              group.add(lipGlow); disposables.push(lipGlow.material);
              for (let crack = 0; crack < 3; crack++) {
                const fissure = add(group, treeBranch, mats.light, fall.position.x + (random()-.5)*2, 5.7 + random()*.5, fall.position.z + .7, .14, .6 + random()*.5, .14, (random()-.5)*1.5);
                fissure.rotation.x = (random()-.5)*.5;
              }
              falls.push({ mesh: fall, group });
              const glow = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color: 0xff6920, transparent: true, opacity: .32, blending: T.AdditiveBlending, depthWrite: false, fog: false }));
              disposables.push(glow.material); glow.position.set(fall.position.x, FLOOR_Y + .5, fall.position.z); glow.scale.set(3.5, 2.4, 1); group.add(glow);
              const ring = add(group, splashRing, splashMat, fall.position.x, FLOOR_Y + .045, fall.position.z, 1.4, 1, 1);
              ring.rotation.x = -Math.PI / 2;
              splashRings.push(ring);
              for (let j = 0; j < 3; j++) add(group, rock, darkRock, fall.position.x + (random()-.5)*2, FLOOR_Y + .08, fall.position.z + (random()-.5)*1.8, .2 + random()*.35, .12 + random()*.15, .25 + random()*.3);
              }
              if (side === 1 && i % 2 === 0) add(group, box, mats.trunk, 0, 4.55, -2, 9, .32, .5, (random()-.5)*.08);

            }
          }
          // Batch repeated opaque shapes within each moving module into instanced draws.
          const batches = new Map<THREE_NS.BufferGeometry, Map<THREE_NS.Material, THREE_NS.Mesh[]>>();
          group.children.forEach((child) => {
            if (!(child instanceof T.Mesh) || Array.isArray(child.material) || child.material instanceof T.ShaderMaterial || child.material.transparent) return;
            let byMaterial = batches.get(child.geometry);
            if (!byMaterial) { byMaterial = new Map(); batches.set(child.geometry, byMaterial); }
            const batch = byMaterial.get(child.material) ?? [];
            batch.push(child); byMaterial.set(child.material, batch);
          });
          batches.forEach((byMaterial, geometry) => byMaterial.forEach((meshes, mat) => {
            if (meshes.length < 2) return;
            const instanced = new T.InstancedMesh(geometry, mat, meshes.length);
            instanced.frustumCulled = false;
            meshes.forEach((mesh, index) => { mesh.updateMatrix(); instanced.setMatrixAt(index, mesh.matrix); group.remove(mesh); });
            group.add(instanced); disposables.push(instanced);
          }));
        }
      }
      // Continuous backing closes gaps between individual rough overhanging rocks.
      const ceilingGeo = new T.PlaneGeometry(20, LENGTH + 20);
      ceilingGeo.rotateX(Math.PI / 2);
      disposables.push(ceilingGeo);
      for (const index of [1, 2, 4]) {
        const base = index === 4 ? darkRock : index === 2 ? mats.rock2 : mats.rock;
        const ceilingMat = base.clone();
        const ceilingMap = base.map!.clone();
        ceilingMap.repeat.set(4, 14); ceilingMap.needsUpdate = true;
        ceilingMat.map = ceilingMap; ceilingMat.bumpMap = ceilingMap; ceilingMat.side = T.DoubleSide;
        const ceiling = new T.Mesh(ceilingGeo, ceilingMat);
        ceiling.position.set(0, 7.2, Z_NEAR - LENGTH / 2 + 2); worlds[index].add(ceiling);
        disposables.push(ceilingMat, ceilingMap);
      }
      // Glowing droplets burst at the base of each moving waterfall.
      const firePos = new Float32Array(falls.length * 5 * 3);
      const fireGeo = new T.BufferGeometry();
      fireGeo.setAttribute('position', new T.BufferAttribute(firePos, 3));
      const fireMat = new T.PointsMaterial({ map: glowTex, color: 0xff9a3b, size: .24, transparent: true, blending: T.AdditiveBlending, depthWrite: false, fog: false });
      const fireParticles = new T.Points(fireGeo, fireMat); fireParticles.frustumCulled = false;
      worlds[4].add(fireParticles); disposables.push(fireGeo, fireMat);
      const ASH_COUNT = mobile ? 45 : 85;
      const ashData = new Float32Array(ASH_COUNT * 3);
      const ashGeo = new T.BufferGeometry(); ashGeo.setAttribute('position', new T.BufferAttribute(ashData, 3));
      const ashMat = new T.PointsMaterial({ map: glowTex, color: 0xff9d44, size: .13, transparent: true, opacity: .8, blending: T.AdditiveBlending, depthWrite: false, fog: false });
      const ash = new T.Points(ashGeo, ashMat); ash.frustumCulled = false; worlds[4].add(ash);
      disposables.push(ashGeo, ashMat);
      // Layered mesa silhouettes, stepped rather than conical, recede into the haze.
      const sunMat = new T.MeshBasicMaterial({ color: 0xffdd9b, fog: false });
      disposables.push(sunMat);
      const sunHaloMat = new T.SpriteMaterial({ map: glowTex, color: 0xffb56b, transparent: true, opacity: .65, blending: T.AdditiveBlending, depthWrite: false, fog: false });
      disposables.push(sunHaloMat);
      const sunHalo = new T.Sprite(sunHaloMat); sunHalo.position.set(8, 8, -51); sunHalo.scale.set(15, 15, 1); worlds[3].add(sunHalo);
      const sun = add(worlds[3], disc, sunMat, 8, 8, -52, 2.4, 2.4, 1);
      sun.material = sunMat;
      for (let layer = 0; layer < 3; layer++) {
        const rng = rnd(991 + layer * 67);
        const mat = new T.MeshBasicMaterial({ color: [0xc58d86, 0xb37370, 0x965a59][layer], fog: false });
        disposables.push(mat);
        for (const side of [-1, 1]) {
          const shape = new T.Shape();
          const inner = 9 + layer * 3;
          shape.moveTo(side * inner, -12);
          shape.lineTo(side * inner, -2 + layer * .4);
          let x = inner, y = -2 + layer * .4;
          while (x < 67) {
            x += 3 + rng() * 6;
            y = Math.min(7, y + rng() * 2.2);
            shape.lineTo(side * x, y);
            x += 2 + rng() * 5; shape.lineTo(side * x, y);
          }
          shape.lineTo(side * 72, -12); shape.closePath();
          const geo = new T.ShapeGeometry(shape);
          const ridge = new T.Mesh(geo, mat); ridge.position.z = -54 + layer * 6; worlds[3].add(ridge);
          disposables.push(geo);
        }
      }
      const sunlight = new T.DirectionalLight(0xfff0bd, 0);
      sunlight.position.set(-5, 10, 2); scene.add(sunlight);
      const underglow = new T.PointLight(0xff4315, 0, 22, 2);
      underglow.position.set(0, FLOOR_Y - .5, -3); scene.add(underglow);
      const coolLight = new T.PointLight(0x38bfe9, 0, 22, 2);
      coolLight.position.set(0, .2, -5); scene.add(coolLight);
      let scenery = -1;
      const setScenery = (next: number) => {
        scenery = Math.max(0, Math.min(4, next));
        worlds.forEach((world, i) => { world.visible = i === scenery; });
        scene.background = skies[scenery] ?? new T.Color(palettes[scenery]);
        (scene.fog as THREE_NS.Fog).color.set(palettes[scenery]);
        (scene.fog as THREE_NS.Fog).near = scenery === 1 ? 5 : 12;
        (scene.fog as THREE_NS.Fog).far = fogFar[scenery];
        caveFill.color.set(scenery === 0 ? 0xd5f4ff : scenery === 3 ? 0xffc08a : scenery === 2 ? 0x76cce3 : scenery === 4 ? 0xff8040 : 0xa4b8aa);
        caveFill.intensity = scenery === 0 || scenery === 3 ? 1.35 : .8;
        sunlight.intensity = scenery === 0 ? 1.2 : 0;
        underglow.intensity = scenery === 4 ? 70 : 0;
        coolLight.intensity = scenery === 2 ? 45 : 0;
        floor.scale.x = scenery === 2 || scenery === 4 ? .35 : 1;
        floorMat.color.set(scenery === 0 ? 0x9ab77a : scenery === 2 ? 0x72959a : scenery === 3 ? 0xc19676 : 0xb0b0a0);
      };
      setScenery(control.current.scenery);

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
      const boltGeo = new T.CylinderGeometry(.075, .075, .05, 6);
      const boltMat = new T.MeshPhongMaterial({ color: 0xa8a8a4, specular: 0xffffff, shininess: 100, clippingPlanes: [rNear, rFar], clipIntersection: true });
      const bolts = new T.InstancedMesh(boltGeo, boltMat, sleeperCount * 4);
      bolts.frustumCulled = false; scene.add(bolts); disposables.push(boltGeo, boltMat);
      const sleeperShadowGeo = new T.BoxGeometry(2.25, .015, .42);
      const sleeperShadowMat = new T.MeshBasicMaterial({ color: 0x1c1612, clippingPlanes: [rNear, rFar], clipIntersection: true });
      const sleeperShadows = new T.InstancedMesh(sleeperShadowGeo, sleeperShadowMat, sleeperCount);
      sleeperShadows.frustumCulled = false; scene.add(sleeperShadows);
      disposables.push(sleeperShadowGeo, sleeperShadowMat);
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
        const l = new T.PointLight(0xff8a2a, 30, 18, 2);
        scene.add(l);
        lights.push(l);
      }
      const headlight = new T.PointLight(0xffd9a0, 8, 14, 2);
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
        (scene.fog as THREE_NS.Fog).near = scenery === 1 ? 5 : 12;
        (scene.fog as THREE_NS.Fog).far = fogFar[scenery];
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
        if (c.scenery !== scenery) setScenery(c.scenery);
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

        underglow.intensity = scenery === 4 ? 62 + 10 * Math.sin(time * 3.1) : 0;
        reflectionMat.opacity = .25 + .08 * Math.sin(time * 2.2);
        splashRings.forEach((ring, i) => { const k = 1 + .25 * Math.sin(time * 3 + i); ring.scale.set(k * 1.4, k, 1); });
        lavaFlow.uniforms.uTime.value = waterfallFlow.uniforms.uTime.value = waterFlow.uniforms.uTime.value = time;
        lavaFlow.uniforms.uDistance.value = dist;
        waterfallFlow.uniforms.uDistance.value = dist;
        modules.forEach(({ group, offset, nearMargin }) => { group.position.z = Z_NEAR + nearMargin - count * spacing + ((dist + offset) % (count * spacing)); });
        if (scenery === 4) {
          falls.forEach(({ mesh, group }, i) => {
            for (let j = 0; j < 5; j++) {
              const phase = (time * (.6 + j * .07) + i * .37 + j * .21) % 1;
              const angle = i * 4.3 + j * 2.4;
              const idx = (i * 5 + j) * 3;
              firePos[idx] = mesh.position.x + Math.cos(angle) * phase * 1.1;
              firePos[idx + 1] = FLOOR_Y + .08 + Math.sin(phase * Math.PI) * (1 + j * .12);
              firePos[idx + 2] = group.position.z + mesh.position.z + Math.sin(angle) * phase;
            }
          });
          fireGeo.attributes.position.needsUpdate = true;
          for (let i = 0; i < ASH_COUNT; i++) {
            const phase = (time * (.12 + (i % 4) * .025) + i * .618) % 1;
            ashData[i*3] = Math.sin(i*17.1) * 5.8 + Math.sin(time + i) * .25;
            ashData[i*3+1] = FLOOR_Y + phase * 5;
            ashData[i*3+2] = -1 - ((i * 13.7 + dist * .4) % 42);
          }
          ashGeo.attributes.position.needsUpdate = true;
        }
        // 壁・床のテクスチャと枕木・松明を手前へ流す
        brickTex.offset.y = (-dist * brickTex.repeat.y) / LENGTH;
        gravelTex.offset.y = (dist * gravelTex.repeat.y) / LENGTH;
        forestGround.map!.offset.y = dist * forestGround.map!.repeat.y / (LENGTH + 14);
        for (let i = 0; i < sleeperCount; i++) {
          const z = Z_NEAR - LENGTH + ((dist + i * SLEEPER_GAP) % LENGTH);
          mtx.makeTranslation(0, FLOOR_Y + 0.06, z);
          sleepers.setMatrixAt(i, mtx);
          mtx.makeTranslation(0, FLOOR_Y + .008, z);
          sleeperShadows.setMatrixAt(i, mtx);
          for (let j = 0; j < 4; j++) {
            mtx.makeTranslation((j < 2 ? -1 : 1) * .76, FLOOR_Y + .15, z + (j % 2 ? .085 : -.085));
            bolts.setMatrixAt(i * 4 + j, mtx);
          }
        }
        sleepers.instanceMatrix.needsUpdate = true;
        bolts.instanceMatrix.needsUpdate = true;
        sleeperShadows.instanceMatrix.needsUpdate = true;
        bolts.visible = sleeperShadows.visible = !rescueGroup.visible;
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
          t.group.visible = scenery === 1 || scenery === 2 || scenery === 4;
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
          l.color.set(scenery === 2 ? 0x53bcfa : 0xff8a2a);
          l.intensity = (scenery === 1 || scenery === 2 || scenery === 4 ? 55 : 0) * f * (1 - 0.5 * omenK);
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
        embers.visible = scenery === 1 || scenery === 2 || scenery === 4;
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
});

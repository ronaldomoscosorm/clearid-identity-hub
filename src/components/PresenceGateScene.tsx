import { useEffect, useRef, useState } from "react";
import type * as ThreeNS from "three";
import { useT } from "@/lib/i18n";

type Three = typeof ThreeNS;

/** Quantas pessoas cada figura representa, para o pátio ficar com até ~64 figuras. */
const RATIO_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
function figureRatio(people: number): number {
  return RATIO_STEPS.find((s) => s >= people / 64) ?? 10000;
}
function figureCount(people: number): number {
  return people > 0 ? Math.max(1, Math.round(people / figureRatio(people))) : 0;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const easeOut = (x: number) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const easeInOut = (x: number) => {
  const c = clamp(x, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};
/** Gerador determinístico: a maquete sai igual a cada montagem. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Altura do bloco de terreno; o topo do gramado é o y = 0 da maquete. */
const GROUND = 1.5;
/** Linha do gradil, das catracas e das cancelas. */
const ZF = 2;
const VIEW = { az: -0.6, el: 0.52, width: 28.8, height: 18.6, targetY: 1.7 };

interface SceneOptions {
  /** Figuras no pátio (já na escala de `figureRatio`). */
  figures: number;
  signText: string;
  dark: boolean;
  reduced: boolean;
}

/**
 * Maquete da portaria num bloco de terreno: pórtico com a placa do site, guarita,
 * cancelas para veículos e catracas para pedestres. As figuras no pátio são as pessoas
 * dentro da unidade (cada figura vale `figureRatio` pessoas) e entram pelas catracas.
 */
function buildGateScene(THREE: Three, o: SceneOptions) {
  const scene = new THREE.Scene();
  scene.add(
    new THREE.HemisphereLight(
      o.dark ? 0xc4d0ff : 0xffffff,
      o.dark ? 0x1a2030 : 0xcfd5df,
      o.dark ? 1.25 : 1.15,
    ),
  );
  const sun = new THREE.DirectionalLight(o.dark ? 0xffeed2 : 0xfff7ea, o.dark ? 2.1 : 2.2);
  sun.position.set(-10, 13, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -17;
  sc.right = 17;
  sc.top = 17;
  sc.bottom = -17;
  sc.near = 1;
  sc.far = 60;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);
  const catcher = new THREE.Mesh(
    new THREE.PlaneGeometry(90, 90).rotateX(-Math.PI / 2),
    new THREE.ShadowMaterial({ opacity: o.dark ? 0.45 : 0.16 }),
  );
  catcher.receiveShadow = true;
  catcher.position.y = -0.01;
  scene.add(catcher);

  const root = new THREE.Group();
  root.position.y = GROUND;
  scene.add(root);
  const rnd = rng(5);
  const M = (color: number, roughness = 0.85, extra: ThreeNS.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, ...extra });
  const box = (
    w: number,
    h: number,
    d: number,
    mat: ThreeNS.Material,
    x: number,
    y: number,
    z: number,
    parent: ThreeNS.Object3D = root,
    shadow = true,
  ) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = shadow;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const canvasTex = (w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    if (g) draw(g);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };

  const grass = M(0x77a952, 1);
  const grass2 = M(0x628f47, 1);
  const curb = M(0xd6d9dd);
  const paving = M(0xc6c9ce, 0.95);
  const concrete = M(0xdfe2e6);
  const concrete2 = M(0x9aa0a8);
  const slabM = M(0xc9cdd3);
  const wood = M(0xa8703c, 0.75);
  const dark = M(0x2f343c, 0.6);
  const steel = M(0x8d95a1, 0.45);
  const orange = M(0xf08a1c, 0.55);
  const white = M(0xf4f5f7, 0.7);
  const glass = M(0x35504f, 0.15, {
    metalness: 0.2,
    emissive: o.dark ? 0xffc45c : 0x000000,
    emissiveIntensity: 0.7,
  });

  // Bloco de terreno: solo, camada escura e grama.
  box(24, 1.15, 15, M(0x7d5637, 1), 0, -0.925, 0);
  box(24, 0.23, 15, M(0x5f402a, 1), 0, -0.235, 0);
  box(24, 0.12, 15, grass, 0, -0.06, 0);

  // Via de veículos com duas faixas, guias e ilha central.
  box(6.4, 0.04, 15, M(0x4d525a, 0.95), -2.2, 0.02, 0, root, false);
  for (const x of [-5.47, 1.07]) box(0.14, 0.1, 15, curb, x, 0.05, 0, root, false);
  for (let z = -6.8; z < 7.4; z += 1.5) {
    if (Math.abs(z - ZF) > 1.6) box(0.1, 0.012, 0.7, white, -2.2, 0.046, z, root, false);
  }
  box(2.7, 0.012, 0.18, white, -0.55, 0.046, ZF + 1.6, root, false);
  box(2.7, 0.012, 0.18, white, -3.85, 0.046, ZF - 1.6, root, false);
  box(0.7, 0.18, 2.4, curb, -2.2, 0.09, ZF);

  // Cancelas: braço listrado, uma por faixa.
  const stripes = canvasTex(128, 8, (g) => {
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i % 2 ? "#f4f5f7" : "#d8352a";
      g.fillRect(i * 16, 0, 16, 8);
    }
  });
  const armMat = M(0xffffff, 0.6, { map: stripes });
  const gates = [
    { hx: -1.9, dir: 1 },
    { hx: -2.5, dir: -1 },
  ].map((g) => {
    box(0.34, 1.05, 0.34, orange, g.hx, 0.525, ZF);
    const pivot = new THREE.Group();
    pivot.position.set(g.hx, 0.95, ZF);
    root.add(pivot);
    box(2.75, 0.1, 0.08, armMat, g.dir * 1.375, 0, 0, pivot);
    return pivot;
  });

  // Pórtico com a placa do site.
  box(0.9, 4.3, 1.0, wood, -5.95, 2.15, ZF + 1.2);
  box(0.5, 4.3, 1.0, concrete, 1.3, 2.15, ZF + 1.2);
  box(12.6, 0.7, 1.3, concrete, -0.35, 4.65, ZF + 1.2);
  const signTex = canvasTex(1024, 96, (g) => {
    g.fillStyle = "#1f3fae";
    g.fillRect(0, 0, 1024, 96);
    g.fillStyle = "#ffffff";
    g.font = '700 56px "Avenir Next", "Helvetica Neue", Arial, sans-serif';
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(o.signText, 512, 52, 980);
  });
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(6, 0.56),
    new THREE.MeshBasicMaterial({ map: signTex }),
  );
  sign.position.set(-2.2, 4.65, ZF + 1.86);
  root.add(sign);

  // Guarita: concreto, painel de madeira, vidro e teto verde.
  box(3.8, 2.6, 2.8, concrete, 3.5, 1.3, 2.2);
  box(3.86, 0.45, 2.86, concrete2, 3.5, 0.225, 2.2);
  box(1.2, 2.0, 0.06, wood, 4.75, 1.5, 3.63, root, false);
  box(2.3, 1.1, 0.06, glass, 2.9, 1.55, 3.63, root, false);
  box(0.06, 1.1, 2.0, glass, 1.57, 1.55, 2.2, root, false);
  box(4.6, 0.22, 3.6, slabM, 3.5, 2.71, 2.2);
  box(4.2, 0.12, 3.2, grass2, 3.5, 2.88, 2.2);

  // Catracas cobertas para pedestres, com calçada de acesso e pátio interno.
  box(2.6, 0.06, 5.5, paving, -8.3, 0.03, ZF + 2.75, root, false);
  box(5.6, 0.06, 6.6, paving, -8.8, 0.03, -1.3, root, false);
  [-9.3, -8.3, -7.3].forEach((x, i) => {
    box(0.24, 1.0, 1.1, steel, x, 0.5, ZF);
    if (i < 2) box(0.55, 0.05, 0.05, orange, x + 0.4, 0.8, ZF, root, false);
  });
  box(3.0, 0.14, 2.6, slabM, -8.3, 2.5, ZF);
  for (const x of [-9.65, -6.95]) {
    for (const dz of [-1.1, 1.1]) box(0.1, 2.45, 0.1, steel, x, 1.225, ZF + dz);
  }

  // Gradil do perímetro.
  const fence = (x0: number, z0: number, x1: number, z1: number) => {
    const length = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(2, Math.round(length / 0.36));
    const alongX = z0 === z1;
    const d = new THREE.Object3D();
    const bars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.035, 1.7, 0.035), dark, n + 1);
    for (let i = 0; i <= n; i++) {
      d.position.set(x0 + ((x1 - x0) * i) / n, 0.85, z0 + ((z1 - z0) * i) / n);
      d.updateMatrix();
      bars.setMatrixAt(i, d.matrix);
    }
    bars.castShadow = true;
    root.add(bars);
    for (const y of [0.25, 1.55]) {
      box(
        alongX ? length : 0.06,
        0.06,
        alongX ? 0.06 : length,
        dark,
        (x0 + x1) / 2,
        y,
        (z0 + z1) / 2,
        root,
        false,
      );
    }
  };
  fence(-11.9, ZF, -9.85, ZF);
  fence(5.6, ZF, 11.9, ZF);
  fence(11.9, ZF, 11.9, -7.4);
  fence(-11.9, ZF, -11.9, -7.4);

  // Galpão ao fundo: telha metálica, base de concreto e telhado de duas águas.
  const rib = canvasTex(16, 4, (g) => {
    g.fillStyle = "#c3c8cf";
    g.fillRect(0, 0, 16, 4);
    g.fillStyle = "#aab0b8";
    g.fillRect(0, 0, 5, 4);
    g.fillStyle = "#d6dadf";
    g.fillRect(9, 0, 3, 4);
  });
  rib.wrapS = THREE.RepeatWrapping;
  rib.repeat.set(24, 1);
  box(9.4, 3.3, 2.8, M(0xffffff, 0.7, { map: rib }), 6.7, 1.65, -5.8);
  box(9.46, 0.4, 2.86, concrete2, 6.7, 0.2, -5.8);
  const gable = new THREE.Shape();
  gable.moveTo(-4.95, 0);
  gable.lineTo(4.95, 0);
  gable.lineTo(0, 1.1);
  gable.closePath();
  const roof = new THREE.Mesh(
    new THREE.ExtrudeGeometry(gable, { depth: 3.3, bevelEnabled: false }),
    M(0xcfd4da, 0.6),
  );
  roof.position.set(6.7, 3.3, -7.45);
  roof.castShadow = true;
  root.add(roof);
  for (const x of [4.35, 6.7, 9.05]) box(1.6, 2.3, 0.06, dark, x, 1.15, -4.37, root, false);

  // Paisagismo: árvores e arbustos.
  const leaf = [0x4f9a3d, 0x418a33, 0x63aa49].map((c) => M(c, 0.9, { flatShading: true }));
  const trunkM = M(0x6b4a2f, 0.9);
  const blob = new THREE.IcosahedronGeometry(1, 1);
  const pickLeaf = () => leaf[Math.floor(rnd() * leaf.length)];
  const tree = (x: number, z: number, s: number) => {
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.07 * s, 0.11 * s, 1.3 * s, 6),
      trunkM,
    );
    trunk.position.set(x, 0.65 * s, z);
    trunk.castShadow = true;
    root.add(trunk);
    for (const [dx, dy, dz, r] of [
      [0, 1.75, 0, 0.75],
      [0.45, 1.45, 0.2, 0.55],
      [-0.4, 1.5, -0.25, 0.6],
      [0.05, 2.25, -0.1, 0.5],
    ]) {
      const b = new THREE.Mesh(blob, pickLeaf());
      b.position.set(x + dx * s, dy * s, z + dz * s);
      b.scale.setScalar(r * s);
      b.rotation.y = rnd() * 6;
      b.castShadow = true;
      root.add(b);
    }
  };
  const shrub = (x: number, z: number, s: number) => {
    const b = new THREE.Mesh(blob, pickLeaf());
    b.position.set(x, 0.2 * s, z);
    b.scale.set(0.45 * s, 0.32 * s, 0.45 * s);
    b.rotation.y = rnd() * 6;
    b.castShadow = true;
    root.add(b);
  };
  for (const [x, z, s] of [
    [8.2, 5.2, 1.25],
    [10.6, 3.7, 1.0],
    [3.2, -1.6, 1.1],
    [-10.3, -6.0, 1.3],
    [-7.4, -6.1, 1.15],
    [7.1, -2.2, 1.2],
    [10.1, -2.4, 1.1],
  ]) {
    tree(x, z, s);
  }
  for (const [x, z, s] of [
    [6.6, 3.4, 1],
    [7.3, 6.5, 1.2],
    [9.7, 6.3, 1],
    [10.9, 5.6, 1.1],
    [-11, 3.2, 1],
    [-10.7, 5.6, 1.2],
    [-6.3, 4.8, 1],
    [-6.3, 6.4, 1.1],
    [2.4, 5.0, 1],
    [3.6, 5.7, 1.2],
    [4.9, 4.8, 1],
    [1.9, -0.4, 1],
    [4.6, -2.6, 1.1],
    [8.6, -1.2, 1.1],
  ]) {
    shrub(x, z, s);
  }

  // Veículos: caminhão entrando e carro saindo, em ciclo.
  const truck = new THREE.Group();
  const car = new THREE.Group();
  root.add(truck, car);
  const wheel = (g: ThreeNS.Group, x: number, z: number, r: number) => {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.22, 14).rotateZ(Math.PI / 2), dark);
    w.position.set(x, r, z);
    w.castShadow = true;
    g.add(w);
  };
  box(1.5, 1.5, 1.3, M(0x2f6fd0, 0.5), 0, 1.15, -2.0, truck);
  box(1.3, 0.55, 0.05, glass, 0, 1.45, -2.67, truck, false);
  box(1.7, 2.0, 3.6, white, 0, 1.55, 0.6, truck);
  box(1.3, 0.22, 5.0, dark, 0, 0.45, -0.2, truck);
  for (const z of [-2.0, 0.2, 1.7]) for (const x of [-0.75, 0.75]) wheel(truck, x, z, 0.34);
  box(1.5, 0.5, 3.0, M(0x3a3f47, 0.4), 0, 0.5, 0, car);
  box(1.35, 0.45, 1.6, glass, 0, 0.97, -0.15, car);
  for (const z of [-1.0, 1.0]) for (const x of [-0.7, 0.7]) wheel(car, x, z, 0.26);
  truck.position.x = -0.55;
  car.position.x = -3.85;
  const ramp = (u: number, a: number, b: number) => easeInOut((u - a) / (b - a));
  const drive = (
    grp: ThreeNS.Group,
    pivot: ThreeNS.Group,
    dir: number,
    u: number,
    from: number,
    stop: number,
    to: number,
  ) => {
    grp.position.z =
      u < 3 ? from + (stop - from) * ramp(u, 0, 2) : stop + (to - stop) * ramp(u, 3, 6);
    grp.scale.setScalar(Math.max(Math.min(u / 0.3, (6.3 - u) / 0.3, 1), 0.0001));
    pivot.rotation.z = dir * 1.3 * (ramp(u, 2, 2.8) - ramp(u, 5.2, 6));
  };

  // Pessoas: figuras de capacete no pátio; entram pelas duas catracas na abertura.
  const count = o.figures;
  const PX0 = -11.2;
  const PX1 = -6.4;
  const PZ0 = -4.3;
  const PZ1 = 1.3;
  const cols = clamp(
    Math.round(Math.sqrt((count * (PX1 - PX0)) / (PZ1 - PZ0))),
    1,
    Math.max(count, 1),
  );
  const stepX = (PX1 - PX0) / cols;
  const stepZ = (PZ1 - PZ0) / Math.max(Math.ceil(count / cols), 1);
  const FIGURE = 1.3;
  const person = new THREE.Color(o.dark ? 0x7d9bff : 0x2f55d4);
  const people = Array.from({ length: count }, (_, i) => {
    const x = PX0 + ((i % cols) + 0.5) * stepX + (rnd() - 0.5) * stepX * 0.4;
    const z = PZ0 + (Math.floor(i / cols) + 0.5) * stepZ + (rnd() - 0.5) * stepZ * 0.4;
    return {
      x,
      z,
      ry: rnd() * 6.283,
      dist: Math.hypot(x + 8.3, z - ZF),
      jx: (rnd() - 0.5) * 0.5,
      jz: rnd() * 1.4,
      color: person.clone().offsetHSL((rnd() - 0.5) * 0.03, 0, (rnd() - 0.5) * 0.08),
      dep: 0,
      lane: 0,
      travel: 0,
    };
  });
  // Entram primeiro os que vão mais longe, alternando as duas catracas.
  const FLOW = 2.4;
  const END = 0.4 + FLOW + 0.5 + 1.6;
  [...people]
    .sort((a, b) => b.dist - a.dist)
    .forEach((p, rank) => {
      p.dep = 0.4 + (rank / count) * FLOW;
      p.lane = rank % 2 ? -7.8 : -8.8;
      p.travel = 0.5 + (p.dist / 8) * 0.9;
    });
  const parts = [
    new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.2, 0.42, 0.14).translate(0, 0.21, 0),
      M(0x2a3352, 0.8),
      count,
    ),
    new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.27, 0.36, 0.16).translate(0, 0.6, 0),
      M(0xffffff, 0.7),
      count,
    ),
    new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.085, 10, 8).translate(0, 0.86, 0),
      M(0xd9c2a7, 0.8),
      count,
    ),
    new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.88, 0),
      M(o.dark ? 0xffc21f : 0xf2b705, 0.5),
      count,
    ),
  ];
  people.forEach((p, i) => parts[1].setColorAt(i, p.color));
  for (const m of parts) {
    m.castShadow = true;
    root.add(m);
  }

  const dummy = new THREE.Object3D();
  let settled = false;
  const update = (t: number) => {
    if (!settled) {
      settled = o.reduced || t > END;
      for (let i = 0; i < count; i++) {
        const p = people[i];
        const q = o.reduced ? 99 : t - p.dep;
        let x = p.x;
        let z = p.z;
        let scale = FIGURE;
        if (q <= 0) scale = 0;
        else if (q < 0.5) {
          const a = q / 0.5;
          const x0 = p.lane + p.jx;
          const z0 = ZF + 3.0 + p.jz;
          x = x0 + (p.lane - x0) * a;
          z = z0 + (ZF - z0) * a;
          scale = FIGURE * Math.min(1, q / 0.12);
        } else {
          const b = easeOut((q - 0.5) / p.travel);
          x = p.lane + (p.x - p.lane) * b;
          z = ZF + (p.z - ZF) * b;
        }
        dummy.position.set(x, 0.06, z);
        dummy.rotation.set(0, p.ry, 0);
        dummy.scale.setScalar(Math.max(scale, 0.0001));
        dummy.updateMatrix();
        for (const m of parts) m.setMatrixAt(i, dummy.matrix);
      }
      for (const m of parts) m.instanceMatrix.needsUpdate = true;
    }
    if (o.reduced) {
      truck.position.z = ZF + 4.4;
      car.position.z = ZF - 3.2;
      return;
    }
    drive(truck, gates[0], 1, t % 10, 6.0, ZF + 4.4, -4.4);
    drive(car, gates[1], -1, (t + 5) % 10, -5.0, ZF - 3.2, 6.0);
  };

  const dispose = () => {
    scene.traverse((obj) => {
      const mesh = obj as ThreeNS.Mesh;
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        (m as ThreeNS.MeshStandardMaterial | undefined)?.map?.dispose();
        m?.dispose();
      }
    });
  };

  return {
    scene,
    update,
    dispose,
    /** Pontos (em coordenadas da cena) onde ficam os rótulos HTML. */
    anchors: {
      gate: new THREE.Vector3(-8.3, 7.6, ZF + 1.3),
      turnstiles: new THREE.Vector3(-8.3, 0.55, 7.55),
      barriers: new THREE.Vector3(-2.2, 0.55, 7.55),
    },
  };
}

const PILL =
  "pointer-events-none absolute left-0 top-0 inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border bg-card/80 px-2.5 py-0.5 text-xs opacity-0 shadow-sm backdrop-blur transition-opacity duration-500";

/**
 * Pessoas dentro da unidade como maquete 3D da portaria (three.js, carregado só no
 * navegador e sob demanda). Sem WebGL a maquete não aparece; os números ficam na tela.
 */
export function PresenceGateScene({
  people,
  siteName,
}: {
  people: number;
  /** Site do filtro; null quando a lista cobre vários sites. */
  siteName: string | null;
}) {
  const { t, lang } = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gateRef = useRef<HTMLDivElement>(null);
  const turnstilesRef = useRef<HTMLDivElement>(null);
  const barriersRef = useRef<HTMLDivElement>(null);
  const [dark, setDark] = useState(false);
  const [failed, setFailed] = useState(false);

  const signText = (siteName ?? t("reportEvac.scene.gate")).toUpperCase();
  const ratio = figureRatio(people);
  const figures = figureCount(people);

  // O tema do app é a classe `.dark` na raiz; a maquete acompanha a troca.
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setDark(el.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    let cancelled = false;
    let cleanup = () => {};

    void import("three")
      .then((THREE) => {
        if (cancelled) return;
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.toneMapping = THREE.NeutralToneMapping;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const built = buildGateScene(THREE, { figures, signText, dark, reduced });
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
        const target = new THREE.Vector3(0, VIEW.targetY, 0);
        const projected = new THREE.Vector3();
        const size = { w: 1, h: 1 };
        const pointer = { x: 0, y: 0, inside: false };
        const parallax = { x: 0, y: 0 };

        const resize = () => {
          size.w = Math.max(wrap.clientWidth, 1);
          size.h = Math.max(wrap.clientHeight, 1);
          renderer.setSize(size.w, size.h, false);
          const aspect = size.w / size.h;
          const h = Math.max(VIEW.height, VIEW.width / aspect);
          camera.top = h / 2;
          camera.bottom = -h / 2;
          camera.left = (-h * aspect) / 2;
          camera.right = (h * aspect) / 2;
          camera.updateProjectionMatrix();
        };
        const resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(wrap);
        resize();

        const onMove = (e: PointerEvent) => {
          const r = wrap.getBoundingClientRect();
          pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
          pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
          pointer.inside = true;
        };
        const onLeave = () => {
          pointer.inside = false;
        };
        wrap.addEventListener("pointermove", onMove);
        wrap.addEventListener("pointerleave", onLeave);

        // Só anima enquanto a maquete está na tela.
        let visible = true;
        const visibility = new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
        });
        visibility.observe(wrap);

        const labels: [HTMLDivElement | null, ThreeNS.Vector3][] = [
          [gateRef.current, built.anchors.gate],
          [turnstilesRef.current, built.anchors.turnstiles],
          [barriersRef.current, built.anchors.barriers],
        ];
        const start = performance.now();
        let raf = 0;
        const frame = (now: number) => {
          raf = requestAnimationFrame(frame);
          if (!visible) return;
          parallax.x += ((pointer.inside ? pointer.x : 0) - parallax.x) * 0.05;
          parallax.y += ((pointer.inside ? pointer.y : 0) - parallax.y) * 0.05;
          const az = VIEW.az + (reduced ? 0 : parallax.x * 0.14);
          const el = VIEW.el + (reduced ? 0 : parallax.y * 0.05);
          camera.position
            .set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el))
            .multiplyScalar(70)
            .add(target);
          camera.lookAt(target);
          camera.updateMatrixWorld();
          built.update((now - start) / 1000);
          renderer.render(built.scene, camera);
          for (const [el2, anchor] of labels) {
            if (!el2) continue;
            projected.copy(anchor).project(camera);
            const x = (projected.x * 0.5 + 0.5) * size.w;
            const y = (-projected.y * 0.5 + 0.5) * size.h;
            el2.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
            el2.style.opacity = "1";
          }
        };
        raf = requestAnimationFrame(frame);

        cleanup = () => {
          cancelAnimationFrame(raf);
          resizeObserver.disconnect();
          visibility.disconnect();
          wrap.removeEventListener("pointermove", onMove);
          wrap.removeEventListener("pointerleave", onLeave);
          built.dispose();
          renderer.dispose();
        };
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [figures, signText, dark]);

  if (failed) return null;
  return (
    <div className="space-y-3">
      <div
        ref={wrapRef}
        className="relative h-[420px] overflow-hidden rounded-md border bg-muted/30"
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={t("reportEvac.scene.aria", { count: people.toLocaleString(lang) })}
          className="absolute inset-0 block h-full w-full"
        />
        <div ref={gateRef} className={PILL}>
          <span className="text-muted-foreground">{t("reportEvac.inside")}</span>
          <b className="tabular-nums text-foreground">{people.toLocaleString(lang)}</b>
        </div>
        <div ref={turnstilesRef} className={PILL}>
          <span className="text-muted-foreground">{t("reportEvac.scene.turnstiles")}</span>
        </div>
        <div ref={barriersRef} className={PILL}>
          <span className="text-muted-foreground">{t("reportEvac.scene.barriers")}</span>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("reportEvac.scene.ratio", { count: ratio.toLocaleString(lang) })}
      </p>
    </div>
  );
}

// The picture of the site, drawn in lines: a coin marked $1, the payout line that it falls through, and a net that
// catches it. A download of its own, as it brings three.js. It is decoration: every fact in it is also text.
import {
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Fog,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  RingGeometry,
  Scene,
  WebGLRenderer,
  type InterleavedBufferAttribute,
} from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

import { CAMERA, type Frame } from './frame';
import glyph from './glyph.json';
import { nextThrift, type Thrift } from './pace';

const INK = 0x07080b;
const CREAM = 0xf3efe6;
const AMBER = 0xffb43d;

const TURN = 2 * Math.PI;
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** From 0 at `a` to 1 at `b`, slow at both ends. */
const span = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** How the picture is meant to be right now. Asked for again before each frame. */
export interface Live {
  frame: Frame;
  /** See `Story`. */
  at: number;
  /** Go to `at` little by little. Otherwise be there at once, as when it follows the scrolling. */
  glides: boolean;
  /** Something else needs the processor. */
  paused: boolean;
}

export interface Picture {
  /** Puts the picture into `host`, which gets `data-ready` once there is something to see. */
  show: (host: HTMLElement, live: () => Live) => void;
  /** Something in `live` has changed. */
  update: () => void;
  hide: () => void;
  dispose: () => void;
}

/** Draws one moment. `null` where there is no WebGL. */
function studio(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
  if (!context) return null;
  const gl = new WebGLRenderer({ canvas, context });
  gl.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new Scene();
  scene.fog = new Fog(INK, 11, 24);
  const camera = new PerspectiveCamera(32, 1, 0.1, 60);

  const line = (color: number, linewidth: number, opacity = 1) =>
    new LineMaterial({ color, linewidth, opacity, transparent: opacity < 1, fog: true });
  // Hides the lines at the back of a coin.
  const skin = new MeshBasicMaterial({
    color: INK,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
    side: DoubleSide,
  });

  function coin(r: number, bright: LineMaterial, dim: LineMaterial) {
    const group = new Group();
    const depth = r * 0.17;
    const parts = 96;
    const [strong, faint]: [number[], number[]] = [[], []];
    const ring = (to: number[], radius: number, z: number) => {
      for (let i = 0; i < parts; i++) {
        const [a, b] = [(i / parts) * TURN, ((i + 1) / parts) * TURN];
        to.push(radius * Math.cos(a), radius * Math.sin(a), z, radius * Math.cos(b), radius * Math.sin(b), z);
      }
    };
    for (const side of [1, -1]) {
      ring(strong, r, side * depth);
      ring(faint, r * 0.86, side * depth);
      ring(strong, r * 0.83, side * depth * 0.8);
      const [size, z] = [r * 0.92, side * depth * 0.84];
      for (const contour of glyph) {
        contour.forEach(([x = 0, y = 0], i) => {
          const [nextX = 0, nextY = 0] = contour[(i + 1) % contour.length] ?? [];
          strong.push(side * x * size, y * size, z, side * nextX * size, nextY * size, z);
        });
      }
      const wall = new Mesh(new RingGeometry(r * 0.83, r, parts), skin);
      wall.position.z = side * depth;
      group.add(wall);
    }
    for (let i = 0; i < 72; i++) {
      const [x, y] = [r * Math.cos((i / 72) * TURN), r * Math.sin((i / 72) * TURN)];
      faint.push(x, y, depth, x, y, -depth);
    }
    group.add(new Mesh(new CylinderGeometry(r, r, depth * 1.6, parts).rotateX(Math.PI / 2), skin));
    group.add(new LineSegments2(new LineSegmentsGeometry().setPositions(strong), bright));
    group.add(new LineSegments2(new LineSegmentsGeometry().setPositions(faint), dim));
    scene.add(group);
    return group;
  }
  const hero = coin(1.25, line(CREAM, 2), line(CREAM, 1, 0.45));
  const others = (
    [
      [-1.9, 2.3, -4.5, 0.42],
      [2.6, 2.9, -5.5, 0.5],
      [3.1, 0.7, -3, 0.34],
      [-2.7, 0.4, -6, 0.36],
    ] as const
  ).map(([x, y, z, r], i) => ({ x, y, z, i, group: coin(r, line(CREAM, 1.2, 0.75), line(CREAM, 1, 0.25)) }));

  // The payout line: a dashed ring that the coin falls through.
  const dashes: number[] = [];
  for (let i = 0; i < 90; i += 2) {
    const [a, b] = [(i / 90) * TURN, ((i + 1) / 90) * TURN];
    dashes.push(2.1 * Math.cos(a), 0, 2.1 * Math.sin(a), 2.1 * Math.cos(b), 0, 2.1 * Math.sin(b));
  }
  const gateLine = line(AMBER, 2, 0.99);
  const gate = new LineSegments2(new LineSegmentsGeometry().setPositions(dashes), gateLine);
  scene.add(gate);

  // The net: two crossing sets of cords over a sheet that sags under the coin.
  const net = new LineSegments2(new LineSegmentsGeometry(), line(CREAM, 1, 0.42));
  net.frustumCulled = false;
  scene.add(net);
  /** The two ends of each piece of cord, seen from above. */
  let cords = new Float32Array();
  function weave(isWide: boolean, every: number) {
    const [count, pieces, reach] = [(isWide ? 50 : 34) / every, 48, isWide ? 14 : 9];
    const ends: number[] = [];
    for (let i = -count; i <= count; i++) {
      for (const way of [1, -1]) {
        for (let j = 0; j < pieces; j++) {
          const [a, b] = [(j / pieces) * 2 - 1, ((j + 1) / pieces) * 2 - 1];
          const [x, nextX] = [(i / count) * 2 + a, (i / count) * 2 + b];
          if (Math.max(Math.abs(x), Math.abs(nextX)) > 1.001) continue;
          ends.push(x * reach, way * a * reach, nextX * reach, way * b * reach);
        }
      }
    }
    cords = new Float32Array(ends);
    net.geometry.dispose();
    net.geometry = new LineSegmentsGeometry().setPositions(new Float32Array(ends.length * 1.5));
    (net.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute).data.setUsage(DynamicDrawUsage);
  }

  let frame: Frame | null = null;
  let every = 1;

  function fit(next: Frame) {
    if (next === frame) return;
    if (next.isWide !== frame?.isWide) weave(next.isWide, every);
    const { width, height, middle, angle } = (frame = next);
    gl.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = angle;
    camera.setViewOffset(width, height, 0, height / 2 - middle, width, height);
  }

  /** `t` in seconds. `px` and `py`: where the pointer is, from -0.5 to 0.5. */
  function draw(p: number, t: number, px: number, py: number) {
    if (!frame) return;
    const { isWide } = frame;
    const x = isWide ? 2.75 : 0;
    const floor = isWide ? -2.3 : -3.5;
    const fall = span(p, 0.45, 1.35);
    const settle = clamp((p - 1.3) / 0.6);
    const hit = span(p, 1.05, 1.42) * (1 + 0.5 * Math.sin(settle * Math.PI * 3) * (1 - settle));

    const up = (isWide ? 0.75 : -0.75) + Math.sin(t * 1.1) * 0.09;
    hero.position.set(x, mix(up, floor + 1.5 - 0.95 * hit, fall), 0);
    hero.rotation.set(
      mix(0.12, -0.55, span(p, 0.9, 1.5)) + py * 0.35,
      mix(-0.5 + Math.sin(t * 0.55) * 0.55, 0.25 + TURN, fall) + px * 0.7,
      mix(-0.12, 0.16, fall),
    );
    for (const { group, i, ...at } of others) {
      const sunk = span(p, 0.35 + i * 0.06, 1.2 + i * 0.06);
      const bob = Math.sin(t * 0.7 + i * 2) * 0.16;
      // On a phone they stay below the top of the coin, as the text ends there.
      group.position.set(x + at.x * (isWide ? 1 : 0.72), (isWide ? at.y - 0.4 : at.y * 0.42 - 1.85) + bob - sunk, at.z);
      group.rotation.set(0.25, t * (0.35 + i * 0.08) + i, 0.15);
    }

    gateLine.opacity = 0.99 * span(p, 0.12, 0.5) * (1 - span(p, 1.75, 2.2));
    gate.visible = gateLine.opacity > 0.01;
    gate.position.set(x, isWide ? -0.55 : -1.75, 0);
    gate.scale.setScalar(mix(1.5, 1, span(p, 0.12, 0.6)));

    const sheet = (cx: number, z: number) => {
      const far = cx * cx + z * z;
      return (
        floor +
        0.01225 * cx * cx +
        0.012 * z * z * (z < 0 ? 0.6 : -0.6) +
        Math.sin((cx + x) * 0.8 + t * 0.7) * Math.cos(z * 0.7 - t * 0.5) * 0.06 -
        (0.12 + hit * 1.05) * Math.exp(-far / 3.4) +
        0.05 * hit * Math.sin(Math.sqrt(far) * 2.4 - t * 3) * Math.exp(-far / 26)
      );
    };
    const { data } = net.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute;
    const to = data.array;
    let [endX, endZ, endY] = [NaN, NaN, 0];
    for (let i = 0, k = 0; i < cords.length; i += 4, k += 6) {
      const [ax = 0, az = 0, bx = 0, bz = 0] = [cords[i], cords[i + 1], cords[i + 2], cords[i + 3]];
      // Most pieces begin where the one before ended.
      const y = ax === endX && az === endZ ? endY : sheet(ax, az - 1.5);
      [endX, endZ, endY] = [bx, bz, sheet(bx, bz - 1.5)];
      to[k] = ax + x;
      to[k + 1] = y;
      to[k + 2] = az - 1.5;
      to[k + 3] = bx + x;
      to[k + 4] = endY;
      to[k + 5] = bz - 1.5;
    }
    data.needsUpdate = true;

    camera.position.set(px * 0.8, CAMERA.y - py * 0.5, CAMERA.z);
    camera.lookAt(0, 0, 0);
    gl.render(scene, camera);
  }

  return {
    fit,
    draw,
    /** Half as many cords. */
    simplify() {
      every = 2;
      if (frame) weave(frame.isWide, every);
    },
    dispose() {
      scene.traverse((one) => {
        if (!(one instanceof Mesh)) return;
        const { geometry, material } = one as Mesh<BufferGeometry, MeshBasicMaterial>;
        geometry.dispose();
        material.dispose();
      });
      gl.dispose();
      gl.forceContextLoss();
    },
  };
}

/** Units of `Story.at` per second. */
const SPEED = 0.66;

/** Makes the picture and keeps it moving while there is someone to see it. `null` where there is no WebGL. */
export function paint(): Picture | null {
  const canvas = document.createElement('canvas');
  const view = studio(canvas);
  if (!view) return null;

  let host: HTMLElement | null = null;
  let live: (() => Live) | null = null;
  let isOnScreen = false;
  let isLost = false;
  let loop = 0;
  let at: number | null = null;
  // Its own clock, which stands still when the picture does.
  let time = 0;
  let last = 0;
  /** The size of the frame that was drawn last. */
  let size = '';
  let thrift: Thrift = 0;
  let isTiming = true;
  let timed: number[] = [];
  const pointer = { x: 0, y: 0, toX: 0, toY: 0 };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const isStill = () => calm.matches || thrift === 3;

  /** Measures the first frames, and does less on a device that cannot keep up. */
  function pace(ms: number) {
    if (!isTiming) return;
    timed.push(ms);
    const next = nextThrift(timed, thrift);
    if (next === null) return;
    timed = [];
    isTiming = next !== thrift && next !== 3;
    if (next === 1 && thrift === 0) view?.simplify();
    thrift = next;
  }

  const sizeOf = ({ width, height }: Frame) => `${String(width)} ${String(height)}`;
  function moment(seconds: number) {
    if (!host || !live) return;
    const { frame, at: to, glides } = live();
    if (frame.width === 0 || frame.height === 0) return;
    if (at === null || !glides || isStill()) at = to;
    else at += Math.sign(to - at) * Math.min(Math.abs(to - at), seconds * SPEED);
    time += seconds;
    pointer.x += (pointer.toX - pointer.x) * 0.06;
    pointer.y += (pointer.toY - pointer.y) * 0.06;
    view?.fit(frame);
    size = sizeOf(frame);
    view?.draw(at, isStill() ? 9 : time, pointer.x, pointer.y);
    host.dataset.ready = 'yes';
  }

  function tick(now: number) {
    loop = requestAnimationFrame(tick);
    const ms = now - last;
    if (thrift === 2 && ms < 32) return;
    last = now;
    pace(ms);
    moment(Math.min(ms, 100) / 1000);
    if (isStill()) stop();
  }
  function stop() {
    cancelAnimationFrame(loop);
    loop = 0;
  }
  /** Starts or stops the motion, whichever is right now. */
  function update() {
    const isSeen = host !== null && isOnScreen && !document.hidden && !isLost && live?.().paused === false;
    if (!isSeen || isStill()) {
      stop();
      // Without motion, one frame shows each new state. A paused picture is drawn again only when its frame has another
      // size, as on a phone that is turned: it would be stretched.
      const now = live?.();
      const isStretched = isOnScreen && !isLost && now?.paused === true && size !== '' && size !== sizeOf(now.frame);
      if (isSeen || isStretched)
        loop = requestAnimationFrame(() => {
          loop = 0;
          moment(0);
        });
    } else if (!loop) {
      timed = [];
      last = performance.now();
      loop = requestAnimationFrame(tick);
    }
  }

  const seen = new IntersectionObserver((entries) => {
    isOnScreen = entries.at(-1)?.isIntersecting ?? false;
    update();
  });
  const gone = new AbortController();
  const { signal } = gone;
  const follow = ({ clientX, clientY, pointerType }: PointerEvent) => {
    if (pointerType !== 'mouse' || isStill()) return;
    [pointer.toX, pointer.toY] = [clientX / innerWidth - 0.5, clientY / innerHeight - 0.5];
  };
  addEventListener('pointermove', follow, { signal, passive: true });
  document.addEventListener('visibilitychange', update, { signal });
  calm.addEventListener('change', update, { signal });
  canvas.addEventListener(
    'webglcontextlost',
    (event) => {
      // Lets the browser give it back later. Until then the still picture shows.
      event.preventDefault();
      isLost = true;
      delete host?.dataset.ready;
      update();
    },
    { signal },
  );
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      isLost = false;
      update();
    },
    { signal },
  );

  function hide() {
    stop();
    seen.disconnect();
    canvas.remove();
    delete host?.dataset.ready;
    host = live = null;
    isOnScreen = false;
  }
  return {
    show(next, read) {
      hide();
      [host, live] = [next, read];
      next.append(canvas);
      seen.observe(next);
      // Taking over from the page before, without a moment of the still picture.
      if (at !== null && !isLost) moment(0);
    },
    update,
    hide,
    dispose() {
      hide();
      gone.abort();
      view.dispose();
    },
  };
}

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildSportsModel } from './buildSportsModels';
import { ModelPreset } from '../../types/store';

interface ArenaHeroCanvasProps {
  /** Scroll progress 0..1 driving subtle camera travel through the stadium arena */
  scrollProgress?: number;
}

/**
 * Full-screen 3D Sports Arena environment for the homepage hero.
 * Features stadium floodlight cones, an illuminated turf/court grid,
 * floating PBR sports equipment, pointer parallax, and graceful fallback
 * to the high-resolution studio arena backdrop if WebGL is unavailable.
 */
export const ArenaHeroCanvas: React.FC<ArenaHeroCanvasProps> = ({ scrollProgress = 0 }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollRef = useRef(scrollProgress);
  const [webglReady, setWebglReady] = useState(false);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    scrollRef.current = scrollProgress;
  }, [scrollProgress]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setFallback(true);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x050507, 0.045);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
    roomEnv.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
    camera.position.set(0, 1.1, 10.5);

    // Stadium Lighting
    const ambient = new THREE.AmbientLight(0x9ea8c7, 0.35);
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.1);
    keyLight.position.set(4, 9, 6);
    const voltRim = new THREE.PointLight(0xc8ff00, 14, 24);
    voltRim.position.set(-5.5, 3.2, 2.5);
    const blazeRim = new THREE.PointLight(0xff5a1f, 9, 22);
    blazeRim.position.set(6, -1.5, 1.5);
    const coolTop = new THREE.SpotLight(0xa5d8ff, 35, 34, Math.PI / 5, 0.65);
    coolTop.position.set(0, 12, -2);
    scene.add(ambient, keyLight, voltRim, blazeRim, coolTop);

    // Volumetric stadium floodlight cones
    const beamGeo = new THREE.ConeGeometry(4.4, 16, 32, 1, true);
    const beamMatL = new THREE.MeshBasicMaterial({
      color: 0xc8ff00,
      transparent: true,
      opacity: 0.032,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const beamMatR = new THREE.MeshBasicMaterial({
      color: 0xe4e4e7,
      transparent: true,
      opacity: 0.036,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const beamL = new THREE.Mesh(beamGeo, beamMatL);
    beamL.position.set(-5.5, 5.5, -5);
    beamL.rotation.z = -0.38;
    const beamR = new THREE.Mesh(beamGeo, beamMatR);
    beamR.position.set(5.5, 5.5, -5);
    beamR.rotation.z = 0.38;
    scene.add(beamL, beamR);

    // Subtle Arena Court Grid
    const grid = new THREE.GridHelper(48, 36, 0x262632, 0x13131b);
    grid.position.y = -3.4;
    if (Array.isArray(grid.material)) {
      grid.material.forEach((m) => {
        m.transparent = true;
        m.opacity = 0.55;
      });
    } else {
      grid.material.transparent = true;
      grid.material.opacity = 0.55;
    }
    scene.add(grid);

    // Floating 3D Sports Equipment Constellation
    interface Floater {
      mesh: THREE.Group;
      basePos: THREE.Vector3;
      rotSpeed: THREE.Vector3;
      bobPhase: number;
      bobAmp: number;
    }

    const specs: Array<{
      preset: ModelPreset;
      pos: [number, number, number];
      scale: number;
      rot: [number, number, number];
      speed: [number, number, number];
      accent: string;
    }> = [
      { preset: 'football', pos: [-4.2, 1.35, -1.2], scale: 0.92, rot: [0.3, 0.4, 0], speed: [0.18, 0.32, 0.08], accent: '#C8FF00' },
      { preset: 'basketball', pos: [4.35, 1.15, -1.4], scale: 0.88, rot: [-0.2, 0.6, 0.1], speed: [0.15, -0.28, 0.1], accent: '#FF5A1F' },
      { preset: 'cricket-bat', pos: [-3.4, -1.35, -0.6], scale: 0.9, rot: [0.15, 0.5, -0.25], speed: [0.08, 0.24, 0.05], accent: '#C8FF00' },
      { preset: 'dumbbell', pos: [3.65, -1.45, -0.4], scale: 0.84, rot: [0.25, -0.4, 0.2], speed: [0.14, 0.2, -0.08], accent: '#E4E4E7' },
      { preset: 'running-shoe', pos: [0.15, 2.35, -3.5], scale: 0.85, rot: [0.1, -0.3, 0.08], speed: [0.06, 0.18, 0.04], accent: '#C8FF00' },
    ];

    const floaters: Floater[] = specs.map((s, idx) => {
      const m = buildSportsModel(s.preset, s.accent);
      m.scale.setScalar(s.scale);
      m.position.set(...s.pos);
      m.rotation.set(...s.rot);
      scene.add(m);
      return {
        mesh: m,
        basePos: new THREE.Vector3(...s.pos),
        rotSpeed: new THREE.Vector3(...s.speed),
        bobPhase: idx * 1.3,
        bobAmp: 0.22 + (idx % 2) * 0.08,
      };
    });

    // Subtle Arena Dust Particles
    const particleCount = 160;
    const pGeo = new THREE.BufferGeometry();
    const pPos = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i++) {
      pPos[i * 3] = (Math.random() - 0.5) * 20;
      pPos[i * 3 + 1] = (Math.random() - 0.5) * 12;
      pPos[i * 3 + 2] = (Math.random() - 0.5) * 14 - 2;
    }
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    const particles = new THREE.Points(
      pGeo,
      new THREE.PointsMaterial({ color: 0xc8ff00, size: 0.045, transparent: true, opacity: 0.42 }),
    );
    scene.add(particles);

    let pointerX = 0;
    let pointerY = 0;
    let targetPX = 0;
    let targetPY = 0;
    let visible = true;
    let raf = 0;
    let dead = false;

    const resize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      // Pull camera back slightly on narrow mobile viewports so objects frame the edges
      const isNarrow = w < 768;
      floaters.forEach((f, idx) => {
        const orig = specs[idx].pos;
        f.basePos.set(orig[0] * (isNarrow ? 0.62 : 1), orig[1] * (isNarrow ? 1.08 : 1), orig[2] - (isNarrow ? 1.8 : 0));
      });
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      targetPX = (e.clientX / window.innerWidth - 0.5) * 2;
      targetPY = (e.clientY / window.innerHeight - 0.5) * 2;
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      dead = true;
      setFallback(true);
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        if (visible && !raf && !dead) {
          last = performance.now();
          raf = requestAnimationFrame(tick);
        }
      },
      { threshold: 0.01 },
    );
    io.observe(container);

    if (window.matchMedia('(hover: hover)').matches) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
    }

    let last = performance.now();
    const tick = (now: number) => {
      raf = 0;
      if (dead) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const rm = reduceMotion.matches;
      const t = now * 0.001;

      pointerX += (targetPX - pointerX) * Math.min(1, dt * 4);
      pointerY += (targetPY - pointerY) * Math.min(1, dt * 4);

      const sp = scrollRef.current;
      const camZ = 10.5 - sp * 3.8;
      const camY = 1.1 - sp * 1.4 + (rm ? 0 : Math.sin(t * 0.35) * 0.14) - pointerY * 0.35;
      const camX = (rm ? 0 : Math.cos(t * 0.28) * 0.38) + pointerX * 0.55;

      camera.position.set(camX, camY, camZ);
      camera.lookAt(0, 0.1 - sp * 0.8, -2);

      if (!rm) {
        floaters.forEach((f) => {
          f.mesh.rotation.x += f.rotSpeed.x * dt;
          f.mesh.rotation.y += f.rotSpeed.y * dt;
          f.mesh.rotation.z += f.rotSpeed.z * dt;
          f.mesh.position.set(
            f.basePos.x,
            f.basePos.y + Math.sin(t * 0.9 + f.bobPhase) * f.bobAmp,
            f.basePos.z,
          );
        });
        particles.rotation.y = t * 0.025;
      } else {
        floaters.forEach((f) => {
          f.mesh.position.copy(f.basePos);
        });
      }

      renderer.render(scene, camera);
      if (visible && !rm) {
        raf = requestAnimationFrame(tick);
      }
    };

    if (!dead) {
      renderer.compile(scene, camera);
      setWebglReady(true);
      raf = requestAnimationFrame(tick);
    }

    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      renderer.dispose();
    };
  }, []);

  return (
    <div ref={containerRef} className="absolute inset-0 overflow-hidden bg-[#060913]">
      {/* Studio Stadium Backdrop Layer */}
      <img
        src="/images/hero-arena.jpg"
        alt=""
        aria-hidden="true"
        className="absolute inset-0 h-full w-full object-cover opacity-55 contrast-110 transition-opacity duration-700"
      />
      {/* Dual-tone Arena Rim Lighting (Electric Cyan + Signature Volt) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_70%_55%_at_76%_24%,rgba(56,189,248,0.22),transparent_68%),radial-gradient(ellipse_60%_50%_at_18%_72%,rgba(200,255,0,0.12),transparent_65%)]"
      />
      {/* Interactive Three.js 3D Sports Arena Layer */}
      {!fallback && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 h-full w-full transition-opacity duration-1000 ${
            webglReady ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
      {/* Edge-blend vignette & bottom seam melt into midnight obsidian */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_25%,rgba(6,9,19,0.78)_88%,#060913_100%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[#060913] via-[#060913]/80 to-transparent"
      />
    </div>
  );
};

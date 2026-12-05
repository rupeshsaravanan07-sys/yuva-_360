import * as THREE from 'three';
import { ModelPreset } from '../../types/store';

/**
 * Builds crisp, physically-based procedural 3D sports equipment meshes
 * so every product has an interactive 360-degree 3D representation even before
 * custom `.glb` assets are uploaded in Phase 4.
 */
export function buildSportsModel(preset: ModelPreset, accentHex = '#C8FF00'): THREE.Group {
  const group = new THREE.Group();
  const accent = new THREE.Color(accentHex);

  const matteCarbon = new THREE.MeshStandardMaterial({
    color: 0x16171d,
    roughness: 0.42,
    metalness: 0.35,
  });
  const satinMetal = new THREE.MeshStandardMaterial({
    color: 0xd4d4d8,
    roughness: 0.22,
    metalness: 0.92,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accent,
    roughness: 0.35,
    metalness: 0.2,
    emissive: accent,
    emissiveIntensity: 0.18,
  });

  switch (preset) {
    case 'football': {
      const ball = new THREE.Mesh(
        new THREE.IcosahedronGeometry(1, 3),
        new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.48, metalness: 0.15 }),
      );
      group.add(ball);

      // Thermally bonded seam geometry rings
      const seamMat = new THREE.MeshStandardMaterial({
        color: 0xe4e4e7,
        roughness: 0.3,
        metalness: 0.6,
      });
      const ringA = new THREE.Mesh(new THREE.TorusGeometry(1.004, 0.018, 12, 64), accentMat);
      const ringB = new THREE.Mesh(new THREE.TorusGeometry(1.004, 0.015, 12, 64), seamMat);
      ringB.rotation.x = Math.PI / 2;
      const ringC = new THREE.Mesh(new THREE.TorusGeometry(1.004, 0.015, 12, 64), seamMat);
      ringC.rotation.y = Math.PI / 2;
      const ringD = new THREE.Mesh(new THREE.TorusGeometry(1.004, 0.012, 12, 64), accentMat);
      ringD.rotation.set(Math.PI / 4, Math.PI / 4, 0);
      group.add(ringA, ringB, ringC, ringD);

      // Geodesic pentagon panel accents
      const panelGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.03, 5);
      const dirs = [
        [0, 1, 0],
        [0, -1, 0],
        [0.89, 0.45, 0],
        [-0.89, 0.45, 0],
        [0, 0.45, 0.89],
        [0, 0.45, -0.89],
        [0.65, -0.5, 0.56],
        [-0.65, -0.5, -0.56],
      ];
      dirs.forEach(([x, y, z], idx) => {
        const v = new THREE.Vector3(x, y, z).normalize();
        const panel = new THREE.Mesh(panelGeo, idx % 3 === 0 ? accentMat : satinMetal);
        panel.position.copy(v).multiplyScalar(0.99);
        panel.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v);
        group.add(panel);
      });
      break;
    }

    case 'basketball': {
      const leather = new THREE.MeshStandardMaterial({
        color: 0xc2491d,
        roughness: 0.68,
        metalness: 0.06,
      });
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), leather);
      group.add(sphere);

      const channelMat = new THREE.MeshStandardMaterial({
        color: 0x101014,
        roughness: 0.55,
        metalness: 0.1,
      });
      const eq = new THREE.Mesh(new THREE.TorusGeometry(1.002, 0.02, 10, 72), channelMat);
      eq.rotation.x = Math.PI / 2;
      const mer = new THREE.Mesh(new THREE.TorusGeometry(1.002, 0.02, 10, 72), channelMat);
      const curveL = new THREE.Mesh(new THREE.TorusGeometry(0.84, 0.018, 10, 64), channelMat);
      curveL.position.x = 0.54;
      curveL.rotation.y = Math.PI / 2;
      const curveR = new THREE.Mesh(new THREE.TorusGeometry(0.84, 0.018, 10, 64), channelMat);
      curveR.position.x = -0.54;
      curveR.rotation.y = Math.PI / 2;
      group.add(eq, mer, curveL, curveR);
      break;
    }

    case 'cricket-bat': {
      const willow = new THREE.MeshStandardMaterial({
        color: 0xd9b98c,
        roughness: 0.44,
        metalness: 0.04,
      });
      // Blade
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.55, 0.11), willow);
      blade.position.y = -0.25;
      // Spine ridge on back
      const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 1.48, 4), willow);
      spine.rotation.y = Math.PI / 4;
      spine.position.set(0, -0.24, -0.05);
      // Shoulders / splice
      const splice = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.18, 0.1), matteCarbon);
      splice.position.y = 0.56;
      // Handle
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.78, 24), matteCarbon);
      handle.position.y = 1.0;
      // Grip bands
      for (let i = 0; i < 4; i++) {
        const band = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.008, 8, 24), accentMat);
        band.rotation.x = Math.PI / 2;
        band.position.y = 0.74 + i * 0.16;
        group.add(band);
      }
      // Toe guard
      const toe = new THREE.Mesh(new THREE.BoxGeometry(0.425, 0.06, 0.12), matteCarbon);
      toe.position.y = -1.03;

      // Companion leather cricket ball
      const ballMat = new THREE.MeshStandardMaterial({
        color: 0x8f1822,
        roughness: 0.34,
        metalness: 0.12,
      });
      const cBall = new THREE.Mesh(new THREE.SphereGeometry(0.16, 32, 32), ballMat);
      cBall.position.set(0.42, -0.78, 0.18);
      const stitch = new THREE.Mesh(
        new THREE.TorusGeometry(0.162, 0.01, 8, 40),
        new THREE.MeshStandardMaterial({ color: 0xf4f4f5, roughness: 0.7 }),
      );
      stitch.position.copy(cBall.position);
      stitch.rotation.set(0.6, 0.4, 0.2);

      group.add(blade, spine, splice, handle, toe, cBall, stitch);
      group.rotation.z = -0.22;
      break;
    }

    case 'badminton-racket':
    case 'tennis-racket': {
      const isTennis = preset === 'tennis-racket';
      const headW = isTennis ? 0.54 : 0.42;
      const headH = isTennis ? 0.68 : 0.56;
      const frameCurve = new THREE.EllipseCurve(0, 0, headW, headH, 0, Math.PI * 2, false, 0);
      const pts = frameCurve.getPoints(64).map((p) => new THREE.Vector3(p.x, p.y + 0.52, 0));
      const path = new THREE.CatmullRomCurve3(pts, true);
      const frameMesh = new THREE.Mesh(
        new THREE.TubeGeometry(path, 64, isTennis ? 0.036 : 0.024, 12, true),
        matteCarbon,
      );
      group.add(frameMesh);

      // Accent rim trim
      const rimMesh = new THREE.Mesh(
        new THREE.TorusGeometry(headW * 0.98, 0.008, 8, 48),
        accentMat,
      );
      rimMesh.scale.set(1, headH / headW, 1);
      rimMesh.position.y = 0.52;
      group.add(rimMesh);

      // String bed
      const stringMat = new THREE.MeshStandardMaterial({
        color: isTennis ? 0xe4e4e7 : accent,
        roughness: 0.4,
        metalness: 0.2,
        transparent: true,
        opacity: 0.72,
      });
      for (let i = -5; i <= 5; i++) {
        const x = (i / 6) * headW * 0.92;
        const h = Math.sqrt(Math.max(0.05, 1 - (x / headW) ** 2)) * headH * 1.92;
        const vStr = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, h, 6), stringMat);
        vStr.position.set(x, 0.52, 0);
        group.add(vStr);
      }
      for (let j = -6; j <= 6; j++) {
        const y = (j / 7) * headH * 0.92;
        const w = Math.sqrt(Math.max(0.05, 1 - (y / headH) ** 2)) * headW * 1.92;
        const hStr = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, w, 6), stringMat);
        hStr.rotation.z = Math.PI / 2;
        hStr.position.set(0, 0.52 + y, 0);
        group.add(hStr);
      }

      // Throat / Y-joint & shaft
      if (isTennis) {
        const lArm = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.34, 10), matteCarbon);
        lArm.position.set(-0.11, -0.14, 0);
        lArm.rotation.z = -0.34;
        const rArm = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.34, 10), matteCarbon);
        rArm.position.set(0.11, -0.14, 0);
        rArm.rotation.z = 0.34;
        group.add(lArm, rArm);
      } else {
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.016, 0.64, 12), matteCarbon);
        shaft.position.y = -0.34;
        group.add(shaft);
      }

      // Handle
      const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.044, 0.52, 16), matteCarbon);
      grip.position.y = isTennis ? -0.54 : -0.84;
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.04, 16), accentMat);
      cap.position.y = isTennis ? -0.81 : -1.11;
      group.add(grip, cap);
      group.rotation.z = -0.18;
      break;
    }

    case 'dumbbell': {
      // Knurled steel handle
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.5, 24), satinMetal);
      bar.rotation.z = Math.PI / 2;
      group.add(bar);

      // Left & Right Hex Heads
      const headGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.38, 6);
      const collarGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.08, 16);
      [-1, 1].forEach((dir) => {
        const head = new THREE.Mesh(headGeo, matteCarbon);
        head.rotation.z = Math.PI / 2;
        head.position.x = dir * 0.62;
        const collar = new THREE.Mesh(collarGeo, accentMat);
        collar.rotation.z = Math.PI / 2;
        collar.position.x = dir * 0.39;
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.04, 6), satinMetal);
        cap.rotation.z = Math.PI / 2;
        cap.position.x = dir * 0.82;
        group.add(head, collar, cap);
      });
      group.rotation.y = 0.35;
      group.rotation.x = 0.2;
      break;
    }

    case 'running-shoe': {
      // Sleek sculpted aerodynamic midsole + upper + carbon plate silhouette
      const soleShape = new THREE.Shape();
      soleShape.moveTo(-1.05, -0.18);
      soleShape.quadraticCurveTo(-0.4, -0.32, 0.35, -0.24);
      soleShape.quadraticCurveTo(0.95, -0.16, 1.1, -0.02);
      soleShape.quadraticCurveTo(0.95, 0.09, 0.45, 0.06);
      soleShape.quadraticCurveTo(-0.35, 0.08, -1.0, 0.14);
      soleShape.closePath();

      const midsoleGeo = new THREE.ExtrudeGeometry(soleShape, {
        depth: 0.56,
        bevelEnabled: true,
        bevelThickness: 0.07,
        bevelSize: 0.06,
        bevelSegments: 4,
      });
      midsoleGeo.center();
      const midsole = new THREE.Mesh(
        midsoleGeo,
        new THREE.MeshStandardMaterial({ color: 0xededed, roughness: 0.45, metalness: 0.05 }),
      );
      midsole.position.y = -0.22;

      // Carbon plate visible sliver
      const plate = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.03, 0.58), accentMat);
      plate.position.set(0.02, -0.24, 0);
      plate.rotation.z = 0.06;

      // Upper sculpted vamp & heel counter
      const upper = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.52, 0.52), matteCarbon);
      upper.position.set(-0.08, 0.12, 0);
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.45, 24), matteCarbon);
      collar.position.set(-0.56, 0.32, 0);
      const heelClip = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.025, 10, 28, Math.PI), accentMat);
      heelClip.position.set(-0.78, 0.08, 0);
      heelClip.rotation.y = Math.PI / 2;

      group.add(midsole, plate, upper, collar, heelClip);
      group.rotation.y = -0.25;
      break;
    }

    case 'sport-flask': {
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.36, 1.45, 36), matteCarbon);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.385, 0.02, 12, 36), accentMat);
      rim.rotation.x = Math.PI / 2;
      rim.position.y = 0.52;
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.36, 0.22, 32), satinMetal);
      neck.position.y = 0.82;
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.22, 24), matteCarbon);
      cap.position.y = 1.02;
      const loop = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.024, 10, 24), accentMat);
      loop.position.set(0, 1.18, 0);
      group.add(body, rim, neck, cap, loop);
      break;
    }
  }

  return group;
}

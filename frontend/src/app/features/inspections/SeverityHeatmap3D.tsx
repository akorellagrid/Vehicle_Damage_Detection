import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { ContactShadows, OrbitControls, useGLTF } from "@react-three/drei";
import type { DetectionWithBBox } from "../../lib/api";
import { DamageSummaryPanel } from "./DamageSummaryPanel";
import { SEV, sevForPart, type SevLevel } from "./severity";

// ── Zone classification, calibrated to public/models/car.glb's actual geometry ──
// Model convention: x: +left / -right   y: up   z: +front / -rear (all node transforms are
// identity — vertex positions are baked in this space already, so no local/world conversion needed)

function classifyBodyZone(p: { x: number; y: number; z: number }): string | null {
  const { x, y, z } = p;
  if (y > 1.0 && z >= -0.95 && z <= 0.55) return "roof_panel";
  if (z >= 1.5) return "front_bumper";
  if (z <= -1.45) return "rear_bumper";
  if (z > 0.55 && z < 1.5) {
    if (y >= 0.58) return "hood";
    return x >= 0 ? "left_fender" : "right_fender";
  }
  if (z > -1.45 && z <= -0.85) {
    return y >= 0.58 ? "trunk_lid" : null;
  }
  if (z > -0.85 && z < 0.55) {
    if (z >= -0.02) return x >= 0 ? "front_left_door" : "front_right_door";
    return x >= 0 ? "rear_left_door" : "rear_right_door";
  }
  return null;
}

function classifyGlassZone(z: number): string | null {
  if (z > 0.05) return "windshield";
  if (z < -0.55) return "rear_windshield";
  return null;
}

function classifyHeadlightZone(x: number): string | null {
  return x > 0.05 ? "left_headlight" : x < -0.05 ? "right_headlight" : null;
}

// Mesh names from the glTF, grouped by role.
const SHELL_MESH = "NormalCar1_Cube012-Mesh";
const GLASS_MESH = "NormalCar1_Cube012-Mesh_1";
const TRIM_HEADLIGHT_MESH = "NormalCar1_Cube012-Mesh_4";
const PASSTHROUGH_MESHES = ["NormalCar1_Cube012-Mesh_2", "NormalCar1_Cube012-Mesh_3", "NormalCar1_Cube012-Mesh_5"];
const WHEEL_GROUPS = ["NormalCar1_BackWheels_Cube011", "NormalCar1_FrontLeftWheel_Cube007", "NormalCar1_FrontRightWheel_Cube008"];

function paintByZone(mesh: THREE.Mesh, classify: (p: THREE.Vector3) => string | null, detections: DetectionWithBBox[], hovered: string | null) {
  const baseColor = mesh.userData.baseColor as THREE.Color;
  const posAttr = mesh.geometry.attributes.position;
  const colorAttr = mesh.geometry.attributes.color as THREE.BufferAttribute;
  const arr = colorAttr.array as Float32Array;
  const p = new THREE.Vector3();
  const c = new THREE.Color();
  for (let i = 0; i < posAttr.count; i++) {
    p.fromBufferAttribute(posAttr, i);
    const zone = classify(p);
    const sev = zone ? sevForPart(detections, zone) : "none";
    if (sev === "none") {
      c.copy(baseColor);
    } else {
      const alpha = hovered === zone ? 1 : 0.92;
      c.copy(baseColor).lerp(new THREE.Color(SEV[sev].dot), alpha);
    }
    arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
  }
  colorAttr.needsUpdate = true;
}

interface CarMeshes {
  shell?: THREE.Mesh;
  glass?: THREE.Mesh;
  headlightTrim?: THREE.Mesh;
  passthrough: THREE.Mesh[];
  wheelGroups: THREE.Object3D[];
}

function useCarMeshes(scene: THREE.Group): CarMeshes {
  return useMemo(() => {
    function cloneNamed(name: string): THREE.Mesh | undefined {
      const found = scene.getObjectByName(name) as THREE.Mesh | undefined;
      if (!found) return undefined;
      const mesh = found.clone();
      mesh.geometry = found.geometry.clone();
      const mat = (found.material as THREE.MeshStandardMaterial).clone();
      const baseColor = mat.color.clone();
      mat.color.set(0xffffff);
      mat.vertexColors = true;
      mesh.material = mat;
      mesh.userData.baseColor = baseColor;
      const count = mesh.geometry.attributes.position.count;
      const colorArr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        colorArr[i * 3] = baseColor.r; colorArr[i * 3 + 1] = baseColor.g; colorArr[i * 3 + 2] = baseColor.b;
      }
      mesh.geometry.setAttribute("color", new THREE.BufferAttribute(colorArr, 3));
      return mesh;
    }

    const shell = cloneNamed(SHELL_MESH);
    const glass = cloneNamed(GLASS_MESH);
    const headlightTrim = cloneNamed(TRIM_HEADLIGHT_MESH);
    const passthrough = PASSTHROUGH_MESHES
      .map((n) => scene.getObjectByName(n) as THREE.Mesh | undefined)
      .filter((m): m is THREE.Mesh => !!m);
    const wheelGroups = WHEEL_GROUPS
      .map((n) => scene.getObjectByName(n))
      .filter((g): g is THREE.Object3D => !!g)
      .map((g) => {
        const cloned = g.clone(true);
        cloned.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh) {
            m.geometry = m.geometry.clone();
            const mat = (m.material as THREE.MeshStandardMaterial).clone();
            mat.userData.baseColor = mat.color.clone();
            m.material = mat;
          }
        });
        return cloned;
      });

    return { shell, glass, headlightTrim, passthrough, wheelGroups };
  }, [scene]);
}

interface CarBodyProps {
  detections: DetectionWithBBox[];
  hovered: string | null;
  onHoverPart: (part: string | null) => void;
  dragging: React.MutableRefObject<boolean>;
}

function CarBody({ detections, hovered, onHoverPart, dragging }: CarBodyProps) {
  const { scene } = useGLTF("/models/car.glb");
  const meshes = useCarMeshes(scene);
  const lastZoneRef = useRef<string | null>(null);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    if (meshes.shell) paintByZone(meshes.shell, classifyBodyZone, detections, hovered);
    if (meshes.glass) paintByZone(meshes.glass, (p) => classifyGlassZone(p.z), detections, hovered);
    if (meshes.headlightTrim) paintByZone(meshes.headlightTrim, (p) => classifyHeadlightZone(p.x), detections, hovered);

    const tireSev = sevForPart(detections, "tire");
    for (const g of meshes.wheelGroups) {
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const mat = m.material as THREE.MeshStandardMaterial;
        const base = mat.userData.baseColor as THREE.Color;
        if (tireSev === "none") {
          mat.color.copy(base);
        } else {
          const alpha = hovered === "tire" ? 1 : 0.92;
          mat.color.copy(base).lerp(new THREE.Color(SEV[tireSev].dot), alpha);
        }
      });
    }
    // Demand frameloop: request a render so the repaint/hover colours show.
    invalidate();
  }, [meshes, detections, hovered, invalidate]);

  function handlePointerMove(classify: (p: THREE.Vector3) => string | null) {
    return (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      if (dragging.current) return;   // don't re-render the scene mid-orbit (prevents shake)
      const zone = classify(e.point);
      if (zone !== lastZoneRef.current) {
        lastZoneRef.current = zone;
        onHoverPart(zone);
      }
    };
  }
  function handlePointerOut() {
    return (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      lastZoneRef.current = null;
      onHoverPart(null);
    };
  }

  return (
    <group>
      {meshes.shell && (
        <primitive object={meshes.shell}
          onPointerMove={handlePointerMove(classifyBodyZone)}
          onPointerOut={handlePointerOut()}
        />
      )}
      {meshes.glass && (
        <primitive object={meshes.glass}
          onPointerMove={handlePointerMove((p) => classifyGlassZone(p.z))}
          onPointerOut={handlePointerOut()}
        />
      )}
      {meshes.headlightTrim && (
        <primitive object={meshes.headlightTrim}
          onPointerMove={handlePointerMove((p) => classifyHeadlightZone(p.x))}
          onPointerOut={handlePointerOut()}
        />
      )}
      {meshes.passthrough.map((m, i) => <primitive key={`pt-${i}`} object={m} />)}
      {meshes.wheelGroups.map((g, i) => (
        <primitive key={`wheel-${i}`} object={g}
          onPointerOver={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); lastZoneRef.current = "tire"; onHoverPart("tire"); }}
          onPointerOut={handlePointerOut()}
        />
      ))}
    </group>
  );
}
useGLTF.preload("/models/car.glb");

interface SeverityHeatmap3DProps {
  detections: DetectionWithBBox[];
}

export function SeverityHeatmap3D({ detections }: SeverityHeatmap3DProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  const dragging = useRef(false);
  const dets = useMemo(() => detections, [detections]);

  return (
    <div style={{ display: "flex", gap: "24px", alignItems: "flex-start", flexWrap: "wrap", fontFamily: "'Inter', system-ui, sans-serif" }}>
      {/* Smaller flex-basis + max-width so the canvas doesn't balloon (car stays
          filled, not floating in empty space) and the summary reliably sits
          beside it instead of wrapping below at common widths. */}
      <div style={{ flex: "1 1 280px", minWidth: "260px", maxWidth: "560px" }}>

        {/* Severity legend pills */}
        <div style={{ display: "flex", gap: "5px", marginBottom: "12px", flexWrap: "wrap" }}>
          {(["minor", "moderate", "severe"] as SevLevel[]).map((s) => (
            <div key={s} style={{
              display: "flex", alignItems: "center", gap: "5px",
              padding: "3px 10px", borderRadius: "20px",
              background: SEV[s].bg, border: `1px solid ${SEV[s].border}`,
            }}>
              <div style={{ width: "6px", height: "6px", borderRadius: "50%", background: SEV[s].dot }} />
              <span style={{ fontSize: "10px", fontWeight: 600, color: SEV[s].textColor }}>{SEV[s].label}</span>
            </div>
          ))}
        </div>

        <div style={{
          position: "relative", width: "100%", height: "360px", borderRadius: "12px",
          background: "linear-gradient(160deg, #eef2f8 0%, #e3e9f1 60%, #dbe2ec 100%)",
          border: "1px solid #cfd8e3", overflow: "hidden",
        }}>
          {/* resize.offsetSize: measure via integer offsetWidth/Height instead of
              the fractional bounding rect. The app shell's zoom (1.12) produces
              sub-pixel widths that make the default observer oscillate → the canvas
              "shakes". Integer sizing removes the feedback loop at any width. */}
          <Canvas frameloop="demand" resize={{ offsetSize: true }} camera={{ position: [3.7, 2.1, 3.7], fov: 38 }} dpr={[1, 2]} gl={{ antialias: true }}>
            <ambientLight intensity={0.9} />
            <directionalLight position={[5, 6, 4]} intensity={1.2} castShadow />
            <directionalLight position={[-5, 3, -4]} intensity={0.4} />
            <CarBody detections={dets} hovered={hovered} onHoverPart={setHovered} dragging={dragging} />
            <ContactShadows position={[0, 0.01, 0]} opacity={0.35} scale={6} blur={2} far={2} frames={1} />
            <OrbitControls
              makeDefault
              enableDamping={false}
              enablePan={false}
              minDistance={3}
              maxDistance={8}
              maxPolarAngle={Math.PI / 2.05}
              onStart={() => { dragging.current = true; setHovered(null); }}
              onEnd={() => { dragging.current = false; }}
            />
          </Canvas>
        </div>

        <p style={{ fontSize: "10px", color: "#685D54", marginTop: "8px" }}>
          Drag to rotate, scroll to zoom — hover a colored panel to inspect that damage.
        </p>
      </div>

      {/* ── Right: damage summary ─────────────────────────────────────────────── */}
      <DamageSummaryPanel detections={dets} hovered={hovered} onHoverPart={setHovered} />
    </div>
  );
}

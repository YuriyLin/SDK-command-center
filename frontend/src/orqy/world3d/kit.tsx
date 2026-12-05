// ORQY 3D 組件庫：全部是程序化低面數模型（沒有外部貼圖或模型檔）。
// 座標沿用 layout.ts 的 (x, y) 地面座標，z 是高度；Three.js 裡對應 X、Z、Y。
import { useMemo } from "react";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";

export const PAL = {
  ink: "#0F243B", teal: "#5E8E90", cyan: "#8FA7AE", taupe: "#C7B9AC", fog: "#F5F2EE",
  amber: "#C9983F", red: "#B2574F", green: "#5E8A6B",
  ground: "#E7E1D8", road: "#B7B0A6", wall: "#EDE7DF", wallDark: "#D6CCC0", glass: "#9DB4BA",
};

export function shade(hex: string, k: number) {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s, Math.min(1, Math.max(0, hsl.l + k)));
  return `#${c.getHexString()}`;
}

type V3 = [number, number, number];

/** 以地面角落 (x,y)、高度 z 放一個長方體；size = [寬 x, 深 y, 高 z] */
export function Block({ at, size, color, emissive, emissiveIntensity = 0, opacity = 1, cast, receive = true, rough = 0.82, metal = 0 }: {
  at: V3; size: V3; color: string; emissive?: string; emissiveIntensity?: number; opacity?: number; cast?: boolean; receive?: boolean; rough?: number; metal?: number;
}) {
  // 小東西（窗戶、貼紙、細帶）不投影，省下大半的陰影 draw call；需要時用 cast 強制
  const shadow = cast ?? Math.min(size[0], size[1], size[2]) >= 0.25;
  return (
    <mesh position={[at[0] + size[0] / 2, at[2] + size[2] / 2, at[1] + size[1] / 2]} castShadow={shadow} receiveShadow={receive}>
      <boxGeometry args={[size[0], size[2], size[1]]} />
      <meshStandardMaterial color={color} emissive={emissive ?? "#000"} emissiveIntensity={emissiveIntensity}
        transparent={opacity < 1} opacity={opacity} roughness={rough} metalness={metal} />
    </mesh>
  );
}

export function Cyl({ at, r, h, color, seg = 10, emissive, emissiveIntensity = 0, cast = true }: {
  at: V3; r: number; h: number; color: string; seg?: number; emissive?: string; emissiveIntensity?: number; cast?: boolean;
}) {
  return (
    <mesh position={[at[0], at[2] + h / 2, at[1]]} castShadow={cast} receiveShadow>
      <cylinderGeometry args={[r, r, h, seg]} />
      <meshStandardMaterial color={color} emissive={emissive ?? "#000"} emissiveIntensity={emissiveIntensity} roughness={0.8} />
    </mesh>
  );
}

/** 點擊/懸停：包住一組模型，回報選取。cursor 變成 pointer。 */
export function Hit({ children, onPick, label, position }: { children: React.ReactNode; onPick?: () => void; label?: string; position?: V3 }) {
  return (
    <group position={position} userData={{ label }}
      onClick={onPick ? (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); onPick(); } : undefined}
      onPointerOver={onPick ? (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); document.body.style.cursor = "pointer"; } : undefined}
      onPointerOut={onPick ? () => { document.body.style.cursor = ""; } : undefined}>
      {children}
    </group>
  );
}

export function Ring({ cx, cy, r, color = PAL.ink }: { cx: number; cy: number; r: number; color?: string }) {
  return (
    <mesh position={[cx, 0.04, cy]} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[r, r + 0.12, 40]} />
      <meshBasicMaterial color={color} transparent opacity={0.85} />
    </mesh>
  );
}

/** 貨箱：木箱色 + 以 agent 顏色的帶子；重試過的貼紅標（3 個 mesh） */
export function Crate({ at, color, retry, size = 0.46, tag }: { at: V3; color: string; retry?: boolean; size?: number; tag?: string }) {
  const s = size;
  return (
    <group>
      <Block at={at} size={[s, s, s]} color={PAL.taupe} cast />
      <Block at={[at[0] - 0.01, at[1] + s / 2 - 0.05, at[2] + s * 0.4]} size={[s + 0.02, 0.1, s * 0.2]} color={color} cast={false} />
      {(retry || tag) && <Block at={[at[0] + s * 0.18, at[1] + s + 0.005, at[2] + s * 0.3]} size={[s * 0.4, 0.02, s * 0.4]} color={retry ? PAL.red : (tag as string)} cast={false} />}
    </group>
  );
}

/** 工作人員：膠囊身體 + 頭（帶安全帽）。不做骨架，只做上下起伏。2 個 mesh，狀態圖示只在需要時多一個。 */
export function Person({ color, state, bob }: { color: string; state: "busy" | "blocked" | "approval"; bob: React.RefObject<THREE.Group | null> }) {
  return (
    <group>
      <group ref={bob}>
        <mesh position={[0, 0.34, 0]} castShadow>
          <capsuleGeometry args={[0.13, 0.26, 2, 6]} />
          <meshStandardMaterial color={color} roughness={0.7} />
        </mesh>
        <mesh position={[0, 0.74, 0]}>
          <sphereGeometry args={[0.12, 8, 6]} />
          <meshStandardMaterial color="#E4D3C2" roughness={0.8} />
        </mesh>
        {state !== "busy" && (
          <mesh position={[0, 1.08, 0]}>
            <octahedronGeometry args={[0.11]} />
            <meshStandardMaterial color={state === "approval" ? PAL.amber : PAL.red} emissive={state === "approval" ? PAL.amber : PAL.red} emissiveIntensity={0.8} />
          </mesh>
        )}
      </group>
    </group>
  );
}

/** 箱型物流車（車頭朝 +x，由呼叫端旋轉） */
export function TruckModel({ big, stripe, revision }: { big?: boolean; stripe: string; revision?: boolean }) {
  const len = big ? 1.8 : 1.2, wid = 0.66, cab = 0.4, bed = len - cab, hBox = big ? 0.8 : 0.66;
  const wheel: V3[] = [[-len / 2 + 0.25, 0.14, wid / 2], [-len / 2 + 0.25, 0.14, -wid / 2], [len / 2 - 0.2, 0.14, wid / 2], [len / 2 - 0.2, 0.14, -wid / 2]];
  return (
    <group>
      <mesh position={[-len / 2 + bed / 2, 0.14 + hBox / 2 + 0.06, 0]} castShadow receiveShadow>
        <boxGeometry args={[bed, hBox, wid]} />
        <meshStandardMaterial color={PAL.fog} roughness={0.75} />
      </mesh>
      <mesh position={[-len / 2 + bed / 2, 0.14 + hBox * 0.55 + 0.06, 0]}>
        <boxGeometry args={[bed + 0.01, 0.1, wid + 0.01]} />
        <meshStandardMaterial color={revision ? PAL.red : stripe} roughness={0.7} />
      </mesh>
      <mesh position={[len / 2 - cab / 2, 0.14 + 0.24, 0]} castShadow>
        <boxGeometry args={[cab, 0.48, wid]} />
        <meshStandardMaterial color={PAL.ink} roughness={0.55} />
      </mesh>
      <mesh position={[len / 2 - 0.02, 0.14 + 0.3, 0]}>
        <boxGeometry args={[0.05, 0.2, wid - 0.12]} />
        <meshStandardMaterial color={PAL.glass} emissive={PAL.glass} emissiveIntensity={0.25} roughness={0.2} />
      </mesh>
      {wheel.map((w, i) => (
        <mesh key={i} position={w} rotation={[Math.PI / 2, 0, 0]} castShadow>
          <cylinderGeometry args={[0.14, 0.14, 0.12, 10]} />
          <meshStandardMaterial color="#1B2B3A" roughness={0.9} />
        </mesh>
      ))}
    </group>
  );
}

/** 用 canvas 畫招牌貼圖（沒有外部字型檔） */
export function useSignTexture(text: string, bg = PAL.ink, fg = PAL.cyan, font = "500 54px 'JetBrains Mono', ui-monospace, monospace") {
  return useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 512; c.height = 128;
    const g = c.getContext("2d")!;
    g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
    g.strokeStyle = PAL.teal; g.lineWidth = 6; g.strokeRect(5, 5, 502, 118);
    g.fillStyle = fg; g.font = font; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(text, 256, 68);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    return t;
  }, [text, bg, fg, font]);
}

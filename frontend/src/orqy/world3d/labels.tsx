// HTML 狀態牌：一層 DOM 覆蓋在 Canvas 上，每幀把 3D 錨點投影到畫面座標。
// 比每個牌子各開一個 React root 輕很多，也不會跟 StrictMode 打架。
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

export class LabelHub {
  anchors = new Map<string, THREE.Object3D>();
  els = new Map<string, HTMLElement>();
  anchor = (key: string) => (o: THREE.Object3D | null) => { if (o) this.anchors.set(key, o); else this.anchors.delete(key); };
  el = (key: string) => (e: HTMLElement | null) => { if (e) this.els.set(key, e); else this.els.delete(key); };
}

const v = new THREE.Vector3();
export function LabelProjector({ hub }: { hub: LabelHub }) {
  const { camera, size } = useThree();
  useFrame(() => {
    for (const [key, el] of hub.els) {
      const o = hub.anchors.get(key);
      if (!o) { el.style.visibility = "hidden"; continue; }
      o.updateWorldMatrix(true, false);
      v.setFromMatrixPosition(o.matrixWorld).project(camera);
      const x = (v.x * 0.5 + 0.5) * size.width, y = (-v.y * 0.5 + 0.5) * size.height;
      el.style.visibility = "visible";
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
  });
  return null;
}

// 靜態合併：建築裡不會動的零件，依材質合併成少數幾個 mesh（一棟建築從約 40 個 draw call 降到 6–10 個）。
// 會動的零件（狀態燈、柵欄、起重機、信標、掃描燈）標 userData.live，不合併。
// deps 改變（例如總部窗戶亮起、狀態改變）時重新合併。原本的 mesh 只隱藏，點選仍然有效。
import type { ReactNode } from "react";
import { useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export function Static({ deps, children }: { deps: string; children: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    const root = g.current;
    if (!root) return;
    root.updateWorldMatrix(true, true);
    const inv = root.matrixWorld.clone().invert();
    const buckets = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; shadow: boolean }>();
    const hidden: THREE.Object3D[] = [];
    const m = new THREE.Matrix4();
    const walk = (o: THREE.Object3D) => {
      if (o.userData.live) return;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !(o as THREE.InstancedMesh).isInstancedMesh && !Array.isArray(mesh.material) && o.visible) {
        let geo = mesh.geometry.clone().applyMatrix4(m.multiplyMatrices(inv, o.matrixWorld));
        if (geo.index) geo = geo.toNonIndexed();
        for (const k of Object.keys(geo.attributes)) if (k !== "position" && k !== "normal") geo.deleteAttribute(k);
        const b = buckets.get(mesh.material) ?? { geos: [], shadow: false };
        b.geos.push(geo); b.shadow ||= mesh.castShadow;
        buckets.set(mesh.material, b);
        hidden.push(o);
      }
      o.children.forEach(walk);
    };
    root.children.forEach(walk);
    const merged = new THREE.Group();
    merged.userData.live = true;
    for (const [mat, b] of buckets) {
      const geo = mergeGeometries(b.geos, false);
      b.geos.forEach((x) => x.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = b.shadow; mesh.receiveShadow = true;
      mesh.raycast = () => {}; // 點選交給原本（隱藏）的零件
      merged.add(mesh);
    }
    for (const o of hidden) o.visible = false;
    root.add(merged);
    return () => {
      root.remove(merged);
      merged.children.forEach((c) => (c as THREE.Mesh).geometry.dispose());
      for (const o of hidden) o.visible = true;
    };
  }, [deps]);
  return <group ref={g}>{children}</group>;
}

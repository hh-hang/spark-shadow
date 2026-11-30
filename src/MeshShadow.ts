import * as THREE from "three";

/** 同步 Mesh 的深度材质，保留贴图裁剪和位移设置。 */
export function updateMeshDepthMaterial(source: THREE.Material, depth: THREE.MeshDepthMaterial) {
    const material = source as THREE.MeshStandardMaterial;
    const properties = {
        side: source.shadowSide ?? source.side,
        visible: source.visible,
        opacity: source.opacity,
        alphaTest: source.alphaTest,
        map: material.map ?? null,
        alphaMap: material.alphaMap ?? null,
        displacementMap: material.displacementMap ?? null,
        displacementScale: material.displacementScale ?? 1,
        displacementBias: material.displacementBias ?? 0,
        clippingPlanes: source.clipShadows ? source.clippingPlanes : null,
        clipIntersection: source.clipIntersection,
    };
    const changed = (Object.keys(properties) as (keyof typeof properties)[]).some(key => depth[key] !== properties[key]);
    if (changed) {
        Object.assign(depth, properties);
        depth.needsUpdate = true;
    }
    return changed;
}

/** 为 Mesh 创建独立深度材质，不修改原始材质。 */
export function createMeshDepthMaterial(source: THREE.Material) {
    const depth = new THREE.MeshDepthMaterial();
    updateMeshDepthMaterial(source, depth);
    return depth;
}

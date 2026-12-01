import * as THREE from "three";
import type { SplatMesh } from "@sparkjsdev/spark";
import { createDepthGeometry, createDepthMaterial, getDepthSource, getDepthCount } from "./ShadowMap";
import { createShadowModifier } from "./ShadowModifier";
import { createMeshDepthMaterial, updateMeshDepthMaterial } from "./MeshShadow";
import { createMeshReceiver } from "./MeshReceiver";
import type { SparkShadowOptions } from "./types";

const pointDirections = [
    new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
    new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0),
    new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
];
const pointUps = [
    new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, -1, 0),
    new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
    new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, -1, 0),
];

type ShadowEntry = {
    depth?: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
    source?: ReturnType<typeof getDepthSource>;
    shading: ReturnType<typeof createShadowModifier>;
    geometryDirty: boolean;
};

type MeshEntry = {
    depth: THREE.Mesh<THREE.BufferGeometry, THREE.MeshDepthMaterial | THREE.MeshDepthMaterial[]>;
    materials: THREE.Material[];
    versions: number[];
    receiver?: ReturnType<typeof createMeshReceiver>;
};

/** 为 Spark 高斯对象添加平行光、聚光灯或点光源阴影。 */
export class SparkShadow {
    private renderer: THREE.WebGLRenderer;
    private light: SparkShadowOptions["light"];
    private alphaThreshold = 0.35;
    private scene = new THREE.Scene();
    private camera: THREE.Camera & { updateProjectionMatrix(): void };
    private target = new THREE.WebGLRenderTarget(1, 1, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: true,
        stencilBuffer: false,
    });
    private entries = new Map<SplatMesh, ShadowEntry>();
    private meshes = new Map<THREE.Mesh, MeshEntry>();
    private lightMatrix = new THREE.Matrix4();
    private lastMatrix = new THREE.Matrix4();
    private lastLayers = 0;
    private lightPosition = new THREE.Vector3();
    private targetPosition = new THREE.Vector3();
    private lightDirection = new THREE.Vector3();
    private dirty = true;
    private disposed = false;
    private onContextRestored = () => { this.dirty = true; };

    constructor(options: SparkShadowOptions) {
        this.renderer = options.renderer;
        this.light = options.light;
        if (!(this.light instanceof THREE.DirectionalLight) && !(this.light instanceof THREE.SpotLight) && !(this.light instanceof THREE.PointLight)) {
            throw new Error("阴影光源必须为 DirectionalLight、SpotLight 或 PointLight。");
        }
        this.camera = this.light.shadow.camera.clone();
        this.setOptions(options);
        this.target.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
        this.target.depthTexture.minFilter = this.target.depthTexture.magFilter = THREE.NearestFilter;
        this.renderer.domElement.addEventListener("webglcontextrestored", this.onContextRestored);
    }

    /** 注册高斯对象或投影、接影的 Mesh，保留原始材质和 Modifier。 */
    add(splat: SplatMesh | THREE.Mesh) {
        this.assertActive();
        if (splat instanceof THREE.Mesh) {
            if (this.meshes.has(splat)) return this;
            if (splat instanceof THREE.SkinnedMesh || splat instanceof THREE.InstancedMesh) {
                throw new Error("Mesh 投影暂不支持蒙皮或实例化对象。");
            }
            const materials = Array.isArray(splat.material) ? [...splat.material] : [splat.material];
            const depthMaterials = materials.map(createMeshDepthMaterial);
            const depth = new THREE.Mesh(splat.geometry, Array.isArray(splat.material) ? depthMaterials : depthMaterials[0]);
            depth.matrixAutoUpdate = false;
            depth.frustumCulled = false;
            this.scene.add(depth);
            this.meshes.set(splat, { depth, materials, versions: materials.map(material => material.version) });
            this.dirty = true;
            return this;
        }
        if (this.entries.has(splat)) return this;
        if (!splat.isInitialized) throw new Error("请等待高斯对象 initialized 完成后再注册阴影。");
        if (splat.covSplats) throw new Error("暂不支持协方差模式。");
        const shading = createShadowModifier(this.target.depthTexture!);
        splat.worldModifiers = [...(splat.worldModifiers ?? []), shading.modifier];
        splat.updateGenerator();
        this.entries.set(splat, { shading, geometryDirty: true });
        this.dirty = true;
        return this;
    }

    /** 移除阴影注册，保留原始对象及其资源。 */
    remove(splat: SplatMesh | THREE.Mesh) {
        if (splat instanceof THREE.Mesh) {
            const entry = this.meshes.get(splat);
            if (!entry) return this;
            this.scene.remove(entry.depth);
            const materials = Array.isArray(entry.depth.material) ? entry.depth.material : [entry.depth.material];
            for (const material of materials) material.dispose();
            if (entry.receiver) {
                splat.remove(entry.receiver.layer);
                entry.receiver.layer.material.dispose();
            }
            this.meshes.delete(splat);
            this.dirty = true;
            return this;
        }
        const entry = this.entries.get(splat);
        if (!entry) return this;
        splat.worldModifiers = splat.worldModifiers?.filter(modifier => modifier !== entry.shading.modifier);
        splat.updateGenerator();
        if (entry.depth) {
            this.scene.remove(entry.depth);
            entry.depth.geometry.dispose();
            entry.depth.material.dispose();
        }
        this.entries.delete(splat);
        this.dirty = true;
        return this;
    }

    /** 修改高斯遮挡透明度阈值。 */
    setOptions(options: Pick<SparkShadowOptions, "alphaThreshold">) {
        this.assertActive();
        if (options.alphaThreshold !== undefined) {
            if (!Number.isFinite(options.alphaThreshold) || options.alphaThreshold <= 0 || options.alphaThreshold > 1) {
                throw new Error("alphaThreshold 必须在 (0, 1] 范围内。");
            }
            this.alphaThreshold = options.alphaThreshold;
            this.dirty = true;
        }
        return this;
    }

    /** 高斯或 Mesh 数据变化后调用，下次更新时刷新阴影。 */
    invalidate() {
        this.assertActive();
        for (const entry of this.entries.values()) entry.geometryDirty = true;
        this.dirty = true;
        return this;
    }

    /** 在主场景渲染前更新阴影，复用未变化的深度图。 */
    update() {
        this.assertActive();
        const { shadow } = this.light;
        const width = shadow.mapSize.x;
        const height = shadow.mapSize.y;
        const point = this.light instanceof THREE.PointLight;
        const targetWidth = width * (point ? 3 : 1);
        const targetHeight = height * (point ? 2 : 1);
        if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= this.renderer.capabilities.maxTextureSize)) {
            throw new Error("阴影分辨率必须为显卡支持的正整数尺寸。");
        }
        if (targetWidth > this.renderer.capabilities.maxTextureSize || targetHeight > this.renderer.capabilities.maxTextureSize) {
            throw new Error("点光源的 3×2 阴影图超出显卡支持尺寸，请降低 mapSize。");
        }
        if (this.target.width !== targetWidth || this.target.height !== targetHeight) {
            this.target.setSize(targetWidth, targetHeight);
            this.dirty = true;
        }
        this.light.updateWorldMatrix(true, false);
        this.lightPosition.setFromMatrixPosition(this.light.matrixWorld);
        if (this.light instanceof THREE.PointLight) {
            this.light.shadow.camera.fov = 90;
            this.light.shadow.camera.aspect = 1;
            this.light.shadow.camera.far = this.light.distance || this.light.shadow.camera.far;
        } else {
            this.light.target.updateWorldMatrix(true, false);
            this.targetPosition.setFromMatrixPosition(this.light.target.matrixWorld);
            this.lightDirection.subVectors(this.targetPosition, this.lightPosition).normalize();
        }
        shadow.camera.updateProjectionMatrix();
        if (!point) shadow.updateMatrices(this.light);
        this.camera.copy(shadow.camera, false);
        this.camera.updateProjectionMatrix();
        if (point) this.updatePointCamera(0);
        else this.camera.updateMatrixWorld(true);
        this.lightMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
        if (!this.lightMatrix.equals(this.lastMatrix) || this.camera.layers.mask !== this.lastLayers) this.dirty = true;

        for (const [splat, entry] of this.entries) {
            const source = getDepthSource(splat);
            if (!source || (splat.paged && !splat.paged.pager)) {
                if (entry.depth?.visible) {
                    entry.depth.visible = false;
                    this.dirty = true;
                }
                continue;
            }
            if (!entry.depth || entry.geometryDirty || entry.source !== source) {
                const geometry = createDepthGeometry(splat);
                const material = createDepthMaterial(splat);
                if (entry.depth) {
                    entry.depth.geometry.dispose();
                    entry.depth.material.dispose();
                    entry.depth.geometry = geometry;
                    entry.depth.material = material;
                } else {
                    entry.depth = new THREE.Mesh(geometry, material);
                    entry.depth.matrixAutoUpdate = false;
                    entry.depth.frustumCulled = false;
                    this.scene.add(entry.depth);
                }
                entry.source = source;
                entry.geometryDirty = false;
                this.dirty = true;
            }
            if (splat.paged || (splat.enableLod !== false && (splat.packedSplats?.lodSplats || splat.extSplats?.lodSplats))) {
                entry.depth.geometry.instanceCount = getDepthCount(splat);
                this.dirty = true;
            }
            splat.updateWorldMatrix(true, false);
            if (entry.depth.layers.mask !== splat.layers.mask) {
                entry.depth.layers.mask = splat.layers.mask;
                this.dirty = true;
            }
            if (!entry.depth.matrix.equals(splat.matrixWorld)) {
                entry.depth.matrix.copy(splat.matrixWorld);
                entry.depth.matrixWorldNeedsUpdate = true;
                this.dirty = true;
            }
            let visible = splat.castShadow;
            for (let object: THREE.Object3D | null = splat; object; object = object.parent) visible &&= object.visible;
            if (entry.depth.visible !== visible) {
                entry.depth.visible = visible;
                this.dirty = true;
            }
        }

        for (const [mesh, entry] of this.meshes) {
            const { depth } = entry;
            if (mesh.receiveShadow && !entry.receiver) {
                entry.receiver = createMeshReceiver(mesh.geometry, this.target.depthTexture!);
                mesh.add(entry.receiver.layer);
            }
            if (depth.geometry !== mesh.geometry) {
                depth.geometry = mesh.geometry;
                this.dirty = true;
            }
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            if (entry.receiver) {
                const { layer } = entry.receiver;
                layer.geometry = mesh.geometry;
                layer.layers.mask = mesh.layers.mask;
                layer.morphTargetInfluences = mesh.morphTargetInfluences;
                layer.material.side = materials[0]?.side ?? THREE.FrontSide;
                layer.material.polygonOffsetUnits = this.renderer.state.buffers.depth.getReversed() ? 1 : -1;
                layer.visible = mesh.receiveShadow && materials.some(material => material.visible);
            }
            if (materials.length !== entry.materials.length || materials.some((material, index) => material !== entry.materials[index]) || Array.isArray(depth.material) !== Array.isArray(mesh.material)) {
                const previous = Array.isArray(depth.material) ? depth.material : [depth.material];
                for (const material of previous) material.dispose();
                const replacements = materials.map(createMeshDepthMaterial);
                depth.material = Array.isArray(mesh.material) ? replacements : replacements[0];
                entry.materials = [...materials];
                entry.versions = materials.map(material => material.version);
                this.dirty = true;
            }
            const depthMaterials = Array.isArray(depth.material) ? depth.material : [depth.material];
            materials.forEach((material, index) => {
                if (updateMeshDepthMaterial(material, depthMaterials[index]) || material.version !== entry.versions[index]) {
                    depthMaterials[index].needsUpdate = true;
                    entry.versions[index] = material.version;
                    this.dirty = true;
                }
            });
            depth.morphTargetInfluences = mesh.morphTargetInfluences;
            if (mesh.morphTargetInfluences) this.dirty = true;
            mesh.updateWorldMatrix(true, false);
            if (depth.layers.mask !== mesh.layers.mask) {
                depth.layers.mask = mesh.layers.mask;
                this.dirty = true;
            }
            if (!depth.matrix.equals(mesh.matrixWorld)) {
                depth.matrix.copy(mesh.matrixWorld);
                depth.matrixWorldNeedsUpdate = true;
                this.dirty = true;
            }
            let visible = mesh.castShadow;
            for (let object: THREE.Object3D | null = mesh; object; object = object.parent) visible &&= object.visible;
            if (depth.visible !== visible) {
                depth.visible = visible;
                this.dirty = true;
            }
        }

        let rendered = false;
        if (this.light.castShadow && this.dirty) {
            this.renderDepth();
            this.lastMatrix.copy(this.lightMatrix);
            this.lastLayers = this.camera.layers.mask;
            this.dirty = false;
            rendered = true;
        }
        const spot = this.light instanceof THREE.SpotLight ? this.light : undefined;
        const outerCos = spot ? Math.cos(spot.angle) : -1;
        const innerCos = spot ? Math.cos(spot.angle * (1 - spot.penumbra)) : -1;
        const distance = this.light instanceof THREE.DirectionalLight ? 0 : this.light.distance;
        const updateShading = (shading: ReturnType<typeof createShadowModifier>, receiveShadow: boolean) => {
            const intensity = this.light.castShadow && receiveShadow ? shadow.intensity : 0;
            const changed = rendered || shading.intensity.value !== intensity || shading.bias.value !== shadow.bias || shading.radius.value !== shadow.radius || shading.cone.value.x !== outerCos || shading.cone.value.y !== innerCos || shading.distance.value !== distance;
            shading.intensity.value = intensity;
            shading.bias.value = shadow.bias;
            shading.radius.value = shadow.radius;
            shading.spot.value = !!spot;
            shading.point.value = point;
            shading.clipPlanes.value.set(shadow.camera.near, shadow.camera.far);
            shading.lightPosition.value.copy(this.lightPosition);
            shading.lightDirection.value.copy(this.lightDirection);
            shading.cone.value.set(outerCos, innerCos);
            shading.distance.value = distance;
            shading.texel.value.set(1 / width, 1 / height);
            if (rendered) shading.lightMatrix.value.copy(this.lightMatrix);
            return changed;
        };
        for (const [splat, { shading }] of this.entries) {
            if (updateShading(shading, splat.receiveShadow)) splat.updateVersion();
        }
        for (const [mesh, { receiver }] of this.meshes) {
            if (receiver) updateShading(receiver.shading, mesh.receiveShadow);
        }
    }

    /** 释放阴影资源，并撤下本插件添加的 Modifier。 */
    dispose() {
        if (this.disposed) return;
        for (const splat of this.entries.keys()) this.remove(splat);
        for (const mesh of this.meshes.keys()) this.remove(mesh);
        this.target.dispose();
        this.renderer.domElement.removeEventListener("webglcontextrestored", this.onContextRestored);
        this.disposed = true;
    }

    private assertActive() {
        if (this.disposed) throw new Error("阴影插件已销毁。");
    }

    private updatePointCamera(face: number) {
        this.camera.position.copy(this.lightPosition);
        this.camera.up.copy(pointUps[face]);
        this.targetPosition.copy(this.lightPosition).add(pointDirections[face]);
        this.camera.lookAt(this.targetPosition);
        this.camera.updateMatrixWorld(true);
    }

    private renderDepth() {
        const renderer = this.renderer;
        const target = renderer.getRenderTarget();
        const face = renderer.getActiveCubeFace();
        const mip = renderer.getActiveMipmapLevel();
        const clearColor = renderer.getClearColor(new THREE.Color());
        const clearAlpha = renderer.getClearAlpha();
        const autoClear = renderer.autoClear;
        const xrEnabled = renderer.xr.enabled;
        const reversedDepth = renderer.state.buffers.depth.getReversed();
        try {
            renderer.xr.enabled = false;
            renderer.autoClear = false;
            renderer.state.buffers.depth.setReversed(false);
            this.target.viewport.set(0, 0, this.target.width, this.target.height);
            renderer.setRenderTarget(this.target);
            renderer.setClearColor(0xffffff, 1);
            for (const { depth } of this.entries.values()) {
                if (!depth) continue;
                depth.material.uniforms.uSize.value.copy(this.light.shadow.mapSize);
                depth.material.uniforms.uAlpha.value = this.alphaThreshold;
            }
            renderer.clear(true, true, true);
            if (this.light instanceof THREE.PointLight) {
                const { x: width, y: height } = this.light.shadow.mapSize;
                for (let direction = 0; direction < 6; direction++) {
                    this.updatePointCamera(direction);
                    this.target.viewport.set((direction % 3) * width, Math.floor(direction / 3) * height, width, height);
                    renderer.setRenderTarget(this.target);
                    renderer.render(this.scene, this.camera);
                }
            } else {
                renderer.render(this.scene, this.camera);
            }
        } finally {
            renderer.state.buffers.depth.setReversed(reversedDepth);
            renderer.setRenderTarget(target, face, mip);
            renderer.setClearColor(clearColor, clearAlpha);
            renderer.autoClear = autoClear;
            renderer.xr.enabled = xrEnabled;
        }
    }
}

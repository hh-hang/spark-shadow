import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { SparkShadow } from "../dist/index.js";
import { PackedSplats, dyno } from "@sparkjsdev/spark";

function setup(light = new THREE.DirectionalLight(), pixelRatio = 1) {
    light.position.set(3, 5, 2);
    light.castShadow = true;
    let renders = 0;
    let target = null;
    let viewport = new THREE.Vector4(3, 4, 100, 90);
    const currentViewport = viewport.clone().multiplyScalar(pixelRatio).round();
    let scissor = new THREE.Vector4(5, 6, 70, 80);
    let scissorTest = true;
    let color = new THREE.Color(0x123456);
    let alpha = 0.3;
    let reversedDepth = false;
    const renderer = {
        domElement: new EventTarget(),
        state: { buffers: { depth: {
            getReversed: () => reversedDepth,
            setReversed: value => { reversedDepth = value; },
        } } },
        capabilities: { maxTextureSize: 4096 },
        autoClear: true,
        xr: { enabled: true },
        depthCameras: [],
        depthViewports: [],
        getRenderTarget: () => target,
        setRenderTarget: value => {
            target = value;
            currentViewport.copy(value ? value.viewport : viewport.clone().multiplyScalar(pixelRatio).floor());
        },
        getActiveCubeFace: () => 0,
        getActiveMipmapLevel: () => 0,
        getViewport: out => out.copy(viewport),
        getCurrentViewport: out => out.copy(currentViewport),
        setViewport: (...args) => {
            viewport = args.length === 1 ? args[0].clone() : new THREE.Vector4(...args);
            currentViewport.copy(viewport).multiplyScalar(pixelRatio).round();
        },
        getScissor: out => out.copy(scissor),
        setScissor: value => { scissor = value.clone(); },
        getScissorTest: () => scissorTest,
        setScissorTest: value => { scissorTest = value; },
        getClearColor: out => out.copy(color),
        getClearAlpha: () => alpha,
        setClearColor: (value, opacity) => { color = new THREE.Color(value); alpha = opacity; },
        clear() {},
        render(scene, camera) {
            renders++;
            this.depthScene = scene;
            this.depthCamera = camera.clone();
            this.depthCameras.push(this.depthCamera);
            this.depthViewports.push(currentViewport.toArray());
        },
    };
    const shadow = new SparkShadow({ renderer, light });
    const splat = new THREE.Object3D();
    splat.isInitialized = true;
    splat.numSplats = 1;
    splat.packedSplats = new PackedSplats({ maxSplats: 1 });
    splat.packedSplats.pushSplat(new THREE.Vector3(), new THREE.Vector3(1, 1, 1), new THREE.Quaternion(), 1, new THREE.Color());
    splat.enableLod = false;
    splat.castShadow = splat.receiveShadow = true;
    splat.worldModifiers = [{ original: true }];
    splat.updateGenerator = () => {};
    splat.updateVersion = () => {};
    splat.forEachSplat = callback => callback(0, new THREE.Vector3(), new THREE.Vector3(1, 1, 1), new THREE.Quaternion(), 1);
    return { shadow, light, renderer, splat, renders: () => renders };
}

test("注册和撤下时保留其他 Modifier，重复注册不叠加", () => {
    const { shadow, splat } = setup();
    const original = splat.worldModifiers[0];
    shadow.add(splat).add(splat);
    assert.equal(splat.worldModifiers.length, 2);
    const external = {};
    splat.worldModifiers.push(external);
    shadow.dispose();
    assert.deepEqual(splat.worldModifiers, [original, external]);
    shadow.dispose();
    assert.throws(() => shadow.update(), /已销毁/);
});

test("复用深度图，光源、对象、遮挡阈值和投射开关变化时更新", () => {
    const { shadow, light, splat, renders } = setup();
    shadow.add(splat);
    shadow.update();
    shadow.update();
    assert.equal(renders(), 1);
    light.shadow.intensity = 0.2;
    shadow.update();
    assert.equal(renders(), 1);
    splat.position.x++;
    shadow.update();
    light.position.z++;
    shadow.update();
    shadow.setOptions({ alphaThreshold: 0.5 }).update();
    splat.castShadow = false;
    shadow.update();
    assert.equal(renders(), 5);
    shadow.dispose();
});

test("深度渲染异常后也恢复 renderer 状态", () => {
    const { shadow, renderer, splat } = setup();
    shadow.add(splat);
    renderer.render = () => { throw new Error("render failed"); };
    assert.throws(() => shadow.update(), /render failed/);
    assert.equal(renderer.getRenderTarget(), null);
    assert.equal(renderer.autoClear, true);
    assert.equal(renderer.xr.enabled, true);
    assert.equal(renderer.getClearAlpha(), 0.3);
    assert.equal(renderer.getClearColor(new THREE.Color()).getHex(), 0x123456);
    assert.deepEqual(renderer.getViewport(new THREE.Vector4()).toArray(), [3, 4, 100, 90]);
    assert.deepEqual(renderer.getScissor(new THREE.Vector4()).toArray(), [5, 6, 70, 80]);
    assert.equal(renderer.getScissorTest(), true);
    shadow.dispose();
});

test("复用 Spark 纹理，不在注册或数据失效时遍历高斯", () => {
    const { shadow, splat } = setup();
    splat.forEachSplat = () => { throw new Error("不应复制高斯属性"); };
    const source = splat.packedSplats;
    shadow.add(splat);
    assert.throws(() => shadow.setOptions({ alphaThreshold: 0 }), /alphaThreshold/);
    shadow.invalidate().update();
    shadow.update();
    assert.equal(splat.packedSplats, source);
    shadow.dispose();
});

test("父级可见性、阴影相机和分辨率变化时更新", () => {
    const { shadow, light, splat, renders } = setup();
    const parent = new THREE.Group();
    parent.add(splat);
    shadow.add(splat).update();
    parent.visible = false;
    shadow.update();
    light.shadow.camera.left = -20;
    shadow.update();
    light.shadow.mapSize.set(1024, 512);
    shadow.update();
    assert.equal(renders(), 4);
    splat.receiveShadow = false;
    shadow.update();
    assert.equal(renders(), 4);
    shadow.dispose();
});

test("深度材质共享数据纹理，移除阴影不释放 Spark 数据", () => {
    const { shadow, splat, renderer } = setup();
    const source = splat.packedSplats;
    const texture = source.getTexture();
    let disposed = false;
    texture.addEventListener("dispose", () => { disposed = true; });
    shadow.add(splat).update();
    const depth = renderer.depthScene.children[0];
    assert.deepEqual(Object.keys(depth.geometry.attributes), ["position"]);
    depth.material.onBeforeRender();
    assert.ok(Object.values(depth.material.uniforms).some(uniform => uniform.value === texture || uniform.value?.textureArray === texture));
    shadow.remove(splat);
    assert.equal(disposed, false);
    assert.equal(source.getTexture(), texture);
    shadow.dispose();
});

test("分页阴影自动等待分页器，等待期间也能移除对象", () => {
    const { shadow, splat, renderer } = setup();
    splat.paged = { getNumSplats: () => 1 };
    shadow.add(splat).update();
    assert.equal(renderer.depthScene.children.length, 0);
    shadow.remove(splat);
    assert.equal(splat.worldModifiers.length, 1);
    shadow.add(splat);
    splat.paged.pager = {};
    shadow.update();
    assert.equal(renderer.depthScene.children.length, 1);
    shadow.dispose();
});

test("分页阴影同步实例数，同数量的索引更新也刷新深度图", () => {
    const { shadow, splat, renderer, renders } = setup();
    let count = 1;
    splat.paged = { pager: {}, getNumSplats: () => count };
    shadow.add(splat).update();
    const depth = renderer.depthScene.children[0];
    const geometry = depth.geometry;
    const material = depth.material;
    shadow.update();
    assert.equal(renders(), 2);
    count = 0;
    shadow.update();
    assert.equal(depth.geometry.instanceCount, 0);
    count = 1;
    shadow.update();
    assert.equal(depth.geometry.instanceCount, 1);
    assert.equal(depth.geometry, geometry);
    assert.equal(depth.material, material);
    shadow.dispose();
});

test("非分页 LOD 绑定选中数据与索引，并在禁用后恢复普通缓存", () => {
    const { shadow, splat, renderer, renders } = setup();
    shadow.add(splat).update();
    const depth = renderer.depthScene.children[0];
    let oldMaterialDisposed = false;
    depth.material.addEventListener("dispose", () => { oldMaterialDisposed = true; });
    const lod = new PackedSplats({ maxSplats: 2 });
    lod.pushSplat(new THREE.Vector3(1, 0, 0), new THREE.Vector3(1, 1, 1), new THREE.Quaternion(), 1, new THREE.Color());
    lod.pushSplat(new THREE.Vector3(2, 0, 0), new THREE.Vector3(1, 1, 1), new THREE.Quaternion(), 1, new THREE.Color());
    const indices = new THREE.DataTexture(new Uint32Array([1, 0, 0, 0]), 1, 1, THREE.RGBAIntegerFormat, THREE.UnsignedIntType);
    splat.packedSplats.lodSplats = lod;
    splat.enableLod = true;
    splat.context = {
        enableLod: dyno.dynoBool(true),
        numSplats: dyno.dynoInt(1),
        splats: lod,
        lodIndices: new dyno.DynoUsampler2D({ value: indices }),
    };
    shadow.update();
    assert.equal(oldMaterialDisposed, true);
    assert.equal(depth.geometry.instanceCount, 1);
    depth.material.onBeforeRender();
    assert.ok(Object.values(depth.material.uniforms).some(uniform => uniform.value === indices));
    assert.ok(Object.values(depth.material.uniforms).some(uniform => uniform.value === lod.getTexture() || uniform.value?.textureArray === lod.getTexture()));
    const material = depth.material;
    splat.context.numSplats.value = 2;
    shadow.update();
    assert.equal(depth.geometry.instanceCount, 2);
    assert.equal(depth.material, material);
    shadow.update();
    assert.equal(renders(), 4);
    splat.enableLod = false;
    shadow.update();
    assert.notEqual(depth.material, material);
    const before = renders();
    shadow.update();
    assert.equal(renders(), before);
    shadow.dispose();
    lod.dispose();
    indices.dispose();
});

test("聚光灯使用透视阴影，相机随角度、距离和宽高比更新", () => {
    const { shadow, light, splat, renderer, renders } = setup(new THREE.SpotLight());
    light.angle = Math.PI / 6;
    light.distance = 20;
    light.shadow.mapSize.set(1024, 512);
    light.shadow.focus = 0.75;
    light.shadow.aspect = 1.2;
    light.shadow.camera.near = 0.2;
    shadow.add(splat).update();
    assert.equal(renderer.depthCamera.isPerspectiveCamera, true);
    assert.equal(renderer.depthCamera.far, 20);
    assert.equal(renderer.depthCamera.near, 0.2);
    assert.ok(Math.abs(renderer.depthCamera.fov - 45) < 1e-9);
    assert.equal(renderer.depthCamera.aspect, 2.4);
    assert.deepEqual(renderer.depthCamera.position.toArray(), light.position.toArray());
    assert.ok(renderer.depthCamera.projectionMatrix.elements.every(Number.isFinite));
    shadow.update();
    assert.equal(renders(), 1);
    light.angle = Math.PI / 4;
    shadow.update();
    assert.equal(renders(), 2);
    light.distance = 10;
    shadow.update();
    assert.equal(renderer.depthCamera.far, 10);
    assert.equal(renders(), 3);
    light.target.position.x = 2;
    shadow.update();
    assert.equal(renders(), 4);
    shadow.dispose();
});

test("聚光灯半影修改只更新接收参数，关闭阴影保留原始颜色 Modifier", () => {
    const { shadow, light, splat, renders } = setup(new THREE.SpotLight());
    let updates = 0;
    splat.updateVersion = () => { updates++; };
    const original = splat.worldModifiers[0];
    shadow.add(splat).update();
    const before = updates;
    light.penumbra = 0.5;
    shadow.update();
    assert.equal(renders(), 1);
    assert.equal(updates, before + 1);
    light.castShadow = false;
    shadow.update();
    assert.equal(renders(), 1);
    assert.equal(updates, before + 2);
    shadow.dispose();
    assert.deepEqual(splat.worldModifiers, [original]);
});

test("拒绝未支持的光源", () => {
    assert.throws(() => new SparkShadow({ renderer: {}, light: new THREE.AmbientLight() }), /DirectionalLight、SpotLight 或 PointLight/);
});

test("点光源绘制六个方向，并复用未变化的阴影图", () => {
    const { shadow, light, splat, renderer, renders } = setup(new THREE.PointLight());
    light.shadow.mapSize.set(256, 256);
    light.shadow.camera.near = 0.2;
    light.distance = 20;
    shadow.add(splat).update();
    assert.equal(renders(), 6);
    const directions = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    renderer.depthCameras.forEach((camera, face) => {
        assert.equal(camera.isPerspectiveCamera, true);
        assert.equal(camera.fov, 90);
        assert.equal(camera.aspect, 1);
        assert.equal(camera.near, 0.2);
        assert.equal(camera.far, 20);
        assert.deepEqual(camera.position.toArray(), light.position.toArray());
        assert.ok(camera.getWorldDirection(new THREE.Vector3()).distanceTo(new THREE.Vector3(...directions[face])) < 1e-9);
        assert.deepEqual(renderer.depthViewports[face], [(face % 3) * 256, Math.floor(face / 3) * 256, 256, 256]);
    });
    assert.deepEqual(renderer.depthScene.children[0].material.uniforms.uSize.value.toArray(), [256, 256]);
    shadow.update();
    assert.equal(renders(), 6);
    light.rotation.y = 0.5;
    shadow.update();
    assert.equal(renders(), 6);
    light.position.x++;
    shadow.update();
    assert.equal(renders(), 12);
    light.distance = 10;
    shadow.update();
    assert.equal(renders(), 18);
    light.shadow.camera.near = 0.1;
    shadow.update();
    assert.equal(renders(), 24);
    light.castShadow = false;
    shadow.update();
    assert.equal(renders(), 24);
    shadow.dispose();
});

test("三种光源的阴影视口不受像素比影响，并恢复外部渲染目标", () => {
    for (const Light of [THREE.DirectionalLight, THREE.SpotLight, THREE.PointLight]) {
        for (const pixelRatio of [1, 1.5, 2]) {
            const { shadow, light, renderer, splat } = setup(new Light(), pixelRatio);
            const target = new THREE.WebGLRenderTarget(640, 480);
            target.viewport.set(7, 11, 300, 200);
            renderer.setRenderTarget(target);
            light.shadow.mapSize.set(256, 128);
            shadow.add(splat).update();
            const expected = light.isPointLight
                ? Array.from({ length: 6 }, (_, face) => [(face % 3) * 256, Math.floor(face / 3) * 128, 256, 128])
                : [[0, 0, 256, 128]];
            assert.deepEqual(renderer.depthViewports, expected);
            assert.equal(renderer.getRenderTarget(), target);
            assert.deepEqual(renderer.getCurrentViewport(new THREE.Vector4()).toArray(), [7, 11, 300, 200]);
            assert.deepEqual(renderer.getViewport(new THREE.Vector4()).toArray(), [3, 4, 100, 90]);
            shadow.dispose();
            target.dispose();
        }
    }
});

test("点光源中途绘制失败仍恢复渲染状态", () => {
    const { shadow, splat, renderer } = setup(new THREE.PointLight());
    shadow.add(splat);
    let count = 0;
    renderer.render = () => { if (++count === 3) throw new Error("cube face failed"); };
    assert.throws(() => shadow.update(), /cube face failed/);
    assert.equal(renderer.getRenderTarget(), null);
    assert.deepEqual(renderer.getViewport(new THREE.Vector4()).toArray(), [3, 4, 100, 90]);
    assert.deepEqual(renderer.getScissor(new THREE.Vector4()).toArray(), [5, 6, 70, 80]);
    assert.equal(renderer.getScissorTest(), true);
    assert.equal(renderer.autoClear, true);
    assert.equal(renderer.xr.enabled, true);
    assert.equal(renderer.getClearColor(new THREE.Color()).getHex(), 0x123456);
    assert.equal(renderer.getClearAlpha(), 0.3);
    shadow.dispose();
});

test("点光源按完整阴影图尺寸检查显卡限制", () => {
    const { shadow, light } = setup(new THREE.PointLight());
    light.shadow.mapSize.set(2048, 1024);
    assert.throws(() => shadow.update(), /3×2/);
    shadow.dispose();
});

test("WebGL 上下文恢复后重绘静止阴影，销毁时撤下监听", () => {
    const { shadow, renderer, splat, renders } = setup();
    shadow.add(splat).update();
    shadow.update();
    assert.equal(renders(), 1);
    renderer.domElement.dispatchEvent(new Event("webglcontextrestored"));
    shadow.update();
    assert.equal(renders(), 2);
    shadow.dispose();
    assert.doesNotThrow(() => renderer.domElement.dispatchEvent(new Event("webglcontextrestored")));
});

test("独立阴影使用普通深度，成功或异常后恢复反向深度设置", () => {
    const { shadow, renderer, splat } = setup(new THREE.SpotLight());
    const depth = renderer.state.buffers.depth;
    depth.setReversed(true);
    const render = renderer.render.bind(renderer);
    renderer.render = (scene, camera) => {
        assert.equal(depth.getReversed(), false);
        render(scene, camera);
    };
    shadow.add(splat).update();
    assert.equal(depth.getReversed(), true);
    renderer.render = () => {
        assert.equal(depth.getReversed(), false);
        throw new Error("depth render failed");
    };
    assert.throws(() => shadow.invalidate().update(), /depth render failed/);
    assert.equal(depth.getReversed(), true);
    shadow.dispose();
});

test("阴影相机与投射对象切换 layers 时刷新深度", () => {
    const { shadow, light, renderer, splat, renders } = setup();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.castShadow = true;
    mesh.layers.set(2);
    splat.layers.set(3);
    shadow.add(mesh).add(splat).update();
    const [meshDepth, splatDepth] = renderer.depthScene.children;
    assert.equal(meshDepth.layers.mask, mesh.layers.mask);
    assert.equal(splatDepth.layers.mask, splat.layers.mask);
    light.shadow.camera.layers.enable(2);
    shadow.update();
    assert.equal(renders(), 2);
    assert.equal(renderer.depthCamera.layers.mask, light.shadow.camera.layers.mask);
    mesh.layers.set(1);
    splat.layers.set(1);
    shadow.update();
    assert.equal(renders(), 3);
    assert.equal(meshDepth.layers.mask, mesh.layers.mask);
    assert.equal(splatDepth.layers.mask, splat.layers.mask);
    shadow.dispose();
});

test("Mesh 旋转与父级显隐自动刷新阴影，静止时复用深度", () => {
    const { shadow, renderer, renders } = setup();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshPhongMaterial());
    const parent = new THREE.Group();
    parent.add(mesh);
    mesh.castShadow = true;
    shadow.add(mesh).add(mesh).update();
    const depth = renderer.depthScene.children[0];
    assert.equal(renderer.depthScene.children.length, 1);
    assert.equal(mesh.parent, parent);
    assert.equal(depth.geometry, mesh.geometry);
    assert.equal(depth.material.isMeshDepthMaterial, true);
    assert.notEqual(depth.material, mesh.material);
    shadow.update();
    assert.equal(renders(), 1);
    mesh.rotation.y = 0.5;
    shadow.update();
    assert.equal(renders(), 2);
    assert.ok(depth.matrix.equals(mesh.matrixWorld));
    parent.visible = false;
    shadow.update();
    assert.equal(depth.visible, false);
    assert.equal(renders(), 3);
    parent.visible = true;
    shadow.update();
    assert.equal(depth.visible, true);
    mesh.castShadow = false;
    shadow.update();
    assert.equal(depth.visible, false);
    assert.equal(renders(), 5);
    shadow.dispose();
});

test("Mesh 深度同步裁剪参数，移除时不释放原始几何材质或贴图", () => {
    const { shadow, renderer } = setup();
    const geometry = new THREE.PlaneGeometry();
    const texture = new THREE.Texture();
    const material = new THREE.MeshStandardMaterial({ alphaMap: texture, alphaTest: 0.4, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    const released = [];
    for (const [name, resource] of [["geometry", geometry], ["material", material], ["texture", texture]]) {
        resource.addEventListener("dispose", () => released.push(name));
    }
    shadow.add(mesh).update();
    const depth = renderer.depthScene.children[0];
    assert.equal(depth.material.alphaMap, texture);
    assert.equal(depth.material.alphaTest, 0.4);
    assert.equal(depth.material.side, THREE.DoubleSide);
    material.alphaTest = 0.7;
    shadow.update();
    assert.equal(depth.material.alphaTest, 0.7);
    material.shadowSide = THREE.BackSide;
    shadow.update();
    assert.equal(depth.material.side, THREE.BackSide);
    let disposed = false;
    depth.material.addEventListener("dispose", () => { disposed = true; });
    shadow.remove(mesh).remove(mesh);
    assert.equal(disposed, true);
    assert.deepEqual(released, []);
    assert.equal(mesh.geometry, geometry);
    assert.equal(mesh.material, material);
    shadow.dispose();
});

test("Mesh 替换几何、多材质及强制刷新时同步投射数据", () => {
    const { shadow, renderer, renders } = setup(new THREE.PointLight());
    const material = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    mesh.castShadow = true;
    shadow.add(mesh).update();
    const depth = renderer.depthScene.children[0];
    let disposed = false;
    depth.material.addEventListener("dispose", () => { disposed = true; });
    const geometry = new THREE.SphereGeometry();
    const second = new THREE.MeshPhongMaterial();
    mesh.geometry = geometry;
    mesh.material = [material, second];
    shadow.update();
    assert.equal(disposed, true);
    assert.equal(depth.geometry, geometry);
    assert.equal(depth.material.length, 2);
    assert.equal(renders(), 12);
    shadow.update();
    assert.equal(renders(), 12);
    shadow.invalidate().update();
    assert.equal(renders(), 18);
    shadow.dispose();
});

test("Mesh 接影层独立创建，复用几何并跟随原对象", () => {
    const { shadow, renders } = setup();
    const geometry = new THREE.PlaneGeometry();
    const material = new THREE.MeshStandardMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.layers.set(2);
    shadow.add(mesh).add(mesh).update();
    const layer = mesh.children.find(child => child.name === "SparkShadowReceiver");
    assert.ok(layer);
    assert.equal(mesh.children.length, 1);
    assert.equal(layer.parent, mesh);
    assert.equal(layer.geometry, geometry);
    assert.equal(mesh.material, material);
    assert.equal(layer.material.transparent, true);
    assert.equal(layer.material.depthWrite, false);
    assert.equal(layer.material.polygonOffset, true);
    assert.equal(layer.castShadow, false);
    assert.equal(layer.renderOrder, -1);
    assert.equal(layer.layers.mask, mesh.layers.mask);
    layer.material.onBeforeRender();
    shadow.update();
    assert.equal(renders(), 1);
    mesh.receiveShadow = false;
    shadow.update();
    assert.equal(layer.visible, false);
    assert.equal(renders(), 1);
    mesh.receiveShadow = true;
    mesh.material.visible = false;
    shadow.update();
    assert.equal(layer.visible, false);
    mesh.material.visible = true;
    const replacement = new THREE.BoxGeometry();
    mesh.geometry = replacement;
    mesh.position.set(1, 2, 3);
    mesh.layers.set(3);
    shadow.update();
    assert.equal(layer.visible, true);
    assert.equal(layer.geometry, replacement);
    assert.equal(layer.layers.mask, mesh.layers.mask);
    mesh.updateWorldMatrix(true, true);
    assert.ok(layer.matrixWorld.equals(mesh.matrixWorld));
    shadow.dispose();
    assert.equal(mesh.children.length, 0);
    assert.equal(mesh.material, material);
});

test("撤下接影层只释放自身材质，不释放原对象资源", () => {
    const { shadow } = setup(new THREE.PointLight());
    const geometry = new THREE.PlaneGeometry();
    const material = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    const child = new THREE.Object3D();
    mesh.add(child);
    mesh.receiveShadow = true;
    const released = [];
    geometry.addEventListener("dispose", () => released.push("geometry"));
    material.addEventListener("dispose", () => released.push("material"));
    shadow.add(mesh).update();
    const layer = mesh.children.find(object => object.name === "SparkShadowReceiver");
    layer.material.addEventListener("dispose", () => released.push("receiver"));
    shadow.remove(mesh).remove(mesh);
    assert.deepEqual(released, ["receiver"]);
    assert.deepEqual(mesh.children, [child]);
    assert.equal(mesh.material, material);
    shadow.dispose();
});

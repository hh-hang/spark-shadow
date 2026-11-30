import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GUI } from "three/examples/jsm/libs/lil-gui.module.min.js";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import { SparkShadow } from "../src";

const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x000000);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.add(new SparkRenderer({ renderer }));
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.004, 41);
camera.position.set(3.0, 2.45, 3.0524);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxDistance = 5;
controls.minDistance = 0.5;
controls.target.set(0.07, 0.7, 0.02);

const model = new SplatMesh({ url: "https://sparkjs.dev/assets/splats/woobles.spz", lod: false });
model.rotation.x = Math.PI;
model.castShadow = model.receiveShadow = true;
scene.add(model);

const timer = new THREE.Timer();
timer.connect(document);
const torusKnot = new THREE.Mesh(
    new THREE.TorusKnotGeometry(25, 8, 75, 20),
    new THREE.MeshPhongMaterial({ color: 0xff0000, shininess: 150, specular: 0x222222 }),
);
torusKnot.scale.setScalar(0.01);
torusKnot.position.set(1.5, 2.4, -1.4);
torusKnot.castShadow = true;
scene.add(torusKnot, new THREE.AmbientLight(0x404040, 3));
const ground = new THREE.Mesh(
    new THREE.CircleGeometry(3, 64),
    new THREE.MeshStandardMaterial({ color: 0x94765a, roughness: 1 }),
);
ground.rotation.x = -Math.PI / 2;
ground.position.set(0.07, 0, 0.02);
ground.receiveShadow = true;
scene.add(ground);

// 阴影参数沿用 three.js 灯光配置。
let light = new THREE.DirectionalLight(0xffffff, 1);
light.castShadow = true;
light.shadow.mapSize.set(2048, 2048);
light.shadow.intensity = 0.9;
light.shadow.bias = -0.002;
light.shadow.radius = 1.5;
scene.add(light, light.target);
let shadowCameraHelper = createShadowCameraHelper();
shadowCameraHelper.visible = false;
scene.add(shadowCameraHelper);
let shadow = new SparkShadow({ renderer, light });
shadow.add(torusKnot);
shadow.add(ground);
const params = {
    type: "DirectionalLight",
    azimuth: 135,
    elevation: 40,
    position: new THREE.Vector3(),
    angle: 35,
    penumbra: 0,
    distance: 0,
    intensity: 0.9,
    bias: -0.002,
    radius: 1.5,
    castShadow: true,
    alphaThreshold: 0.35,
    resolution: 2048,
    showCamera: false,
    rotateLight: true,
    rotateMesh: true,
};

const gui = new GUI({ title: "spark-shadow" });

const lightFolder = gui.addFolder("Light");
lightFolder.add(params, "type", ["DirectionalLight", "SpotLight", "PointLight"]).onChange(changeLight);
const rotationController = lightFolder.add(params, "rotateLight").name("Rotate").onChange(value => {
    azimuthController.disable(value);
    elevationController.disable(value);
});
const azimuthController = lightFolder.add(params, "azimuth", 0, 360, 1).onChange(updateLightPosition).listen().disable(params.rotateLight);
const elevationController = lightFolder.add(params, "elevation", 5, 89, 1).onChange(updateLightPosition).disable(params.rotateLight);
const positionFolder = lightFolder.addFolder("Position").hide();
for (const axis of ["x", "y", "z"]) positionFolder.add(params.position, axis, -10, 10, 0.01).decimals(2).onChange(updateLightPosition);
const angleController = lightFolder.add(params, "angle", 5, 85, 1).name("angle (°)")
    .onChange(value => { if (light.isSpotLight) light.angle = THREE.MathUtils.degToRad(value); }).hide();
const penumbraController = lightFolder.add(params, "penumbra", 0, 1, 0.01)
    .onChange(value => { if (light.isSpotLight) light.penumbra = value; }).hide();
const distanceController = lightFolder.add(params, "distance", 0, 10.25, 0.1)
    .onChange(value => { if (!light.isDirectionalLight) light.distance = value; }).hide();

const shadowFolder = gui.addFolder("Shadow");
shadowFolder.add(params, "intensity", 0, 1, 0.01).onChange(value => { light.shadow.intensity = value; });
const biasController = shadowFolder.add(params, "bias", -0.04, 0, 0.0005).onChange(value => { light.shadow.bias = value; });
shadowFolder.add(params, "radius", 0, 5, 0.25).onChange(value => { light.shadow.radius = value; });
shadowFolder.add(params, "resolution", [512, 1024, 2048, 4096]).name("mapSize")
    .onChange(value => light.shadow.mapSize.setScalar(Number(value)));
shadowFolder.add(params, "castShadow").onChange(value => { light.castShadow = value; });
shadowFolder.add(params, "showCamera").name("Show camera").onChange(value => {
    shadowCameraHelper.visible = value;
    if (value) refreshShadowCameraHelper();
});

const gaussianFolder = gui.addFolder("Gaussian");
gaussianFolder.add(params, "alphaThreshold", 0.05, 0.85, 0.01)
    .onChange(value => shadow.setOptions({ alphaThreshold: value }));
const torusKnotFolder = gui.addFolder("Torus knot");
torusKnotFolder.add(torusKnot, "visible");
torusKnotFolder.add(torusKnot, "castShadow");
torusKnotFolder.add(params, "rotateMesh").name("Rotate");
const groundFolder = gui.addFolder("Ground");
groundFolder.add(ground, "visible");
groundFolder.add(ground, "receiveShadow");

updateLightCamera();
updateLightPosition();

function changeLight() {
    params.position.copy(light.position);
    shadow.dispose();
    scene.remove(light, shadowCameraHelper);
    if (light.target) scene.remove(light.target);
    for (const helper of shadowCameraHelper.children) helper.dispose();
    light.dispose();
    light = params.type === "PointLight" ? new THREE.PointLight(0xffffff, 1)
        : params.type === "SpotLight" ? new THREE.SpotLight(0xffffff, 1) : new THREE.DirectionalLight(0xffffff, 1);
    light.castShadow = params.castShadow;
    light.shadow.mapSize.setScalar(Number(params.resolution));
    light.shadow.intensity = params.intensity;
    params.bias = light.isDirectionalLight ? -0.002 : -0.009;
    light.shadow.bias = params.bias;
    biasController.updateDisplay();
    light.shadow.radius = params.radius;
    if (light.isSpotLight) {
        light.angle = THREE.MathUtils.degToRad(params.angle);
        light.penumbra = params.penumbra;
    }
    if (!light.isDirectionalLight) light.distance = params.distance;
    scene.add(light);
    if (light.target) scene.add(light.target);
    shadow = new SparkShadow({ renderer, light, alphaThreshold: params.alphaThreshold });
    shadow.add(torusKnot);
    shadow.add(ground);
    if (model.isInitialized) shadow.add(model);
    shadowCameraHelper = createShadowCameraHelper();
    shadowCameraHelper.visible = params.showCamera;
    scene.add(shadowCameraHelper);
    for (const controller of [angleController, penumbraController]) controller.show(!!light.isSpotLight);
    for (const controller of [rotationController, azimuthController, elevationController]) controller.show(!light.isPointLight);
    positionFolder.show(!!light.isPointLight);
    for (const controller of positionFolder.controllers) controller.updateDisplay();
    distanceController.show(!light.isDirectionalLight);
    updateLightCamera();
    updateLightPosition();
}

function createShadowCameraHelper() {
    const group = new THREE.Group();
    for (let face = 0; face < (light.isPointLight ? 6 : 1); face++) {
        group.add(new THREE.CameraHelper(light.isPointLight ? light.shadow.camera.clone() : light.shadow.camera));
    }
    return group;
}

function refreshShadowCameraHelper() {
    light.updateWorldMatrix(true, false);
    if (light.isPointLight) {
        const position = light.getWorldPosition(new THREE.Vector3());
        shadowCameraHelper.children.forEach((helper, face) => {
            const shadowCamera = helper.camera;
            const direction = new THREE.Vector3().setComponent(Math.floor(face / 2), face % 2 ? -1 : 1);
            shadowCamera.copy(light.shadow.camera);
            shadowCamera.position.copy(position);
            shadowCamera.up.set(0, face === 2 || face === 3 ? 0 : -1, face === 2 ? 1 : face === 3 ? -1 : 0);
            shadowCamera.fov = 90;
            shadowCamera.aspect = 1;
            shadowCamera.far = light.distance || shadowCamera.far;
            shadowCamera.updateProjectionMatrix();
            shadowCamera.lookAt(position.clone().add(direction));
            shadowCamera.updateMatrixWorld(true);
            helper.update();
        });
    } else {
        light.target.updateWorldMatrix(true, false);
        light.shadow.updateMatrices(light);
        shadowCameraHelper.children[0].update();
    }
}

function updateLightPosition() {
    if (light.isPointLight) {
        light.position.copy(params.position);
        return;
    }
    const azimuth = THREE.MathUtils.degToRad(params.azimuth);
    const elevation = THREE.MathUtils.degToRad(params.elevation);
    light.position.set(0.07, 0.7, 0.02).addScaledVector(new THREE.Vector3(
        Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth),
    ), 5.1);
    light.target.position.set(0.07, 0.7, 0.02);
}

function updateLightCamera() {
    const lightCamera = light.shadow.camera;
    if (light.isDirectionalLight) {
        lightCamera.left = lightCamera.bottom = -4.7;
        lightCamera.right = lightCamera.top = 4.7;
    }
    lightCamera.near = 0.1;
    lightCamera.far = 10.25;
    lightCamera.updateProjectionMatrix();
}

addEventListener("resize", () => {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
});
renderer.setAnimationLoop(() => {
    timer.update();
    const delta = timer.getDelta();
    if (params.rotateLight && !light.isPointLight) {
        params.azimuth = (params.azimuth + THREE.MathUtils.radToDeg(delta / 3)) % 360;
        updateLightPosition();
    }
    if (params.rotateMesh) {
        torusKnot.rotation.x += 0.25 * delta;
        torusKnot.rotation.y += 2 * delta;
        torusKnot.rotation.z += delta;
    }
    controls.update();
    if (shadowCameraHelper.visible) refreshShadowCameraHelper();
    shadow.update();
    renderer.render(scene, camera);
});

await model.initialized;
shadow.add(model);

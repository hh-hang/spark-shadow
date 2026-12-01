简体中文 | [English](README_En.md)

# spark-shadow

[![NPM Package][npm]][npm-url]

基于 three.js 和 Spark 的轻量级 3DGS 实时阴影扩展，支持平行光、聚光灯和点光源，通过逐高斯采样实现阴影，无需代理网格。

# 示例

[![在线示例](https://github.com/hh-hang/spark-shadow/blob/main/example/example.png)](https://hh-hang.github.io/spark-shadow/)

# 安装

```bash
npm install spark-shadow three @sparkjsdev/spark
```

# 本地运行

```bash
npm install
npm run dev
```

浏览器访问 `http://localhost:5173/`。

# 快速开始

使用已配置的 three.js 灯光，并确保阴影相机范围覆盖模型。

```ts
import { SplatMesh } from "@sparkjsdev/spark";
import { SparkShadow } from "spark-shadow";

const splat = new SplatMesh({
    url: "https://sparkjs.dev/assets/splats/butterfly.spz",
    lod: false,
});

light.castShadow = true;

const shadow = new SparkShadow({
    renderer,            // three.js WebGLRenderer
    light,               // three.js DirectionalLight、SpotLight 或 PointLight
    alphaThreshold: 0.35, // 遮挡透明度阈值
});

await splat.initialized;
splat.castShadow = true;
splat.receiveShadow = true;
scene.add(splat);
shadow.add(splat);

renderer.setAnimationLoop(() => {
    shadow.update();
    renderer.render(scene, camera);
});
```

### 参数

```ts
new SparkShadow({
    renderer,             // 必填，WebGLRenderer
    light,                // 必填，DirectionalLight、SpotLight 或 PointLight
    alphaThreshold: 0.35, // 可选，范围 (0, 1]，默认 0.35
});
```

阴影参数沿用 three.js 灯光的 `castShadow`、`shadow.mapSize`、`shadow.intensity`、`shadow.bias`、`shadow.radius` 和阴影相机配置。聚光灯和点光源同时读取各自的方向、角度及作用范围参数。

插件只计算附加阴影，不改变原始受光。阴影图按需更新并独立管理，无需开启 `renderer.shadowMap.enabled`，不会覆盖 `light.shadow.map`。

### 方法

```ts
shadow.add(splat);                       // 注册已加载的高斯对象
shadow.add(mesh);                        // 注册投影或接影的 Mesh
shadow.remove(splat);                    // 移除注册，保留原始对象
shadow.setOptions({ alphaThreshold: 0.4 }); // 修改遮挡阈值
shadow.update();                         // 在主场景渲染前调用
shadow.invalidate();                     // 修改高斯或 Mesh 数据后刷新阴影
shadow.dispose();                        // 撤下阴影 Modifier 并释放资源
```

### 使用说明

- 支持 3DGS 自阴影，以及 3DGS 与 Mesh 之间的双向投影。Mesh 通过 `shadow.add(mesh)` 注册，`castShadow` 控制投射，`receiveShadow` 控制独立透明接影层。
- 接影层复用原几何，适用于普通不透明 Mesh；以黑色透明层叠加阴影，保留原材质，不参与原材质的受光计算。
- Mesh 的整体变换自动同步；修改几何数据或贴图内容后调用 `invalidate()`。
- Alpha Clip 和中心点采样属于近似；大高斯边缘、自遮挡和半透明遮挡可能出现误差。
- 原始模型中的烘焙光照与阴影不会被移除。
- 已有颜色 Modifier 会保留；修改高斯位置、尺度或透明度的 Modifier 尚不能同步到投射深度。
- `dispose()` 只释放插件资源，原始对象和灯光仍由应用管理。

[npm]: https://img.shields.io/npm/v/spark-shadow
[npm-url]: https://www.npmjs.com/package/spark-shadow

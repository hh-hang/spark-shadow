English | [简体中文](README_Zh.md)

# spark-shadow

[![NPM Package][npm]][npm-url]

A lightweight real-time 3DGS shadow extension for three.js and Spark, supporting directional, spot and point lights through per-Gaussian shadow sampling without proxy meshes.

# Examples

[![Live example](https://github.com/hh-hang/spark-shadow/blob/main/example/example.png)](https://hh-hang.github.io/spark-shadow/)

# Installation

```bash
npm install spark-shadow three @sparkjsdev/spark
```

# Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173/`.

# Quick Start

Use a configured three.js light with shadow camera bounds that cover the model.

```ts
import { SplatMesh } from "@sparkjsdev/spark";
import { SparkShadow } from "spark-shadow";

const splat = new SplatMesh({
    url: "https://sparkjs.dev/assets/splats/butterfly.spz",
    lod: false,
});

light.castShadow = true;

const shadow = new SparkShadow({
    renderer,             // three.js WebGLRenderer
    light,                // three.js DirectionalLight, SpotLight or PointLight
    alphaThreshold: 0.35, // Shadow caster opacity threshold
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

### Options

```ts
new SparkShadow({
    renderer,             // Required: WebGLRenderer
    light,                // Required: DirectionalLight, SpotLight or PointLight
    alphaThreshold: 0.35, // Optional: (0, 1], defaults to 0.35
});
```

Shadow settings use the three.js light's `castShadow`, `shadow.mapSize`, `shadow.intensity`, `shadow.bias`, `shadow.radius` and shadow camera configuration. Spot and point lights also use their applicable direction, angle and range parameters.

The plugin adds shadows while preserving the original lighting. Shadow maps update on demand and are managed independently, without enabling `renderer.shadowMap.enabled` or overwriting `light.shadow.map`.

### Methods

```ts
shadow.add(splat);                        // Register a loaded splat
shadow.add(mesh);                         // Register a mesh casting or receiving shadows
shadow.remove(splat);                     // Unregister without disposing the source object
shadow.setOptions({ alphaThreshold: 0.4 }); // Change the caster threshold
shadow.update();                          // Call before rendering the main scene
shadow.invalidate();                      // Refresh shadows after changing splat or mesh data
shadow.dispose();                         // Remove shadow modifiers and free resources
```

### Notes

- Supports 3DGS self-shadowing and shadows in both directions between 3DGS and meshes. Register meshes with `shadow.add(mesh)`: `castShadow` controls casting and `receiveShadow` enables a separate transparent receiver layer.
- The receiver shares the original geometry and targets ordinary opaque meshes. It overlays black shadows while preserving the original material and its lighting calculation.
- Mesh transforms update automatically. Call `invalidate()` after changing geometry data or texture content.
- Alpha clipping and center sampling approximate occlusion. Large splats, self-shadowing and translucent regions may show artifacts.
- Existing baked lighting and shadows remain in the source appearance.
- Color modifiers are preserved. Position, scale and opacity modifiers are not reflected in caster depth.
- The application retains ownership of the original splats and light.

[npm]: https://img.shields.io/npm/v/spark-shadow
[npm-url]: https://www.npmjs.com/package/spark-shadow

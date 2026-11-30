import type { DirectionalLight, SpotLight, PointLight, WebGLRenderer } from "three";

/** 高斯阴影配置。 */
export type SparkShadowOptions = {
    /** three.js 渲染器。 */
    renderer: WebGLRenderer;
    /** 用于生成阴影的平行光、聚光灯或点光源。 */
    light: DirectionalLight | SpotLight | PointLight;
    /** 遮挡透明度阈值，范围 (0, 1]，默认 0.35。 */
    alphaThreshold?: number;
};

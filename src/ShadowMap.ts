import * as THREE from "three";
import { dyno, type SplatMesh } from "@sparkjsdev/spark";

/** 获取当前实际使用的高斯数据源。 */
export function getDepthSource(splat: SplatMesh): SplatMesh["context"]["splats"] | undefined {
    if (!splat.paged && splat.enableLod !== false && splat.context?.enableLod.value) return splat.context.splats;
    return splat.splats ?? splat.packedSplats ?? splat.extSplats;
}

/** 获取当前选中的高斯数量。 */
export function getDepthCount(splat: SplatMesh) {
    if (splat.paged) return splat.paged.getNumSplats();
    if (!splat.paged && splat.enableLod !== false && splat.context?.enableLod.value) return splat.context.numSplats.value;
    return getDepthSource(splat)?.getNumSplats() ?? 0;
}

/** 深度绘制只保留四边形，高斯属性直接从 Spark 纹理读取。 */
export function createDepthGeometry(splat: SplatMesh) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.instanceCount = getDepthCount(splat);
    return geometry;
}

/** Alpha Clip 高斯深度材质。 */
export function createDepthMaterial(splat: SplatMesh) {
    const source = getDepthSource(splat);
    if (!source) throw new Error("高斯对象没有可用的数据源。");
    source.prepareFetchSplat();
    const graph = dyno.dynoBlock({ index: "int" }, { gsplat: dyno.Gsplat }, ({ index }) => {
        let sourceIndex = index!;
        if (!splat.paged && source === (splat.packedSplats?.lodSplats ?? splat.extSplats?.lodSplats)) {
            sourceIndex = new dyno.Dyno({
                inTypes: { index: "int", indices: "usampler2D" },
                outTypes: { index: "int" },
                statements: ({ inputs, outputs }) => [
                    `${outputs.index} = int(texelFetch(${inputs.indices}, ivec2((${inputs.index} >> 2) & 4095, ${inputs.index} >> 14), 0)[${inputs.index} & 3]);`,
                ],
            }).apply({ index: sourceIndex, indices: splat.context.lodIndices }).index;
        }
        return { gsplat: source.fetchSplat({ index: sourceIndex }) };
    });
    const material = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        depthTest: true,
        depthWrite: true,
        side: THREE.DoubleSide,
        uniforms: { uSize: { value: new THREE.Vector2() }, uAlpha: { value: 0.35 } },
        vertexShader: `
            precision highp usampler2DArray;
            precision highp usampler2D;
            #include <splatDefines>
            {{ GLOBALS }}
            uniform vec2 uSize;
            uniform float uAlpha;
            out vec2 g;
            flat out float a;
            flat out vec3 depthInfo;

            vec3 rotate(vec3 v, vec4 q) {
                return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
            }

            void main() {
                Gsplat gsplat;
                {{ STATEMENTS }}
                vec3 iCenter = gsplat.center;
                vec3 iScale = gsplat.scales;
                vec4 iQuat = gsplat.quaternion;
                float iOpacity = gsplat.rgba.a;
                vec4 p = modelViewMatrix * vec4(iCenter, 1.0);
                vec4 clip = projectionMatrix * p;
                a = iOpacity;
                g = position.xy * 3.0;
                if (clip.w <= 0.0 || a < uAlpha || any(isnan(iCenter)) || any(isinf(iCenter)) || any(isnan(iScale)) || any(isinf(iScale)) || any(isnan(iQuat)) || any(isinf(iQuat)) || isnan(a) || isinf(a)) {
                    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                    depthInfo = vec3(0.0);
                    return;
                }

                // 将各向异性高斯的三个主轴投影到光源平面。
                mat3 rotation = mat3(modelViewMatrix);
                vec3 ax = rotation * rotate(vec3(iScale.x, 0.0, 0.0), iQuat);
                vec3 ay = rotation * rotate(vec3(0.0, iScale.y, 0.0), iQuat);
                vec3 az = rotation * rotate(vec3(0.0, 0.0, iScale.z), iQuat);
                vec4 hx = projectionMatrix * vec4(ax, 0.0);
                vec4 hy = projectionMatrix * vec4(ay, 0.0);
                vec4 hz = projectionMatrix * vec4(az, 0.0);
                vec3 dx = (hx.xyz - clip.xyz / clip.w * hx.w) / clip.w;
                vec3 dy = (hy.xyz - clip.xyz / clip.w * hy.w) / clip.w;
                vec3 dz = (hz.xyz - clip.xyz / clip.w * hz.w) / clip.w;
                vec3 x = vec3(dx.x, dy.x, dz.x);
                vec3 y = vec3(dx.y, dy.y, dz.y);
                vec3 z = vec3(dx.z, dy.z, dz.z);
                float A = dot(x, x) + 0.35 * 4.0 / (uSize.x * uSize.x);
                float B = dot(x, y);
                float C = dot(y, y) + 0.35 * 4.0 / (uSize.y * uSize.y);
                float l = sqrt(max(A, 1e-12));
                float m = B / l;
                float n = sqrt(max(C - m * m, 1e-12));
                vec2 offset = vec2(l * g.x, m * g.x + n * g.y);
                float zx = dot(z, x) / l;
                float zy = (dot(z, y) - m * zx) / n;
                depthInfo = vec3(clip.z / clip.w, zx, zy);
                gl_Position = vec4(clip.xy + offset * clip.w, clip.z, clip.w);
            }
        `,
        fragmentShader: `
            in vec2 g;
            flat in float a;
            flat in vec3 depthInfo;
            uniform float uAlpha;
            out vec4 frag;

            void main() {
                float q = dot(g, g);
                if (q > 9.0 || a * exp(-0.5 * q) < uAlpha) discard;
                float depth = (depthInfo.x + dot(depthInfo.yz, g)) * 0.5 + 0.5;
                if (depth <= 0.0 || depth >= 1.0) discard;
                gl_FragDepth = depth;
                frag = vec4(depth, depth, depth, 1.0);
            }
        `,
    });
    const program = new dyno.DynoProgram({
        graph,
        inputs: { index: "gl_InstanceID" },
        outputs: { gsplat: "gsplat" },
        template: new dyno.DynoProgramTemplate(material.vertexShader),
    });
    material.vertexShader = program.shader;
    Object.assign(material.uniforms, program.uniforms);
    material.onBeforeRender = () => {
        source.prepareFetchSplat();
        program.update();
    };
    return material;
}

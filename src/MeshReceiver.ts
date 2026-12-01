import * as THREE from "three";
import { dyno } from "@sparkjsdev/spark";
import { createShadowModifier } from "./ShadowModifier";

/** 创建透明接影层，复用原始几何与高斯阴影采样逻辑。 */
export function createMeshReceiver(geometry: THREE.BufferGeometry, texture: THREE.Texture) {
    const shading = createShadowModifier(texture);
    const graph = dyno.dynoBlock({ position: "vec3" }, { gsplat: dyno.Gsplat }, ({ position }) => {
        const gsplat = dyno.combineGsplat({
            center: position!,
            rgba: dyno.dynoVec4(new THREE.Vector4(1, 1, 1, 1)),
        });
        return { gsplat: shading.modifier.apply({ gsplat }).gsplat };
    });
    const material = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        toneMapped: false,
        vertexShader: `
            #include <common>
            #include <logdepthbuf_pars_vertex>
            #include <morphtarget_pars_vertex>
            out vec3 receiverWorldPosition;
            void main() {
                #include <begin_vertex>
                #include <morphtarget_vertex>
                vec4 world = modelMatrix * vec4(transformed, 1.0);
                receiverWorldPosition = world.xyz;
                gl_Position = projectionMatrix * viewMatrix * world;
                #include <logdepthbuf_vertex>
            }
        `,
        fragmentShader: `
            precision highp sampler2D;
            #include <logdepthbuf_pars_fragment>
            {{ GLOBALS }}
            in vec3 receiverWorldPosition;
            out vec4 frag;
            void main() {
                Gsplat shadedSplat;
                {{ STATEMENTS }}
                float alpha = 1.0 - shadedSplat.rgba.r;
                if (alpha <= 0.0001) discard;
                frag = vec4(0.0, 0.0, 0.0, alpha);
                #include <logdepthbuf_fragment>
            }
        `,
    });
    const program = new dyno.DynoProgram({
        graph,
        inputs: { position: "receiverWorldPosition" },
        outputs: { gsplat: "shadedSplat" },
        template: new dyno.DynoProgramTemplate(material.fragmentShader),
    });
    material.fragmentShader = program.shader;
    material.uniforms = program.uniforms;
    material.onBeforeRender = () => program.update();
    const layer = new THREE.Mesh(geometry, material);
    layer.name = "SparkShadowReceiver";
    layer.renderOrder = -1;
    return { layer, shading };
}

import { dyno } from "@sparkjsdev/spark";
import { Matrix4, Vector2, Vector3, type Texture } from "three";

const pointShadowShader = `
    vec3 sparkShadowPointUV(vec3 direction) {
        vec3 magnitude = abs(direction);
        vec2 uv;
        float face;
        if (magnitude.x >= magnitude.y && magnitude.x >= magnitude.z) {
            uv = vec2(direction.x > 0.0 ? -direction.z : direction.z, -direction.y) / magnitude.x;
            face = direction.x > 0.0 ? 0.0 : 1.0;
        } else if (magnitude.y >= magnitude.z) {
            uv = vec2(direction.x, direction.y > 0.0 ? direction.z : -direction.z) / magnitude.y;
            face = direction.y > 0.0 ? 2.0 : 3.0;
        } else {
            uv = vec2(direction.z > 0.0 ? direction.x : -direction.x, -direction.y) / magnitude.z;
            face = direction.z > 0.0 ? 4.0 : 5.0;
        }
        return vec3(uv * 0.5 + 0.5, face);
    }

    float sparkShadowPoint(sampler2D shadowMap, vec3 fromLight, vec2 planes, vec2 texel, float radius, float bias) {
        float major = max(max(abs(fromLight.x), abs(fromLight.y)), abs(fromLight.z));
        if (major <= planes.x || major >= planes.y) return 0.0;
        float face = sparkShadowPointUV(fromLight).z;
        vec3 right;
        vec3 up;
        if (face < 2.0) {
            right = vec3(0.0, 0.0, -sign(fromLight.x));
            up = vec3(0.0, -1.0, 0.0);
        } else if (face < 4.0) {
            right = vec3(1.0, 0.0, 0.0);
            up = vec3(0.0, 0.0, sign(fromLight.y));
        } else {
            right = vec3(sign(fromLight.z), 0.0, 0.0);
            up = vec3(0.0, -1.0, 0.0);
        }
        float occlusion = 0.0;
        for (int x = -1; x <= 1; x++) {
            for (int y = -1; y <= 1; y++) {
                vec3 direction = fromLight / major + 2.0 * radius * (right * float(x) * texel.x + up * float(y) * texel.y);
                vec3 sampleUV = sparkShadowPointUV(direction);
                int axis = int(sampleUV.z) / 2;
                float faceDistance = max(abs(fromLight[axis]), 1e-6);
                float receiverDepth = planes.y / (planes.y - planes.x) * (1.0 - planes.x / faceDistance);
                vec2 tile = vec2(mod(sampleUV.z, 3.0), floor(sampleUV.z / 3.0));
                vec2 uv = (tile + clamp(sampleUV.xy, texel * 0.5, vec2(1.0) - texel * 0.5)) / vec2(3.0, 2.0);
                float depth = textureLod(shadowMap, uv, 0.0).r;
                occlusion += step(depth, receiverDepth + bias);
            }
        }
        return occlusion / 9.0;
    }
`;

/** 在正常颜色混合前计算逐高斯阴影。 */
export function createShadowModifier(texture: Texture) {
    const lightMatrix = dyno.dynoMat4(new Matrix4());
    const shadowMap = dyno.dynoSampler2D(texture);
    const intensity = dyno.dynoFloat(0);
    const bias = dyno.dynoFloat(0);
    const radius = dyno.dynoFloat(1);
    const texel = dyno.dynoVec2(new Vector2());
    const spot = dyno.dynoBool(false);
    const point = dyno.dynoBool(false);
    const clipPlanes = dyno.dynoVec2(new Vector2(0.1, 100));
    const lightPosition = dyno.dynoVec3(new Vector3());
    const lightDirection = dyno.dynoVec3(new Vector3());
    const cone = dyno.dynoVec2(new Vector2(-1, -1));
    const distance = dyno.dynoFloat(0);
    const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
        const node = new dyno.Dyno({
            inTypes: { gsplat: dyno.Gsplat, lightMatrix: "mat4", shadowMap: "sampler2D", intensity: "float", bias: "float", radius: "float", texel: "vec2", spot: "bool", point: "bool", clipPlanes: "vec2", lightPosition: "vec3", lightDirection: "vec3", cone: "vec2", distance: "float" },
            outTypes: { gsplat: dyno.Gsplat },
            globals: () => [pointShadowShader],
            statements: ({ inputs: i, outputs: o }) => dyno.unindentLines(`
                ${o.gsplat} = ${i.gsplat};
                {
                    vec3 fromLight = ${i.gsplat}.center - ${i.lightPosition};
                    float lightDistance = length(fromLight);
                    float occlusion = 0.0;
                    if (${i.intensity} > 0.0 && (${i.distance} <= 0.0 || lightDistance < ${i.distance})) {
                        if (${i.point}) {
                            occlusion = sparkShadowPoint(${i.shadowMap}, fromLight, ${i.clipPlanes}, ${i.texel}, ${i.radius}, ${i.bias});
                        } else {
                            vec4 clip = ${i.lightMatrix} * vec4(${i.gsplat}.center, 1.0);
                            vec3 p = clip.xyz / clip.w * 0.5 + 0.5;
                            if (clip.w > 0.0 && all(greaterThan(p, vec3(0.0))) && all(lessThan(p, vec3(1.0)))) {
                                for (int x = -1; x <= 1; x++) {
                                    for (int y = -1; y <= 1; y++) {
                                        vec2 uv = p.xy + vec2(float(x), float(y)) * ${i.texel} * ${i.radius};
                                        float depth = textureLod(${i.shadowMap}, clamp(uv, vec2(0.0), vec2(1.0)), 0.0).r;
                                        occlusion += step(depth, p.z + ${i.bias});
                                    }
                                }
                                occlusion /= 9.0;
                                if (${i.spot}) {
                                    float angleCos = dot(fromLight / max(lightDistance, 1e-6), ${i.lightDirection});
                                    float coneWeight = ${i.cone}.y > ${i.cone}.x
                                        ? smoothstep(${i.cone}.x, ${i.cone}.y, angleCos)
                                        : step(${i.cone}.x, angleCos);
                                    occlusion *= coneWeight;
                                }
                            }
                        }
                    }
                    ${o.gsplat}.rgba.rgb *= 1.0 - ${i.intensity} * occlusion;
                }
            `),
        });
        return { gsplat: node.apply({ gsplat, lightMatrix, shadowMap, intensity, bias, radius, texel, spot, point, clipPlanes, lightPosition, lightDirection, cone, distance }).gsplat };
    });
    return { modifier, lightMatrix, intensity, bias, radius, texel, spot, point, clipPlanes, lightPosition, lightDirection, cone, distance };
}
